"""GET /status: a public, read-only overview of the data pipeline (GFS listener, IFS, terrain data,
WRF queue). Nothing here exposes paths, secrets or log text."""
import datetime as dt
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from database.database import get_db
from database.models import WrfRuns
from utils import forecast_files

router = APIRouter(tags=["status"])


def _iso(t: Optional[dt.datetime]) -> Optional[str]:
    if t is None:
        return None
    return (t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _next_run(job_id: str) -> Optional[dt.datetime]:
    try:
        from utils.scheduler import scheduler

        job = scheduler.get_job(job_id)
        return getattr(job, "next_run_time", None) if job else None
    except Exception:  # noqa: BLE001 - status must work without a running scheduler
        return None


def _gfs() -> Dict[str, Any]:
    from scripts import download_gfs

    date_str, cycle = download_gfs.target_cycle()
    init = dt.datetime.strptime(date_str + cycle, "%Y%m%d%H").replace(tzinfo=dt.timezone.utc)
    target = next((c for c in forecast_files.list_cycles("gfs") if c.init == init), None)
    serving = forecast_files.latest_cycle("gfs")
    return {
        "target_cycle": _iso(init),
        "hours_on_disk": len(target.files) if target else 0,
        "hours_total": len(download_gfs.HOURS),
        "complete": bool(target and target.complete),
        "serving_cycle": _iso(serving.init) if serving else None,
        "last_check": _iso(download_gfs.last_check),
        "next_check": _iso(_next_run("gfs_download_job")),
    }


def _ifs() -> Dict[str, Any]:
    c = forecast_files.latest_cycle("ifs")
    return {"latest_cycle": _iso(c.init) if c else None, "files": len(c.files) if c else 0,
            "complete": bool(c and c.complete)}


def _geog() -> Dict[str, Any]:
    from wrf import geog

    missing = geog.missing()
    return {"ready": geog.low_res_ready(), "missing": missing}


def _run_brief(r: WrfRuns) -> Dict[str, Any]:
    return {"id": r.id, "name": r.name or (r.config or {}).get("name"), "status": r.status,
            "progress": r.progress, "started": _iso(r.started_at)}


def _wrf(db: Session) -> Dict[str, Any]:
    active = db.query(WrfRuns).filter(WrfRuns.status == "RUNNING").order_by(WrfRuns.started_at).all()
    queued = db.query(WrfRuns).filter(WrfRuns.status == "QUEUED").order_by(WrfRuns.created_ts).all()
    last = (db.query(WrfRuns).filter(WrfRuns.status.in_(("COMPLETED", "FAILED", "CANCELLED")))
            .order_by(WrfRuns.finished_at.desc()).first())
    last_d = None
    if last is not None:
        last_d = {**_run_brief(last), "finished": _iso(last.finished_at)}
    return {"active": [_run_brief(r) for r in active],
            "queued": [{**_run_brief(r), "created": _iso(r.created_ts)} for r in queued],
            "last_finished": last_d}


@router.get("/status")
async def get_status(db: Session = Depends(get_db)):
    return {
        "gfs": _gfs(),
        "ifs": _ifs(),
        "geog": _geog(),
        "wrf": _wrf(db),
        "server_time": _iso(dt.datetime.now(dt.timezone.utc)),
    }
