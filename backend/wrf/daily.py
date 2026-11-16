"""Daily WRF over one standing location (owner's requirements, 2026-11-16):

1. The location is set only through POST /wrf/daily/location with the WRF password
   (checked against WRF_RUN_PASSWORD in backend/.env; see utils/security.py).
2. Every day a run is made for the last location sent; it changes only when a new one is sent.
3. (Frontend) where the run does not cover a place, GFS is shown, interpolated.
4. Each run downloads its own GFS seed (the orchestrator stages it into <run>/input); once a new
   daily run has completed, the seeds of the earlier daily runs are deleted.

The location lives in data/wrf_daily.json. A day's run uses the newest 00Z GFS cycle that is
published by then (NOMADS needs about 4 h after the cycle time).
"""
from __future__ import annotations

import datetime as dt
import glob
import json
import logging
import os
import shutil
import tempfile
from typing import Any, Dict, Optional

from database.database import SessionLocal
from database.models import WrfRuns
from wrf import settings as cfg
from wrf import validation

logger = logging.getLogger(__name__)

STATE_PATH = os.path.join(cfg.DATA_DIR, "wrf_daily.json")
LABEL = "daily"
# A 600 km parent at 6 km with the always-on ~2 km nest over the location.
DOMAIN = dict(grid_dx_m=6000, e_we=100, e_sn=100, physics_suite="CONUS", seed_model="gfs")
CYCLE_HOUR = 0               # the daily run starts from this GFS cycle
PUBLISHED_AFTER_H = 4.5      # hours after the cycle time when its first 24-48 h are on NOMADS


def daily_hours(s: Optional[cfg.WrfSettings] = None) -> int:
    """Forecast length: WRF_DAILY_HOURS (default 24), capped by WRF_MAX_HOURS, in whole input steps."""
    s = s or cfg.load()
    try:
        want = int(os.getenv("WRF_DAILY_HOURS", "24"))
    except ValueError:
        want = 24
    hours = max(validation.INTERVAL_H, min(want, s.max_hours))
    return hours - hours % validation.INTERVAL_H


def load_location() -> Optional[Dict[str, Any]]:
    try:
        with open(STATE_PATH) as f:
            state = json.load(f)
        return state if "center_lat" in state and "center_lon" in state else None
    except (OSError, ValueError):
        return None


def save_location(lat: float, lon: float) -> Dict[str, Any]:
    state = {
        "center_lat": round(float(lat), 4),
        "center_lon": round(float(lon), 4),
        "set_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(STATE_PATH), prefix=".wrf_daily.")
    with os.fdopen(fd, "w") as f:
        json.dump(state, f)
    os.replace(tmp, STATE_PATH)  # atomic: a crash never leaves half a file
    return state


def latest_cycle(now: Optional[dt.datetime] = None) -> dt.datetime:
    """Today's CYCLE_HOUR cycle if NOMADS has it by now, else yesterday's."""
    now = now or dt.datetime.now(dt.timezone.utc)
    cycle = now.replace(hour=CYCLE_HOUR, minute=0, second=0, microsecond=0)
    if cycle > now or (now - cycle).total_seconds() < PUBLISHED_AFTER_H * 3600:
        cycle -= dt.timedelta(days=1)
    return cycle


def build_config(location: Dict[str, Any], cycle: dt.datetime, hours: int) -> Dict[str, Any]:
    return {
        **DOMAIN,
        "center_lat": float(location["center_lat"]),
        "center_lon": float(location["center_lon"]),
        "start_time": cycle,
        "end_time": cycle + dt.timedelta(hours=hours),
        "label": LABEL,
        "nest": True,
    }


def _same_place(a: Dict[str, Any], b: Dict[str, Any]) -> bool:
    return (abs(float(a.get("center_lat", 1e9)) - float(b["center_lat"])) < 1e-4
            and abs(float(a.get("center_lon", 1e9)) - float(b["center_lon"])) < 1e-4)


def _daily_runs(db) -> list:
    return [r for r in db.query(WrfRuns).all() if (r.config or {}).get("label") == LABEL]


def validate_location(lat: float, lon: float) -> list:
    """Problems with running the daily domain at this place (empty when it is fine)."""
    s = cfg.load()
    probe = build_config({"center_lat": lat, "center_lon": lon}, latest_cycle(), daily_hours(s))
    return validation.validate(probe, s)


def ensure_daily_run(now: Optional[dt.datetime] = None) -> Optional[str]:
    """Queue today's run for the stored location unless one already exists for this cycle and
    place (in any state, so a failed day is not retried in a loop). Returns the run id, or None
    when no location is set or the request is not valid."""
    from wrf import orchestrator  # late import: orchestrator imports heavy modules

    location = load_location()
    if location is None:
        return None
    s = cfg.load()
    cycle = latest_cycle(now)
    init = cycle.strftime("%Y%m%d%H")
    with SessionLocal() as db:
        for run in _daily_runs(db):
            if run.init_time == init and _same_place(run.config or {}, location):
                return run.id
        # A new location supersedes queued runs for the old one (a running one is left to finish).
        for run in _daily_runs(db):
            if run.status == "QUEUED" and not _same_place(run.config or {}, location):
                orchestrator.cancel_job(run.id)

    config = build_config(location, cycle, daily_hours(s))
    errors = validation.validate(config, s)
    if errors:
        logger.error("Daily WRF run not queued: %s", "; ".join(errors))
        return None
    job_id = orchestrator.new_job_id()
    config.update({
        "id": job_id,
        "domain_id": f"daily_{location['center_lat']:.4f}_{location['center_lon']:.4f}",
        "init_time": init,
        "duration_h": daily_hours(s),
    })
    orchestrator.submit_job(config)
    logger.info("Daily WRF run %s queued for %s at %s", job_id, init,
                (location["center_lat"], location["center_lon"]))
    return job_id


def after_success(job_id: str) -> None:
    """Called when a run completes. For a daily run, delete the GFS seed of every earlier daily
    run (and any manually staged seed of an older cycle); the forecasts themselves are kept until
    the usual WRF_KEEP_RUNS cleanup."""
    with SessionLocal() as db:
        run = db.get(WrfRuns, job_id)
        if run is None or (run.config or {}).get("label") != LABEL:
            return
        newest_init = run.init_time
        older = [r.id for r in _daily_runs(db) if r.id != job_id and (r.init_time or "") <= newest_init]
    for rid in older:
        seed = os.path.join(cfg.run_dir(rid), "input")
        if os.path.isdir(seed):
            shutil.rmtree(seed, ignore_errors=True)
            logger.info("Deleted the GFS seed of earlier daily run %s", rid)
    # Manually staged seeds (scripts/download_gfs_wrf.py) of older cycles.
    for d in glob.glob(os.path.join(cfg.DATA_DIR, "wrf_input", "*_??z")):
        name = os.path.basename(d)  # YYYYMMDD_HHz
        stamp = name[:8] + name[9:11]
        if stamp < newest_init:
            shutil.rmtree(d, ignore_errors=True)
            logger.info("Deleted old GFS seed %s", name)


def status() -> Dict[str, Any]:
    """The stored location and the daily runs, newest first, for GET /wrf/daily."""
    from routes.wrf import run_to_dict  # late import, avoids a cycle

    with SessionLocal() as db:
        runs = sorted(_daily_runs(db), key=lambda r: r.init_time or "", reverse=True)
        return {
            "location": load_location(),
            "hours": daily_hours(),
            "cycle_hour": CYCLE_HOUR,
            "runs": [run_to_dict(r) for r in runs[:7]],
        }
