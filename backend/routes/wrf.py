import datetime as dt
import glob
import os
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from database.database import get_db
from database.models import WrfDomains, WrfRuns
from utils.security import require_wrf_auth
from wrf import orchestrator
from wrf import settings as wrf_settings
from wrf import validation
from wrf.orchestrator import cancel_job, submit_job

router = APIRouter(prefix="/wrf", tags=["wrf"])


class WRFSubmitRequest(BaseModel):
    domain_id: Optional[str] = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    label: Optional[str] = Field(default=None, max_length=80)
    seed_model: str = "gfs"
    physics_suite: str = "CONUS"
    center_lat: float
    center_lon: float
    grid_dx_m: int = 9000
    e_we: int = 100
    e_sn: int = 100
    start_time: dt.datetime
    end_time: dt.datetime
    projection: str = "auto"  # auto | lambert | mercator | polar
    name: Optional[str] = Field(default=None, max_length=80)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v):
        v = v.strip() if v else v
        return v or None


def _iso(t: Optional[dt.datetime]) -> Optional[str]:
    if t is None:
        return None
    return (t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _projection_used(cfg: Dict[str, Any]) -> Optional[str]:
    """The projection the run actually uses (what "auto" resolved to)."""
    from wrf.namelist_generator import resolve_projection

    try:
        return resolve_projection(float(cfg["center_lat"]), cfg.get("projection") or "auto")
    except (KeyError, TypeError, ValueError):
        return None


def run_to_dict(run: WrfRuns) -> Dict[str, Any]:
    cfg = run.config or {}
    return {
        "id": run.id,
        "label": cfg.get("label"),
        "name": run.name or cfg.get("name"),
        "projection": cfg.get("projection") or "auto",
        "projection_used": _projection_used(cfg),
        "domain_id": run.domain_id,
        "status": run.status,
        "progress": run.progress,
        "error_msg": run.error_msg,
        "seed_model": run.seed_model,
        "physics_suite": run.physics_suite,
        "init_time": run.init_time,
        "start_time": run.start_time,
        "end_time": run.end_time,
        "duration_h": run.duration_h,
        "center_lat": cfg.get("center_lat"),
        "center_lon": cfg.get("center_lon"),
        "grid_dx_m": cfg.get("grid_dx_m"),
        "e_we": cfg.get("e_we"),
        "e_sn": cfg.get("e_sn"),
        "created": _iso(run.created_ts),
        "started": _iso(run.started_at),
        "finished": _iso(run.finished_at),
    }


@router.get("/limits")
async def get_limits():
    """What a run request may ask for, so the UI can validate before submitting."""
    s = wrf_settings.load()
    return {
        "max_hours": s.max_hours,
        "interval_hours": validation.INTERVAL_H,
        "dx_m": [validation.MIN_DX_M, validation.MAX_DX_M],
        "points_per_side": [validation.MIN_POINTS_SIDE, validation.MAX_POINTS_SIDE],
        "max_points": s.max_points,
        "max_active": s.max_active,
        "cycle_hours": [0, 6, 12, 18],
        "max_age_days": validation.NOMADS_KEEPS_DAYS,
        "max_age_days_by_seed": validation.SEED_KEEPS_DAYS,
    }


@router.get("/estimate")
async def estimate(dx_m: int, e_we: int, e_sn: int, hours: int):
    """Rough wall-clock minutes for a run, scaled from the measured laptop run (see WORKPLAN.md)."""
    return {"minutes": validation.estimate_minutes(dx_m, e_we, e_sn, hours)}


@router.post("/submit", dependencies=[Depends(require_wrf_auth)])
async def submit_wrf_run(request: WRFSubmitRequest, db: Session = Depends(get_db)):
    """
    Queues a WRF run. The password goes in the X-WRF-Password header.
    """
    s = wrf_settings.load()
    start = request.start_time if request.start_time.tzinfo else request.start_time.replace(tzinfo=dt.timezone.utc)
    end = request.end_time if request.end_time.tzinfo else request.end_time.replace(tzinfo=dt.timezone.utc)
    config = {
        "seed_model": request.seed_model.lower(),
        "physics_suite": request.physics_suite,
        "center_lat": request.center_lat,
        "center_lon": request.center_lon,
        "grid_dx_m": request.grid_dx_m,
        "e_we": request.e_we,
        "e_sn": request.e_sn,
        "start_time": start,
        "end_time": end,
        "projection": request.projection.lower(),
        "name": request.name,
    }
    errors = validation.validate(config, s)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    if orchestrator.active_count() >= s.max_active:
        raise HTTPException(status_code=429, detail=f"{s.max_active} runs are already queued or running")

    job_id = orchestrator.new_job_id()
    domain_id = request.domain_id or f"d_{job_id[:8]}"
    config.update({
        "id": job_id,
        "domain_id": domain_id,
        "label": request.label,
        "init_time": start.strftime("%Y%m%d%H"),
        "duration_h": int((end - start).total_seconds() // 3600),
    })
    submit_job(config)
    return {
        "status": "success",
        "message": "WRF run queued successfully.",
        "job_id": job_id,
        "estimated_minutes": validation.estimate_minutes(
            request.grid_dx_m, request.e_we, request.e_sn, config["duration_h"]),
    }


class DailyLocation(BaseModel):
    """Omitted options fall back to their defaults (they are replaced, not kept from before)."""
    center_lat: float = Field(ge=-70, le=70)
    center_lon: float = Field(ge=-180, le=180)
    hours: Optional[int] = Field(default=None, ge=3, le=240)  # 3 h steps, up to WRF_MAX_HOURS
    projection: Optional[str] = None  # auto | lambert | mercator | polar
    seed_model: Optional[str] = None  # gfs
    name_prefix: Optional[str] = Field(default=None, max_length=40)


@router.get("/daily")
async def get_daily():
    """The standing location for the daily WRF run and its recent runs."""
    from wrf import daily

    return daily.status()


@router.post("/daily/location", dependencies=[Depends(require_wrf_auth)])
async def set_daily_location(req: DailyLocation):
    """Set the place the daily WRF run covers (password in the X-WRF-Password header). It stays
    until a new location is sent; a run for today's cycle is queued straight away."""
    from wrf import daily

    errors = daily.validate_location(req.center_lat, req.center_lon, req.hours, req.projection, req.seed_model)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    state = daily.save_location(req.center_lat, req.center_lon, req.hours, req.projection,
                                req.seed_model, req.name_prefix)
    job_id = daily.ensure_daily_run()
    return {"location": daily.with_defaults(state), "job_id": job_id}


@router.get("/domains")
async def list_domains(db: Session = Depends(get_db)):
    rows = db.query(WrfDomains).order_by(WrfDomains.created_ts.desc()).all()
    return [
        {"id": d.id, "label": d.label, "center_lat": d.center_lat, "center_lon": d.center_lon,
         "grid_dx_m": d.grid_dx_m, "e_we": d.nx, "e_sn": d.ny}
        for d in rows
    ]


@router.get("/jobs")
async def list_jobs(db: Session = Depends(get_db)):
    """All WRF jobs, newest first."""
    runs = db.query(WrfRuns).order_by(WrfRuns.created_ts.desc()).all()
    return [run_to_dict(r) for r in runs]


@router.get("/jobs/{job_id}")
async def get_job_status(job_id: str, db: Session = Depends(get_db)):
    """Get status of a specific WRF job."""
    run = db.query(WrfRuns).filter(WrfRuns.id == job_id).first()
    if not run:
        raise HTTPException(status_code=404, detail="Job not found")
    return run_to_dict(run)


@router.get("/jobs/{job_id}/logs")
async def get_job_logs(job_id: str, tail: int = Query(200, ge=1, le=2000)):
    """The last lines of the run's log (run_wrf.sh output: stage lines, then WRF's own messages)."""
    text = orchestrator.read_log(job_id, tail)
    if text is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return {"job_id": job_id, "lines": text.splitlines()}


@router.post("/jobs/{job_id}/cancel", dependencies=[Depends(require_wrf_auth)])
async def cancel_wrf_job(job_id: str, db: Session = Depends(get_db)):
    """Cancel a queued or running WRF job. The password goes in the X-WRF-Password header."""
    success = cancel_job(job_id)
    if success:
        return {"status": "success", "message": f"Job {job_id} cancelled"}
    else:
        raise HTTPException(status_code=400, detail="Failed to cancel job. It may have already completed or failed.")


# ── Completed runs, as selectable forecast sources ─────────────────────────

_VOL_NAME = re.compile(r"^(\d{8}T\d{4})Z\.nvol\.gz$")


def volume_files(job_id: str, domain: str = "d01") -> List[str]:
    """Post-processed volumes of a run's domain (d01 parent, d02 nest), oldest valid time first."""
    d = wrf_settings.volume_dir(job_id)
    if domain != "d01":
        d = os.path.join(d, domain)
    return sorted(f for f in glob.glob(os.path.join(d, "*.nvol.gz")) if _VOL_NAME.match(os.path.basename(f)))


def volume_time(path: str) -> dt.datetime:
    m = _VOL_NAME.match(os.path.basename(path))
    return dt.datetime.strptime(m.group(1), "%Y%m%dT%H%M").replace(tzinfo=dt.timezone.utc)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


@router.get("/runs")
async def list_completed_runs(db: Session = Depends(get_db)):
    """Completed runs that are still valid (their last valid time is not past) with their valid
    times and map extent, for the model selector. Expired runs are deleted by a scheduler job and
    are never listed."""
    from volume import format as vf

    now = _now()

    out = []
    runs = db.query(WrfRuns).filter(WrfRuns.status == "COMPLETED").order_by(WrfRuns.finished_at.desc()).all()
    for run in runs:
        files = volume_files(run.id)
        if not files:
            continue
        if volume_time(files[-1]) < now:
            continue
        header, _ = vf.read(files[0])
        d = run_to_dict(run)
        d.update({
            "valid_times": [_iso(volume_time(f)) for f in files],
            "bbox": header["grid"]["bbox"],
        })
        nest = volume_files(run.id, "d02")
        if nest:
            nest_header, _ = vf.read(nest[0])
            d["nest"] = {"bbox": nest_header["grid"]["bbox"],
                         "dx_m": nest_header["grid"]["projection"].get("dx_m")}
        out.append(d)
    return out
