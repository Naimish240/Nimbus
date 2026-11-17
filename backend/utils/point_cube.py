"""Fast point time series for the forecast screen.

Reading a point out of 49 global GFS GRIB files takes about a minute (each 60 MB file has to be
scanned). Instead, when an hour is downloaded its surface fields are stored once as a
memory-mapped float16 cube on the 0.25 deg grid ("point cube", ~16 MB per hour); a point series
is then 49 small reads.

Fields (in this order), in the units the app shows:
  t2 (degC), rh2 (%), u10, v10 (m/s), precip (mm/h), cloud (%), vis (m), cape (J/kg)
"""
from __future__ import annotations

import glob
import logging
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Dict, List, Optional

import numpy as np

logger = logging.getLogger(__name__)

NLAT, NLON = 721, 1440           # GFS 0.25 deg: lat 90 -> -90, lon 0 -> 359.75
FIELDS = ["t2", "rh2", "u10", "v10", "precip", "cloud", "vis", "cape"]
# (shortName, typeOfLevel, level) -> field, conversion
_WANT = {
    ("2t", "heightAboveGround", 2): ("t2", lambda v: v - 273.15),
    ("2r", "heightAboveGround", 2): ("rh2", lambda v: v),
    ("10u", "heightAboveGround", 10): ("u10", lambda v: v),
    ("10v", "heightAboveGround", 10): ("v10", lambda v: v),
    ("prate", "surface", 0): ("precip", lambda v: v * 3600.0),   # kg m-2 s-1 -> mm/h
    ("tcc", "atmosphere", 0): ("cloud", lambda v: v),
    ("vis", "surface", 0): ("vis", lambda v: v),
    ("cape", "surface", 0): ("cape", lambda v: v),
}
_GFS_RE = re.compile(r"^gfs_(\d{8})_t(\d{2})z_f(\d{3})\.grib2$")
_IFS_RE = re.compile(r"^(\d{8})(\d{2})0000-(\d+)h-oper-fc\.grib2$")
# IFS shortName -> field, conversion (2d -> rh2 and tp -> precip are derived below). IFS grids start
# at longitude -180; cubes are stored from 0 like GFS's so sample() serves both.
_IFS_WANT = {
    "2t": ("t2", lambda v: v - 273.15),
    "10u": ("u10", lambda v: v),
    "10v": ("v10", lambda v: v),
    "tprate": ("precip", lambda v: v * 3600.0),   # kg m-2 s-1 -> mm/h
    "tcc": ("cloud", lambda v: v * 100.0),        # fraction -> %
    "mucape": ("cape", lambda v: v),
    "cape": ("cape", lambda v: v),
}
_build_lock = threading.Lock()


def cube_path(grib_path: str) -> str:
    """data/GFS/gfs_YYYYMMDD_tHHz_fFFF.grib2 -> data/GFS/points/YYYYMMDDHH/fFFF.f16;
    data/IFS/YYYYMMDDHH0000-<step>h-oper-fc.grib2 -> data/IFS/points/YYYYMMDDHH/fFFF.f16"""
    name = os.path.basename(grib_path)
    m = _GFS_RE.match(name)
    if m:
        cyc, hh = m.group(1) + m.group(2), int(m.group(3))
    else:
        m = _IFS_RE.match(name)
        if not m:
            raise ValueError(f"not a GFS or IFS hour file: {grib_path}")
        cyc, hh = m.group(1) + m.group(2), int(m.group(3))
    return os.path.join(os.path.dirname(grib_path), "points", cyc, f"f{hh:03d}.f16")


def _is_hour_file(path: str) -> bool:
    n = os.path.basename(path)
    return bool(_GFS_RE.match(n) or _IFS_RE.match(n))


def _read_ifs(grib_path: str) -> dict:
    """Raw IFS fields of one file by shortName, reordered to lon 0..359.75 (rows lat 90 -> -90)."""
    import eccodes

    out = {}
    with open(grib_path, "rb") as fh:
        while True:
            g = eccodes.codes_grib_new_from_file(fh)
            if g is None:
                break
            try:
                name = eccodes.codes_get(g, "shortName")
                if name in ("2t", "2d", "10u", "10v", "tprate", "tp", "tcc", "mucape", "cape") and name not in out:
                    if (eccodes.codes_get(g, "Nj"), eccodes.codes_get(g, "Ni")) == (NLAT, NLON):
                        v = eccodes.codes_get_values(g).reshape(NLAT, NLON)
                        if eccodes.codes_get(g, "latitudeOfFirstGridPointInDegrees") < 0:
                            v = v[::-1]  # south-first -> north-first
                        first_lon = eccodes.codes_get(g, "longitudeOfFirstGridPointInDegrees")
                        out[name] = np.roll(v, -int(round(((first_lon % 360.0) / 0.25))), axis=1)
            finally:
                eccodes.codes_release(g)
    return out


