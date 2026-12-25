"""Daily WRF over one standing location (owner's requirements, 2026-11-16):

1. The location is set only through POST /wrf/daily/location with the WRF password
   (checked against WRF_RUN_PASSWORD in backend/.env; see utils/security.py).
2. Every day a run is made for the last location sent, until a new one is sent or it is
   turned off (POST /wrf/daily/stop, same password).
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
from wrf.namelist_generator import chain_config

logger = logging.getLogger(__name__)

STATE_PATH = os.path.join(cfg.DATA_DIR, "wrf_daily.json")
LABEL = "daily"
NAME_PREFIX = "Daily"
DOMAIN = dict(physics_suite="CONUS", seed_model="gfs")
# The grid the daily run is for (owner, 2026-11-17): 2 km over 120 km around the location, with
# coarser domains added around it (18 -> 6 -> 2 km; namelist_generator.domain_chain).
DEFAULT_TARGET_DX_M = 2000
DEFAULT_TARGET_SIZE_KM = 120.0
# Past the next morning: from 00Z, 24 h end at 05:30 in India, before the sunrise that the evening's
# notification is about.
DEFAULT_HOURS = 30
CYCLE_HOUR = 0               # the daily run starts from this GFS cycle
PUBLISHED_AFTER_H = 4.5      # hours after the cycle time when its first 24-48 h are on NOMADS


def daily_hours(s: Optional[cfg.WrfSettings] = None) -> int:
    """Forecast length: WRF_DAILY_HOURS, capped by WRF_MAX_HOURS, in whole input steps."""
    s = s or cfg.load()
    try:
        want = int(os.getenv("WRF_DAILY_HOURS", str(DEFAULT_HOURS)))
    except ValueError:
        want = DEFAULT_HOURS
    hours = max(validation.INTERVAL_H, min(want, s.max_hours))
    return hours - hours % validation.INTERVAL_H


def load_location() -> Optional[Dict[str, Any]]:
    try:
        with open(STATE_PATH) as f:
            state = json.load(f)
        return state if "center_lat" in state and "center_lon" in state else None
    except (OSError, ValueError):
        return None


def save_location(lat: float, lon: float, hours: Optional[int] = None, projection: Optional[str] = None,
                  seed_model: Optional[str] = None, name_prefix: Optional[str] = None,
                  target_dx_m: Optional[int] = None, target_size_km: Optional[float] = None) -> Dict[str, Any]:
    """Store the standing location. Options that are not given are left out, so they follow the
    defaults (daily_hours(), auto projection, gfs) and older files without them keep working."""
    state: Dict[str, Any] = {
        "center_lat": round(float(lat), 4),
        "center_lon": round(float(lon), 4),
        "set_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    if hours is not None:
        state["hours"] = int(hours)
    if projection:
        state["projection"] = projection.lower()
    if seed_model:
        state["seed_model"] = seed_model.lower()
    if name_prefix:
        state["name_prefix"] = name_prefix.strip()[:40]
    if target_dx_m:
        state["target_dx_m"] = int(target_dx_m)
    if target_size_km:
        state["target_size_km"] = float(target_size_km)
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(STATE_PATH), prefix=".wrf_daily.")
    with os.fdopen(fd, "w") as f:
        json.dump(state, f)
    os.replace(tmp, STATE_PATH)  # atomic: a crash never leaves half a file
    return state


def stop() -> list:
    """Turn the daily run off: forget the location and cancel daily runs that are still queued. A
    run in progress is left to finish (it can be cancelled like any other). Returns the cancelled ids."""
    from wrf import orchestrator  # late import: orchestrator imports heavy modules

    try:
        os.remove(STATE_PATH)
    except FileNotFoundError:
        pass
    with SessionLocal() as db:
        queued = [r.id for r in _daily_runs(db) if r.status == "QUEUED"]
    return [i for i in queued if orchestrator.cancel_job(i)]


def effective_hours(location: Dict[str, Any], s: Optional[cfg.WrfSettings] = None) -> int:
    """The location's own `hours` if it has one, else the daily default (WRF_DAILY_HOURS)."""
    return int(location["hours"]) if location.get("hours") else daily_hours(s)


def with_defaults(location: Dict[str, Any], s: Optional[cfg.WrfSettings] = None) -> Dict[str, Any]:
    """The stored location with every option filled in (what the API returns)."""
    return {
        **location,
        "hours": effective_hours(location, s),
        "projection": location.get("projection") or "auto",
        "seed_model": location.get("seed_model") or "gfs",
        "name_prefix": location.get("name_prefix") or NAME_PREFIX,
        "target_dx_m": _target(location)[0],
        "target_size_km": _target(location)[1],
    }


def _target(location: Dict[str, Any]) -> tuple:
    return (int(location.get("target_dx_m") or DEFAULT_TARGET_DX_M),
            float(location.get("target_size_km") or DEFAULT_TARGET_SIZE_KM))


def format_lat_lon(lat: float, lon: float) -> str:
    return f"{abs(lat):.2f}°{'N' if lat >= 0 else 'S'} {abs(lon):.2f}°{'E' if lon >= 0 else 'W'}"


