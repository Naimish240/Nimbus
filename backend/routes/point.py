"""GET /forecasts/point: the forecast at one place, for the app's forecast screen.

Times are hourly from GFS (3-hourly from IFS), plus every output time of a covering WRF run (15 min
by default, WRF_OUTPUT_MINUTES). Every time comes from the best model that covers the place at that time:
  1. a completed WRF run's finest level (d03, then d02) that contains the place (finer grid, then
     newest run);
  2. a run's outermost grid (d01), by the same order;
  3. GFS 0.25 deg, interpolated bilinearly from the four surrounding grid points (anywhere).
WRF has no visibility or CAPE; those come from GFS, interpolated between its hours.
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

SOURCE_LABEL = {"d03": "WRF 2 km", "d02": "WRF 6 km", "d01": "WRF 18 km", "gfs": "GFS 0.25°", "ifs": "IFS 0.25°"}
_SURFACE = ("t2", "rh2", "u10", "v10", "precip_rate", "cloud_cover")

# Surface fields of WRF volumes, keyed by (path, mtime): a volume is decoded once.
_vol_cache: "OrderedDict[tuple, tuple]" = OrderedDict()
_vol_lock = threading.Lock()
_VOL_CACHE_MAX = 640  # a 24 h run with three domains writes 291 volumes at 15 min output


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


def _runs_covering(lat: float, lon: float, run_id: Optional[str] = None) -> List[dict]:
    """Completed runs (daily or not) whose grid contains the point, newest first:
    [{run_id, init, name, domains: {domain: {dx_m, files: {valid_time: path}}}}]. Runs whose forecast
    has ended are left out (the expiry job deletes them); ``run_id`` restricts to that run."""
    from database.database import SessionLocal
    from database.models import WrfRuns
    from routes.wrf import volume_files, volume_time
    from volume import format as vf

    out = []
    with SessionLocal() as db:
        q = db.query(WrfRuns).filter(WrfRuns.status == "COMPLETED")
        if run_id:
            q = q.filter(WrfRuns.id == run_id)
        rows = q.order_by(WrfRuns.init_time.desc()).all()
        runs = [(r.id, r.init_time, r.name or (r.config or {}).get("name")) for r in rows]
    now = dt.datetime.now(dt.timezone.utc)
    for run_id, init, name in runs:
        domains = {}
        for dom in ("d03", "d02", "d01"):
            files = volume_files(run_id, dom)
            if not files:
                continue
            g = vf.read(files[0])[0]["grid"]
            w, s, e, n = g["bbox"]
            if w <= lon <= e and s <= lat <= n:
                mid = math.cos(math.radians((s + n) / 2))
                dx_m = (e - w) * 111_320.0 * mid / max(1, g.get("nx", 2) - 1)
                domains[dom] = {"dx_m": dx_m, "files": {volume_time(p): p for p in files}}
        if domains and max(t for d in domains.values() for t in d["files"]) >= now:
            out.append({"run_id": run_id, "init": init, "name": name, "domains": domains})
    return out


_DOMAIN_ORDER = {"d03": 0, "d02": 1, "d01": 2}


def _rank(dom: str, dx_m: float, init: str) -> tuple:
    """Sort key, best first: the innermost level (d03 > d02 > d01), then the finer grid, then the
    newest init."""
    return (_DOMAIN_ORDER.get(dom, 9), round(dx_m / 100.0), -_init_key(init))


def _init_key(init) -> float:
    """Sortable number for an init time (a datetime or a string such as 2026111600)."""
    if isinstance(init, dt.datetime):
        return init.timestamp()
    digits = "".join(c for c in str(init) if c.isdigit())
    return float(digits or 0)


def _wind(u: Optional[float], v: Optional[float]) -> Tuple[Optional[float], Optional[float]]:
    if u is None or v is None or math.isnan(u) or math.isnan(v):
        return None, None
    # Meteorological direction: where the wind blows FROM, degrees clockwise from north.
    return math.hypot(u, v), (math.degrees(math.atan2(-u, -v)) + 360.0) % 360.0


def _clean(x: Optional[float], nd: int = 1) -> Optional[float]:
    return None if x is None or (isinstance(x, float) and math.isnan(x)) else round(float(x), nd)


def parse_source(source: str) -> Tuple[str, Optional[str]]:
    """("auto"|"gfs"|"ifs"|"wrf", run_id or None); 400 for anything else."""
    s = (source or "auto").strip()
    low = s.lower()
    if low in ("auto", "gfs", "ifs"):
        return low, None
    if low.startswith("wrf:") and len(s) > 4:
        return "wrf", s[4:]
    raise HTTPException(status_code=400, detail=f"Unknown source {source!r}; use auto, gfs, ifs or wrf:<run id>")


def _model_series(model: str, lat: float, lon: float):
    """({valid time: fields}, cycle init) for one global model's newest cycle, from its point cubes."""
    cycle = ff.latest_cycle(model)
    out: Dict[dt.datetime, Dict[str, float]] = {}
    if cycle is None or not cycle.files:
        return out, None
    paths = [cycle.files[h] for h in cycle.hours]
    point_cube.ensure_cubes(paths)  # cubes missing for older downloads: built once, in parallel
    for h in cycle.hours:
        cube = point_cube.cube_path(cycle.files[h])
        try:
            out[cycle.valid_time(h)] = point_cube.sample(cube, lat, lon)
        except (OSError, ValueError):
            continue
    return out, cycle.init