def _build_ifs_cube(grib_path: str, out: str) -> Optional[str]:
    raw = _read_ifs(grib_path)
    cube = np.full((len(FIELDS), NLAT, NLON), np.nan, dtype=np.float32)
    have = False
    for short, (name, conv) in _IFS_WANT.items():
        if short in raw and np.isnan(cube[FIELDS.index(name)]).all():
            cube[FIELDS.index(name)] = conv(raw[short])
            have = True
    if "2t" in raw and "2d" in raw:  # relative humidity from the dewpoint (Magnus)
        t, td = raw["2t"] - 273.15, raw["2d"] - 273.15
        a, b = 17.625, 243.04
        cube[FIELDS.index("rh2")] = np.clip(100.0 * np.exp(a * td / (b + td) - a * t / (b + t)), 0, 100)
    if "tprate" not in raw and "tp" in raw:  # accumulated tp (m): difference to the previous step
        m = _IFS_RE.match(os.path.basename(grib_path))
        step = int(m.group(3))
        prev = os.path.join(os.path.dirname(grib_path), f"{m.group(1)}{m.group(2)}0000-{step - 3}h-oper-fc.grib2")
        if step >= 3 and os.path.exists(prev):
            p = _read_ifs(prev).get("tp")
            if p is not None:
                cube[FIELDS.index("precip")] = np.maximum(raw["tp"] - p, 0) * 1000.0 / 3.0
    if not have:
        return None
    os.makedirs(os.path.dirname(out), exist_ok=True)
    tmp = f"{out}.{os.getpid()}.part"
    cube.astype(np.float16).tofile(tmp)
    os.replace(tmp, out)
    return out


def build_cube(grib_path: str) -> Optional[str]:
    """Extract the surface fields of one GFS or IFS hour into its point cube. Missing fields are NaN."""
    import eccodes

    out = cube_path(grib_path)
    if os.path.exists(out):
        return out
    if _IFS_RE.match(os.path.basename(grib_path)):
        return _build_ifs_cube(grib_path, out)
    cube = np.full((len(FIELDS), NLAT, NLON), np.nan, dtype=np.float32)
    seen = set()
    with open(grib_path, "rb") as fh:
        while True:
            g = eccodes.codes_grib_new_from_file(fh)
            if g is None:
                break
            try:
                key = (eccodes.codes_get(g, "shortName"), eccodes.codes_get(g, "typeOfLevel"),
                       eccodes.codes_get(g, "level"))
                if key in _WANT and key not in seen and eccodes.codes_get(g, "stepType") == "instant":
                    if (eccodes.codes_get(g, "Nj"), eccodes.codes_get(g, "Ni")) == (NLAT, NLON):
                        name, conv = _WANT[key]
                        cube[FIELDS.index(name)] = conv(eccodes.codes_get_values(g).reshape(NLAT, NLON))
                        seen.add(key)
            finally:
                eccodes.codes_release(g)
    if not seen:
        return None
    os.makedirs(os.path.dirname(out), exist_ok=True)
    tmp = f"{out}.{os.getpid()}.part"
    cube.astype(np.float16).tofile(tmp)
    os.replace(tmp, out)  # atomic: readers never see half a cube
    return out


def ensure_cubes(grib_paths: List[str], workers: int = 4) -> None:
    """Build every missing cube (in parallel); used after a download and lazily by the API."""
    todo = [p for p in grib_paths if _is_hour_file(p) and not os.path.exists(cube_path(p))]
    if not todo:
        return
    with _build_lock, ThreadPoolExecutor(max_workers=workers) as ex:
        for p, r in zip(todo, ex.map(_safe_build, todo)):
            if r is None:
                logger.warning("No point cube for %s", p)


def _safe_build(p: str) -> Optional[str]:
    try:
        return build_cube(p)
    except Exception:  # noqa: BLE001 - one bad file must not stop the rest
        logger.exception("Point cube failed for %s", p)
        return None


def ensure_cubes_in_background(grib_paths: List[str]) -> None:
    threading.Thread(target=ensure_cubes, args=(grib_paths,), name="point-cubes", daemon=True).start()


def sample(cube_file: str, lat: float, lon: float) -> Dict[str, float]:
    """Bilinear value of every field at (lat, lon) from one cube (memory-mapped, so only the
    four surrounding cells are read)."""
    a = np.memmap(cube_file, dtype=np.float16, mode="r", shape=(len(FIELDS), NLAT, NLON))
    y = (90.0 - lat) / 0.25
    x = (lon % 360.0) / 0.25
    j0 = int(np.clip(np.floor(y), 0, NLAT - 2))
    i0 = int(np.floor(x)) % NLON
    i1 = (i0 + 1) % NLON
    fy, fx = y - j0, x - np.floor(x)
    out = {}
    for k, name in enumerate(FIELDS):
        q = np.array([[a[k, j0, i0], a[k, j0, i1]], [a[k, j0 + 1, i0], a[k, j0 + 1, i1]]], dtype=np.float64)
        v = (q[0, 0] * (1 - fx) + q[0, 1] * fx) * (1 - fy) + (q[1, 0] * (1 - fx) + q[1, 1] * fx) * fy
        out[name] = float(v)
    return out


def cleanup(data_gfs_dir: str, keep_cycles: List[str]) -> None:
    """Remove point cubes of cycles not in keep_cycles (YYYYMMDDHH)."""
    for d in glob.glob(os.path.join(data_gfs_dir, "points", "*")):
        if os.path.basename(d) not in keep_cycles:
            for f in glob.glob(os.path.join(d, "*")):
                os.remove(f)
            os.rmdir(d)
