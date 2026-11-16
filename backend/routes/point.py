"""GET /forecasts/point: the hourly forecast at one place, for the app's forecast screen.

Every hour comes from the best model that covers the place at that time:
  1. the daily WRF run's ~2 km nest (d02), when the place is inside it;
  2. its 6 km parent (d01);
  3. GFS 0.25 deg, interpolated bilinearly from the four surrounding grid points (anywhere).
WRF has no visibility or CAPE; those come from GFS at the same hour.
"""
from __future__ import annotations

import datetime as dt
import logging
import math
import threading
from collections import OrderedDict
from typing import Dict, List, Optional, Tuple

import numpy as np
from fastapi import APIRouter, HTTPException, Query

from utils import forecast_files as ff
from utils import point_cube

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/forecasts", tags=["forecasts"])

SOURCE_LABEL = {"d02": "WRF 2 km", "d01": "WRF 6 km", "gfs": "GFS 0.25°"}
_SURFACE = ("t2", "rh2", "u10", "v10", "precip_rate", "cloud_cover")

# Surface fields of WRF volumes, keyed by (path, mtime): a volume is decoded once.
_vol_cache: "OrderedDict[tuple, tuple]" = OrderedDict()
_vol_lock = threading.Lock()
_VOL_CACHE_MAX = 256


def _wrf_surface(path: str):
    import os

    from volume import format as vf

    key = (path, os.path.getmtime(path))
    with _vol_lock:
        if key in _vol_cache:
            _vol_cache.move_to_end(key)
            return _vol_cache[key]
    _, fields = vf.read(path)
    out = {k: fields[k] for k in ("lat", "lon", *_SURFACE) if k in fields}
    with _vol_lock:
        _vol_cache[key] = out
        while len(_vol_cache) > _VOL_CACHE_MAX:
            _vol_cache.popitem(last=False)
    return out


def grid_weights(lat2d: np.ndarray, lon2d: np.ndarray, lat: float, lon: float
                 ) -> Optional[Tuple[int, int, float, float]]:
    """(j0, i0, fy, fx) for bilinear interpolation on a curvilinear (e.g. Lambert) grid, or None
    when the point is outside the grid. Uses the nearest cell and the local grid Jacobian."""
    ny, nx = lat2d.shape
    coslat = math.cos(math.radians(lat))
    d2 = (lat2d - lat) ** 2 + ((lon2d - lon) * coslat) ** 2
    j, i = np.unravel_index(int(np.argmin(d2)), d2.shape)
    j = min(max(j, 0), ny - 2)
    i = min(max(i, 0), nx - 2)
    # Local axes (in degrees, x scaled by cos(lat)) of the cell at (j, i).
    ex = np.array([(lon2d[j, i + 1] - lon2d[j, i]) * coslat, lat2d[j, i + 1] - lat2d[j, i]])
    ey = np.array([(lon2d[j + 1, i] - lon2d[j, i]) * coslat, lat2d[j + 1, i] - lat2d[j, i]])
    d = np.array([(lon - lon2d[j, i]) * coslat, lat - lat2d[j, i]])
    try:
        fx, fy = np.linalg.solve(np.column_stack([ex, ey]), d)
    except np.linalg.LinAlgError:
        return None
    i0, j0 = i + math.floor(fx), j + math.floor(fy)
    fx, fy = fx - math.floor(fx), fy - math.floor(fy)
    if not (0 <= i0 <= nx - 2 and 0 <= j0 <= ny - 2):
        return None  # beyond the edge of the grid
    return j0, i0, fy, fx


def _bilinear(a: np.ndarray, w: Tuple[int, int, float, float]) -> float:
    j, i, fy, fx = w
    q = a[j:j + 2, i:i + 2].astype(np.float64)
    return float((q[0, 0] * (1 - fx) + q[0, 1] * fx) * (1 - fy) + (q[1, 0] * (1 - fx) + q[1, 1] * fx) * fy)


def _wrf_point(path: str, lat: float, lon: float) -> Optional[Dict[str, float]]:
    f = _wrf_surface(path)
    w = grid_weights(f["lat"], f["lon"], lat, lon)
    if w is None:
        return None
    v = {k: _bilinear(f[k], w) for k in _SURFACE if k in f}
    return {
        "t2": v.get("t2"), "rh2": v.get("rh2"), "u10": v.get("u10"), "v10": v.get("v10"),
        "precip": max(0.0, v.get("precip_rate", 0.0)),
        "cloud": None if "cloud_cover" not in v else 100.0 * min(1.0, max(0.0, v["cloud_cover"])),
    }


