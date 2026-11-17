"""Serve processed 3D volumes (format: volume/FORMAT.md) for a bounding box and time.

A volume is computed on first request and cached on disk, so later requests for the same
(cycle, hour, box) are a file read. Its source GRIB is the pre-downloaded regional file
(``gfsvol_*.grib2``, NIMBUS_VOLUME_BBOX) when that covers the box; anywhere else the same fields
are fetched from NOMADS for just that box, so every user gets 3D data wherever they pin.
"""
import datetime as dt
import math
import os
import re
import threading
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from scripts.download_gfs import volume_bbox
from utils import forecast_files as ff
from volume import format as vf
from volume import gfs as vgfs

router = APIRouter(prefix="/volume", tags=["volume"])

CACHE_DIR = os.path.join(ff.DATA_DIR, "volume_cache")
GRID_DEG = 0.25
MAX_SPAN_DEG = 20.0

_locks: dict = {}
_locks_guard = threading.Lock()


def _lock_for(key: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


# At most this many on-demand NOMADS fetches at once (polite to NOAA, keeps the server responsive).
_fetch_slots = threading.BoundedSemaphore(2)


def _parse_bbox(raw: Optional[str]) -> tuple:
    """W,S,E,N in degrees, snapped outward to the 0.25 deg grid. Without a bbox: the pre-downloaded
    region."""
    region = volume_bbox()
    if raw is None:
        return region
    try:
        w, s, e, n = (float(x) for x in raw.split(","))
    except ValueError:
        raise HTTPException(status_code=400, detail="bbox must be four numbers: west,south,east,north")
    if not (w < e and s < n):
        raise HTTPException(status_code=400, detail="bbox needs west < east and south < north")
    if e - w > MAX_SPAN_DEG or n - s > MAX_SPAN_DEG:
        raise HTTPException(status_code=400, detail=f"bbox is limited to {MAX_SPAN_DEG:g} degrees on each side")
    snap = lambda v, f: f(v / GRID_DEG) * GRID_DEG  # noqa: E731
    w, s = snap(w, math.floor), max(snap(s, math.floor), -90.0)
    e, n = snap(e, math.ceil), min(snap(n, math.ceil), 90.0)
    if not (w < e and s < n):
        raise HTTPException(
            status_code=404,
            detail="bbox is outside the area with 3D data "
                   f"({region[0]:g},{region[1]:g},{region[2]:g},{region[3]:g}); see NIMBUS_VOLUME_BBOX",
        )
    return w, s, e, n


def _wrf_volume(run_id: str, time: Optional[str], domain: str = "d01") -> FileResponse:
    """A completed WRF run's volume nearest to `time`, for the parent (d01) or the ~2 km nest (d02).
    The whole domain is returned (bbox is ignored)."""
    from routes.wrf import volume_files, volume_time

    if not re.fullmatch(r"[A-Za-z0-9_.-]+", run_id):
        raise HTTPException(status_code=400, detail="invalid run_id")
    if domain not in ("d01", "d02", "d03"):
        raise HTTPException(status_code=400, detail="domain must be d01, d02 or d03")
    files = volume_files(run_id, domain)
    if not files:
        raise HTTPException(status_code=404, detail=f"No volumes for WRF run {run_id}")
    target = ff.parse_time(time)
    best = min(files, key=lambda f: abs((volume_time(f) - target).total_seconds()))
    gap_h = abs((volume_time(best) - target).total_seconds()) / 3600
    if gap_h > 1.5:
        raise HTTPException(
            status_code=404,
            detail=f"{target:%Y-%m-%dT%H:%MZ} is outside the run "
                   f"({volume_time(files[0]):%Y-%m-%dT%H:%MZ} to {volume_time(files[-1]):%Y-%m-%dT%H:%MZ})",
        )
    return FileResponse(best, media_type="application/octet-stream",
                        headers={"Content-Encoding": "gzip", "Cache-Control": "public, max-age=3600"})


def _covers(outer, inner) -> bool:
    return outer[0] <= inner[0] and outer[1] <= inner[1] and outer[2] >= inner[2] and outer[3] >= inner[3]


def _volume_grib(cycle, hour: int, box: tuple) -> str:
    """The GRIB with volume fields for this cycle, hour and box: the pre-downloaded regional file
    when it covers the box, else a file fetched for this box from NOMADS (cached)."""
    from scripts import download_gfs as dl

    date_str, hh = f"{cycle.init:%Y%m%d}", f"{cycle.init:%H}"
    regional = dl.volume_file_path(date_str, hh, hour)
    if os.path.exists(regional) and _covers(volume_bbox(), box):
        return regional
    tag = "_".join(f"{v:g}" for v in box)
    path = os.path.join(ff.DATA_DIR, "GFS", "ondemand", f"{cycle.init:%Y%m%d%H}", f"f{hour:03d}_{tag}.grib2")
    if os.path.exists(path):
        return path
    with _lock_for(path):
        if os.path.exists(path):
            return path
        if not _fetch_slots.acquire(timeout=120):
            raise HTTPException(status_code=503, detail="The server is busy fetching other areas; try again shortly")
        try:
            # A little margin so NOMADS returns the edge rows of the box.
            pad = (box[0] - 0.25, box[1] - 0.25, box[2] + 0.25, box[3] + 0.25)
            dl.fetch_gfs_volume_hour(date_str, hh, hour, bbox=pad, out_file=path, raise_errors=True)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(status_code=502, detail=f"Could not fetch GFS for this area from NOMADS: {e}")
        finally:
            _fetch_slots.release()
    return path


@router.get("/{source}")
def get_volume(source: str, time: Optional[str] = Query(None, description="ISO 8601 valid time; default now"),
               bbox: Optional[str] = Query(None, description="west,south,east,north"),
               run_id: Optional[str] = Query(None, description="WRF run id (source=wrf)"),
               domain: str = Query("d01", description="WRF domain: d01 (outermost), d02, d03 (finest)")):
    if source.lower() == "wrf":
        if not run_id:
            raise HTTPException(status_code=400, detail="source=wrf needs run_id")
        return _wrf_volume(run_id, time, domain)
    source = ff.validate_source(source)
    if source == "ifs":
        return _ifs_volume(time, bbox)
    if source != "gfs":
        raise HTTPException(status_code=404, detail=f"No 3D volume data for {source.upper()}")
    box = _parse_bbox(bbox)
    # The main GFS files say which cycle and hours exist; the volume's GRIB is regional.
    cycle, hour, _ = ff.resolve("gfs", ff.parse_time(time))
    grib = _volume_grib(cycle, hour, box)

    tag = "_".join(f"{v:g}" for v in box)
    path = os.path.join(CACHE_DIR, "gfs", f"{cycle.init:%Y%m%d%H}", f"f{hour:03d}_{tag}.nvol.gz")
    if not os.path.exists(path):
        with _lock_for(path):
            if not os.path.exists(path):
                try:
                    vol = vgfs.process_grib(grib, list(box))
                except ValueError as e:
                    raise HTTPException(status_code=404, detail=str(e))
                os.makedirs(os.path.dirname(path), exist_ok=True)
                tmp = f"{path}.{os.getpid()}.part"
                vf.write(vol, tmp)
                os.replace(tmp, path)
    return FileResponse(
        path,
        media_type="application/octet-stream",
        headers={"Content-Encoding": "gzip", "Cache-Control": "public, max-age=3600"},
    )


def _ifs_volume(time: Optional[str], bbox: Optional[str]) -> FileResponse:
    """IFS open data (global files from scripts/download_ifs.py) as a volume. Clouds are
    estimated from humidity and IFS's own low/medium/high cloud cover (volume/ifs.py); the header
    carries "clouds": "estimated"."""
    from volume import ifs as vifs

    box = _parse_bbox(bbox)
    cycle, hour, grib = ff.resolve("ifs", ff.parse_time(time))
    step0 = cycle.files.get(0)
    tag = "_".join(f"{v:g}" for v in box)
    path = os.path.join(CACHE_DIR, "ifs", f"{cycle.init:%Y%m%d%H}", f"f{hour:03d}_{tag}.nvol.gz")
    if not os.path.exists(path):
        with _lock_for(path):
            if not os.path.exists(path):
                try:
                    vol = vifs.process_grib(grib, list(box), step0 if step0 and step0 != grib else None)
                except ValueError as e:
                    raise HTTPException(status_code=404, detail=str(e))
                os.makedirs(os.path.dirname(path), exist_ok=True)
                tmp = f"{path}.{os.getpid()}.part"
                vf.write(vol, tmp)
                os.replace(tmp, path)
    return FileResponse(
        path,
        media_type="application/octet-stream",
        headers={"Content-Encoding": "gzip", "Cache-Control": "public, max-age=3600"},
    )
