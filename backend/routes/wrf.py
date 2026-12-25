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
from wrf.namelist_generator import TARGET_DX_CHOICES_M, chain_config, resolve_projection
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
    # The grid the owner wants (namelist_generator.TARGET_DX_CHOICES_M) and its width; coarser
    # domains are added around it automatically. When given, grid_dx_m/e_we/e_sn are ignored.
    target_dx_m: Optional[int] = None
    target_size_km: Optional[float] = Field(default=None, ge=30, le=1500)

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
        # Target-spacing runs: the grid the owner asked for (grid_dx_m above is the outermost level).
        "target_dx_m": cfg.get("target_dx_m"),
        "target_size_km": cfg.get("target_size_km"),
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
        # Target-spacing runs: the grids the owner can ask for (coarser domains are added around).
        "target_dx_m": TARGET_DX_CHOICES_M,
        "target_size_km": [30, 1500],
        "default_target": {"dx_m": 2000, "size_km": 120},
    }


@router.get("/plan")
async def plan_run(target_dx_m: int, target_size_km: float = 120, hours: int = 24,
                   center_lat: float = 28.61, center_lon: float = 77.21, projection: str = "auto",
                   seed_model: str = "gfs", start_time: Optional[dt.datetime] = None):
    """What a run would be, before it is submitted: its domains (outermost first: spacing, points,
    width, whether cumulus is on), the time estimate and any problems. The app shows exactly this,
    so the form, the map preview and the run agree."""
    s = wrf_settings.load()
    now = dt.datetime.now(dt.timezone.utc)
    if start_time is None:  # the newest cycle that is surely out: only geometry matters here
        start_time = now.replace(minute=0, second=0, microsecond=0, hour=(now.hour // 6) * 6) - dt.timedelta(hours=6)
    elif start_time.tzinfo is None:
        start_time = start_time.replace(tzinfo=dt.timezone.utc)
    config = {"center_lat": center_lat, "center_lon": center_lon, "projection": projection.lower(),
              "seed_model": seed_model.lower(), "physics_suite": "CONUS", "start_time": start_time,
              "end_time": start_time + dt.timedelta(hours=hours),
              **chain_config(target_dx_m, target_size_km)}
    out = validation.plan(config)
    out["errors"] = [e for e in validation.validate(config, s, now) if "start_time" not in e]
    out["projection_used"] = resolve_projection(center_lat, projection)
    return out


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
    if request.target_dx_m:
        config.update(chain_config(request.target_dx_m, request.target_size_km or 120))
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
        "estimated_minutes": validation.plan(config)["estimated_minutes"],
    }


class DailyLocation(BaseModel):
    """Omitted options fall back to their defaults (they are replaced, not kept from before)."""
    center_lat: float = Field(ge=-70, le=70)
    center_lon: float = Field(ge=-180, le=180)
    hours: Optional[int] = Field(default=None, ge=3, le=240)  # 3 h steps, up to WRF_MAX_HOURS
    projection: Optional[str] = None  # auto | lambert | mercator | polar
    seed_model: Optional[str] = None  # gfs
    name_prefix: Optional[str] = Field(default=None, max_length=40)
    target_dx_m: Optional[int] = None          # default 2000 (18 -> 6 -> 2 km)
    target_size_km: Optional[float] = Field(default=None, ge=30, le=1500)  # default 120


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

    errors = daily.validate_location(req.center_lat, req.center_lon, req.hours, req.projection, req.seed_model,
                                     req.target_dx_m, req.target_size_km)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    state = daily.save_location(req.center_lat, req.center_lon, req.hours, req.projection,
                                req.seed_model, req.name_prefix, req.target_dx_m, req.target_size_km)
    job_id = daily.ensure_daily_run()
    return {"location": daily.with_defaults(state), "job_id": job_id}


@router.post("/daily/stop", dependencies=[Depends(require_wrf_auth)])
async def stop_daily():
    """Turn the daily run off (password in the X-WRF-Password header). Its queued runs are
    cancelled; one that is already running finishes unless it is cancelled itself."""
    from wrf import daily

    return {"location": None, "cancelled": daily.stop()}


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
    """Post-processed volumes of a run's domain (d01 outermost, d02, d03), oldest valid time first."""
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
        # Every domain, outermost first ("levels"); "nest" (the first nested one) kept for older clients.
        levels = [{"domain": "d01", "bbox": header["grid"]["bbox"],
                   "dx_m": header["grid"]["projection"].get("dx_m")}]
        for dom in ("d02", "d03"):
            files_n = volume_files(run.id, dom)
            if files_n:
                h, _ = vf.read(files_n[0])
                levels.append({"domain": dom, "bbox": h["grid"]["bbox"], "dx_m": h["grid"]["projection"].get("dx_m")})
        d["levels"] = levels
        if len(levels) > 1:
            d["nest"] = {"bbox": levels[1]["bbox"], "dx_m": levels[1]["dx_m"]}
        out.append(d)
    return out