def _daily_runs_covering(lat: float, lon: float) -> List[tuple]:
    """[(run_id, init_time, {domain: {valid_time: path}})] of completed daily runs whose grid
    contains the point, newest first."""
    from database.database import SessionLocal
    from database.models import WrfRuns
    from routes.wrf import volume_files, volume_time
    from volume import format as vf

    out = []
    with SessionLocal() as db:
        runs = (db.query(WrfRuns).filter(WrfRuns.status == "COMPLETED")
                .order_by(WrfRuns.init_time.desc()).all())
        runs = [(r.id, r.init_time) for r in runs if (r.config or {}).get("label") == "daily"]
    for run_id, init in runs:
        domains = {}
        for dom in ("d02", "d01"):
            files = volume_files(run_id, dom)
            if not files:
                continue
            w, s, e, n = vf.read(files[0])[0]["grid"]["bbox"]
            if w <= lon <= e and s <= lat <= n:
                domains[dom] = {volume_time(p): p for p in files}
        if domains:
            out.append((run_id, init, domains))
    return out


def _wind(u: Optional[float], v: Optional[float]) -> Tuple[Optional[float], Optional[float]]:
    if u is None or v is None or math.isnan(u) or math.isnan(v):
        return None, None
    # Meteorological direction: where the wind blows FROM, degrees clockwise from north.
    return math.hypot(u, v), (math.degrees(math.atan2(-u, -v)) + 360.0) % 360.0


def _clean(x: Optional[float], nd: int = 1) -> Optional[float]:
    return None if x is None or (isinstance(x, float) and math.isnan(x)) else round(float(x), nd)


def point_series(lat: float, lon: float) -> dict:
    cycle = ff.latest_cycle("gfs")
    gfs: Dict[dt.datetime, Dict[str, float]] = {}
    init = None
    if cycle is not None and cycle.files:
        init = cycle.init
        paths = [cycle.files[h] for h in cycle.hours]
        point_cube.ensure_cubes(paths)  # cubes missing for older downloads: built once, in parallel
        for h in cycle.hours:
            cube = point_cube.cube_path(cycle.files[h])
            try:
                gfs[cycle.valid_time(h)] = point_cube.sample(cube, lat, lon)
            except (OSError, ValueError):
                continue

    wrf: Dict[dt.datetime, Tuple[str, str, Dict[str, float]]] = {}
    try:
        covering = _daily_runs_covering(lat, lon)
    except Exception:  # noqa: BLE001 - WRF is an extra; GFS alone still answers
        logger.exception("Daily WRF lookup failed")
        covering = []
    # Oldest run first so that the newest run's hours win.
    for run_id, _, domains in reversed(covering):
        for dom in ("d01", "d02"):  # d02 last: the nest wins where both cover the place
            for t, path in domains.get(dom, {}).items():
                try:
                    p = _wrf_point(path, lat, lon)
                except Exception:  # noqa: BLE001
                    logger.exception("WRF point read failed for %s", path)
                    p = None
                if p is not None:
                    wrf[t] = (dom, run_id, p)

    times = sorted(set(gfs) | set(wrf))
    if not times:
        raise HTTPException(status_code=404, detail="No forecast data available")
    hours = []
    for t in times:
        g = gfs.get(t, {})
        if t in wrf:
            dom, run_id, p = wrf[t]
            vals = {**g, **{k: v for k, v in p.items() if v is not None}}
            src = dom
        else:
            vals, src, run_id = g, "gfs", None
        speed, direction = _wind(vals.get("u10"), vals.get("v10"))
        hours.append({
            "time": ff.iso(t),
            "source": src,
            "run_id": run_id,
            "t2": _clean(vals.get("t2")),
            "rh2": _clean(vals.get("rh2"), 0),
            "wind_speed": _clean(speed),
            "wind_dir": _clean(direction, 0),
            "precip": _clean(vals.get("precip"), 2),
            "cloud": _clean(vals.get("cloud"), 0),
            "vis": _clean(vals.get("vis"), 0),
            "cape": _clean(vals.get("cape"), 0),
        })
    return {
        "lat": round(lat, 4),
        "lon": round(lon, 4),
        "gfs_init_time": ff.iso(init) if init else None,
        "sources": SOURCE_LABEL,
        "hours": hours,
    }


# Same place and data -> same answer; the cache is keyed by the place (rounded to ~1 km) and the
# data on disk (newest GFS cycle and the set of WRF volumes), so it never serves stale data.
_cache: "OrderedDict[tuple, dict]" = OrderedDict()
_cache_lock = threading.Lock()


def _data_key() -> tuple:
    import glob
    import os

    from wrf import settings as wcfg

    c = ff.latest_cycle("gfs")
    vols = glob.glob(os.path.join(wcfg.DATA_DIR, "wrf_volumes", "*", "**", "*.nvol.gz"), recursive=True)
    newest = max((os.path.getmtime(v) for v in vols), default=0.0)
    return (c.init if c else None, len(c.files) if c else 0, len(vols), newest)


@router.get("/point")
def get_point_forecast(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=360)):
    """Hourly forecast at a place: WRF (2 km nest or 6 km parent) where the daily run covers it,
    GFS elsewhere. Each hour says which model it came from."""
    lon = ((lon + 180.0) % 360.0) - 180.0
    key = (round(lat, 2), round(lon, 2), _data_key())
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
    result = point_series(lat, lon)
    with _cache_lock:
        _cache[key] = result
        while len(_cache) > 512:
            _cache.popitem(last=False)
    return result