def run_name(location: Dict[str, Any], cycle: dt.datetime) -> str:
    prefix = location.get("name_prefix") or NAME_PREFIX
    return (f"{prefix} · {format_lat_lon(float(location['center_lat']), float(location['center_lon']))}"
            f" · {cycle.day} {cycle:%b}")


# Hours after the cycle time when its first day is online: NOMADS for GFS, data.ecmwf.int for IFS.
SEED_PUBLISHED_AFTER_H = {"gfs": PUBLISHED_AFTER_H, "ifs": 8.0}


def latest_cycle(now: Optional[dt.datetime] = None, seed: str = "gfs") -> dt.datetime:
    """Today's CYCLE_HOUR cycle if its source has it by now, else yesterday's."""
    now = now or dt.datetime.now(dt.timezone.utc)
    cycle = now.replace(hour=CYCLE_HOUR, minute=0, second=0, microsecond=0)
    after = SEED_PUBLISHED_AFTER_H.get((seed or "gfs").lower(), PUBLISHED_AFTER_H)
    if cycle > now or (now - cycle).total_seconds() < after * 3600:
        cycle -= dt.timedelta(days=1)
    return cycle


def build_config(location: Dict[str, Any], cycle: dt.datetime, hours: Optional[int] = None) -> Dict[str, Any]:
    hours = hours or effective_hours(location)
    return {
        **DOMAIN,
        "seed_model": location.get("seed_model") or DOMAIN["seed_model"],
        "projection": location.get("projection") or "auto",
        "center_lat": float(location["center_lat"]),
        "center_lon": float(location["center_lon"]),
        "start_time": cycle,
        "end_time": cycle + dt.timedelta(hours=hours),
        "label": LABEL,
        "name": run_name(location, cycle),
        **chain_config(*_target(location)),
    }


def _same_place(a: Dict[str, Any], b: Dict[str, Any]) -> bool:
    """Does run config `a` match location `b` (place and options)? Options a run lacks (older
    runs) count as the defaults."""
    run_hours = a.get("duration_h")
    if run_hours is None and a.get("start_time") and a.get("end_time"):
        try:
            run_hours = int((dt.datetime.fromisoformat(str(a["end_time"])) -
                             dt.datetime.fromisoformat(str(a["start_time"]))).total_seconds() // 3600)
        except ValueError:
            run_hours = None
    return (abs(float(a.get("center_lat", 1e9)) - float(b["center_lat"])) < 1e-4
            and abs(float(a.get("center_lon", 1e9)) - float(b["center_lon"])) < 1e-4
            and (a.get("projection") or "auto") == (b.get("projection") or "auto")
            and (a.get("seed_model") or "gfs") == (b.get("seed_model") or "gfs")
            # Runs from before target spacings (6 km + nest) count as different: switching queues one.
            and a.get("target_dx_m") is not None
            and (int(a["target_dx_m"]), float(a.get("target_size_km") or DEFAULT_TARGET_SIZE_KM)) == _target(b)
            and (run_hours is None or run_hours == effective_hours(b)))


def _daily_runs(db) -> list:
    return [r for r in db.query(WrfRuns).all() if (r.config or {}).get("label") == LABEL]


def validate_location(lat: float, lon: float, hours: Optional[int] = None, projection: Optional[str] = None,
                      seed_model: Optional[str] = None, target_dx_m: Optional[int] = None,
                      target_size_km: Optional[float] = None) -> list:
    """Problems with running the daily domain at this place with these options (empty when fine)."""
    s = cfg.load()
    loc = {"center_lat": lat, "center_lon": lon, "hours": hours, "projection": projection, "seed_model": seed_model,
           "target_dx_m": target_dx_m, "target_size_km": target_size_km}
    probe = build_config(loc, latest_cycle(seed=seed_model or "gfs"), effective_hours(loc, s))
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
    cycle = latest_cycle(now, location.get("seed_model") or "gfs")
    init = cycle.strftime("%Y%m%d%H")
    with SessionLocal() as db:
        for run in _daily_runs(db):
            if run.init_time == init and _same_place(run.config or {}, location):
                return run.id
        # A new location supersedes queued runs for the old one (a running one is left to finish).
        for run in _daily_runs(db):
            if run.status == "QUEUED" and not _same_place(run.config or {}, location):
                orchestrator.cancel_job(run.id)

    hours = effective_hours(location, s)
    config = build_config(location, cycle, hours)
    errors = validation.validate(config, s)
    if errors:
        logger.error("Daily WRF run not queued: %s", "; ".join(errors))
        return None
    job_id = orchestrator.new_job_id()
    config.update({
        "id": job_id,
        "domain_id": f"daily_{location['center_lat']:.4f}_{location['center_lon']:.4f}",
        "init_time": init,
        "duration_h": hours,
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
            "location": with_defaults(load_location()) if load_location() else None,
            "hours": effective_hours(load_location() or {}),
            "cycle_hour": CYCLE_HOUR,
            "runs": [run_to_dict(r) for r in runs[:7]],
        }