def _interp_model(series: Dict[dt.datetime, Dict[str, float]], t: dt.datetime) -> Dict[str, float]:
    """The global model's fields at ``t``: its own values at its valid times, linear in time between
    two of them (WRF writes output between GFS hours), {} outside the series."""
    if t in series:
        return series[t]
    before = max((s for s in series if s < t), default=None)
    after = min((s for s in series if s > t), default=None)
    if before is None or after is None:
        return {}
    f = (t - before) / (after - before)
    a, b = series[before], series[after]
    return {k: a[k] * (1 - f) + b[k] * f for k in a.keys() & b.keys()}


def point_series(lat: float, lon: float, source: str = "auto") -> dict:
    """``source``: auto (best covering WRF run per hour, else GFS), gfs, ifs, or wrf:<run id>
    (that run only: its nest where the place is inside it, else its parent; hours outside the
    run are not returned)."""
    kind, only_run = parse_source(source)
    gfs: Dict[dt.datetime, Dict[str, float]] = {}
    init = None
    base = "ifs" if kind == "ifs" else "gfs"
    if kind != "wrf":
        gfs, init = _model_series(base, lat, lon)

    # Per hour, the best covering run wins: nest before parent, finer grid, then newest init.
    wrf: Dict[dt.datetime, Tuple[tuple, str, str, Optional[str], float, Dict[str, float]]] = {}
    covering: List[dict] = []
    if kind in ("auto", "wrf"):
        try:
            covering = _runs_covering(lat, lon, only_run) if only_run else _runs_covering(lat, lon)
        except Exception:  # noqa: BLE001 - WRF is an extra; GFS alone still answers
            logger.exception("WRF run lookup failed")
            if kind == "wrf":
                raise
            covering = []
        if kind == "wrf" and not covering:
            raise HTTPException(status_code=404,
                                detail="That WRF run is not available here (it has expired or does not cover this place)")
    for run in covering:
        for dom, d in run["domains"].items():
            rank = _rank(dom, d["dx_m"], run["init"])
            for t, path in d["files"].items():
                if t in wrf and wrf[t][0] <= rank:
                    continue
                try:
                    p = _wrf_point(path, lat, lon)
                except Exception:  # noqa: BLE001
                    logger.exception("WRF point read failed for %s", path)
                    p = None
                if p is not None:
                    wrf[t] = (rank, dom, run["run_id"], run.get("name"), d["dx_m"], p)

    times = sorted(set(gfs) | set(wrf))
    if not times:
        raise HTTPException(status_code=404, detail="No forecast data available")
    hours = []
    for t in times:
        g = _interp_model(gfs, t)
        if t in wrf:
            _, dom, run_id, run_name, dx_m, p = wrf[t]
            vals = {**g, **{k: v for k, v in p.items() if v is not None}}
            src = dom
            label = f"WRF {max(1, round(dx_m / 1000))} km" + (f" · {run_name}" if run_name else "")
        else:
            vals, src, run_id, run_name = g, base, None, None
            label = SOURCE_LABEL[base]
        speed, direction = _wind(vals.get("u10"), vals.get("v10"))
        hours.append({
            "time": ff.iso(t),
            "source": src,
            "run_id": run_id,
            "run_name": run_name,
            "label": label,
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
        "source": source if kind == "wrf" else kind,
        "gfs_init_time": ff.iso(init) if init else None,
        "init_time": ff.iso(init) if init else None,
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
    ci = ff.latest_cycle("ifs")
    vols = glob.glob(os.path.join(wcfg.DATA_DIR, "wrf_volumes", "*", "**", "*.nvol.gz"), recursive=True)
    newest = max((os.path.getmtime(v) for v in vols), default=0.0)
    return (c.init if c else None, len(c.files) if c else 0, ci.init if ci else None,
            len(ci.files) if ci else 0, len(vols), newest)


@router.get("/point")
def get_point_forecast(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=360),
                       source: str = Query("auto")):
    """Forecast at a place (see the module notes for its times). source=auto: WRF (nest or parent of the best covering run) where
    a run covers it, GFS elsewhere; gfs / ifs: that model only; wrf:<run id>: that run only.
    Each entry of "hours" says which model it came from."""
    parse_source(source)
    lon = ((lon + 180.0) % 360.0) - 180.0
    key = (round(lat, 2), round(lon, 2), source, _data_key())
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
    result = point_series(lat, lon, source)
    with _cache_lock:
        _cache[key] = result
        while len(_cache) > 512:
            _cache.popitem(last=False)
    return result
