"""Stage the GFS input a run needs, inside its own run directory.

Each run has its own `input/` because the regional subset depends on the domain: two domains at
the same cycle need different files, so a shared per-cycle directory would be wrong.
"""
from __future__ import annotations

import datetime as dt
import os
import re
import time
from typing import Any, Callable, Dict, List, Optional

from wrf.settings import WrfSettings
from wrf.validation import INTERVAL_H, input_radius_deg


class StagingError(RuntimeError):
    """Input data for a run is missing or could not be fetched."""


def input_files(config: Dict[str, Any]) -> List[str]:
    """File names the run needs, one per input interval from f000 to the end."""
    start: dt.datetime = config["start_time"]
    hours = int((config["end_time"] - start).total_seconds() // 3600)
    if seed_of(config) == "ifs":
        return [f"ifs.t{start:%H}z.f{h:03d}.grib2" for h in range(0, hours + 1, INTERVAL_H)]
    return [f"gfs.t{start:%H}z.pgrb2.0p25.f{h:03d}" for h in range(0, hours + 1, INTERVAL_H)]


def seed_of(config: Dict[str, Any]) -> str:
    return str(config.get("seed_model") or "gfs").lower()


SEED_LABEL = {"gfs": "GFS", "ifs": "IFS"}
SEED_SOURCE = {
    "gfs": "NOMADS keeps about 10 days of cycles and publishes a cycle roughly 4 hours after its time.",
    "ifs": "ECMWF keeps about 3 days of open data and publishes a cycle roughly 7-8 hours after its time.",
}
_HOUR_RE = re.compile(r"\.f(\d{3})(?:\.grib2)?$")


def _hour(name: str) -> int:
    return int(_HOUR_RE.search(name).group(1))


def download_bbox(config: Dict[str, Any]) -> Dict[str, float]:
    """Subregion to request: the domain plus padding, longitudes in 0..360 as NOMADS wants."""
    lat, lon = float(config["center_lat"]), float(config["center_lon"]) % 360
    r_lat, r_lon = input_radius_deg(lat, int(config["grid_dx_m"]), int(config["e_we"]), int(config["e_sn"]))
    return {
        "left": round(lon - r_lon, 2), "right": round(lon + r_lon, 2),
        "bottom": round(max(lat - r_lat, -90), 2), "top": round(min(lat + r_lat, 90), 2),
    }


def _present(path: str) -> bool:
    return os.path.exists(path) and os.path.getsize(path) > 0


GRID_TOLERANCE_DEG = 0.3  # NOMADS cuts the subregion on its 0.25 degree grid


def check_grib(path: str, bbox: Dict[str, float]) -> Optional[str]:
    """None when the file is a complete GRIB covering `bbox`, else the reason it is not."""
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            head = f.read(4)
            f.seek(max(0, size - 4))
            tail = f.read(4)
    except OSError as e:
        return f"cannot be read ({e})"
    if head != b"GRIB":
        return "is not a GRIB file"
    if tail != b"7777":
        return "is truncated (no GRIB end marker)"
    try:
        import eccodes

        with open(path, "rb") as f:
            g = eccodes.codes_grib_new_from_file(f)
            if g is None:
                return "holds no GRIB message"
            try:
                lat1 = eccodes.codes_get(g, "latitudeOfFirstGridPointInDegrees")
                lat2 = eccodes.codes_get(g, "latitudeOfLastGridPointInDegrees")
                lon1 = eccodes.codes_get(g, "longitudeOfFirstGridPointInDegrees") % 360
                lon2 = eccodes.codes_get(g, "longitudeOfLastGridPointInDegrees") % 360
            finally:
                eccodes.codes_release(g)
    except Exception as e:  # noqa: BLE001 - an unreadable message is a bad file
        return f"could not be decoded ({e})"
    if lon2 < lon1:
        lon2 += 360
    left, right = bbox["left"] % 360 if bbox["left"] < 0 else bbox["left"], bbox["right"]
    if right < left:
        right += 360
    tol = GRID_TOLERANCE_DEG
    if (min(lat1, lat2) > bbox["bottom"] + tol or max(lat1, lat2) < bbox["top"] - tol
            or lon1 > left + tol or lon2 < right - tol):
        return (f"does not cover the domain (file lat {min(lat1, lat2):g}..{max(lat1, lat2):g}, "
                f"lon {lon1:g}..{lon2:g}; need lat {bbox['bottom']:g}..{bbox['top']:g}, "
                f"lon {left:g}..{right:g})")
    return None


def _utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name) or default)
    except ValueError:
        return default


def stage_inputs(
    run_dir: str,
    config: Dict[str, Any],
    settings: WrfSettings,
    fetch: Optional[Callable[..., str]] = None,
    cancelled: Callable[[], bool] = lambda: False,
    log: Callable[[str], None] = lambda msg: None,
    probe: Optional[Callable[[str, str, int], bool]] = None,
    check: Optional[Callable[[str, Dict[str, float]], Optional[str]]] = None,
    sleep: Callable[[float], None] = time.sleep,
    now: Callable[[], dt.datetime] = _utcnow,
) -> str:
    """Make sure `<run_dir>/input` holds every needed GRIB file, complete and covering the domain;
    returns that directory.

    Missing files are downloaded when WRF_AUTO_STAGE is on, otherwise the run fails with a message
    naming them. An hour NOMADS has not published yet is waited for (WRF_INPUT_POLL_S between
    checks, up to WRF_INPUT_WAIT_H hours). A bad file is deleted and fetched once more.
    `fetch`, `probe`, `check`, `sleep` and `now` are injectable for tests; the defaults are
    scripts/download_gfs_wrf.fetch / _exists and `check_grib`.
    """
    in_dir = os.path.join(run_dir, "input")
    os.makedirs(in_dir, exist_ok=True)
    names = input_files(config)
    start: dt.datetime = config["start_time"]
    bbox = download_bbox(config)
    check = check or check_grib
    cycle = f"{start:%Y-%m-%d %H}z"
    poll_s = max(1.0, _env_float("WRF_INPUT_POLL_S", 600))
    wait_h = _env_float("WRF_INPUT_WAIT_H", 6)
    seed = seed_of(config)
    src = SEED_LABEL.get(seed, seed.upper())
    if fetch is None or probe is None:
        if seed == "ifs":
            from scripts import download_ifs_wrf as dl

            fetch = fetch or dl.fetch
            probe = probe or dl.published
        else:
            from scripts import download_gfs_wrf as dl

            fetch = fetch or dl.fetch
            probe = probe or dl._exists

    valid: set = set()
    refetched: set = set()

    def verify(name: str) -> bool:
        """True when the file is fine; a bad one is deleted (and the run fails if it was fetched before)."""
        path = os.path.join(in_dir, name)
        problem = check(path, bbox)
        if problem is None:
            return True
        os.remove(path)
        log(f"  {name} {problem}; deleted")
        if name in refetched:
            raise StagingError(f"{src} {cycle} f{_hour(name):03d} is still bad after a second download: {name} {problem}")
        refetched.add(name)
        return False

    for name in names:
        if _present(os.path.join(in_dir, name)):
            if verify(name):
                valid.add(name)
        elif os.path.exists(os.path.join(in_dir, name)):
            os.remove(os.path.join(in_dir, name))  # empty leftover
    if valid:
        log(f"{src} {cycle}: {len(valid)} of {len(names)} input files already present and valid")

    def pending() -> list:
        return [n for n in names if n not in valid]

    if pending() and not settings.auto_stage:
        raise StagingError(f"{src} input is missing in {in_dir}: {', '.join(pending())}")

    deadline: Optional[dt.datetime] = None
    announced: Optional[tuple] = None
    while pending():
        if cancelled():
            return in_dir
        unpublished = []
        todo = pending()
        if todo:
            log(f"Downloading {src} {cycle} input: {len(todo)} of {len(names)} files to fetch")
        for i, name in enumerate(todo, 1):
            if cancelled():
                return in_dir
            hour = _hour(name)
            date_s, hh = f"{start:%Y%m%d}", f"{start:%H}"
            if not probe(date_s, hh, hour):
                # Hours appear in order: this one and every later one are not out yet.
                unpublished = [n for n in todo[i - 1:]]
                break
            ok = False
            for attempt in (1, 2):
                log(f"  {src} f{hour:03d} ({i}/{len(todo)})")
                try:
                    fetch(date_s, hh, hour, bbox, in_dir)
                except Exception as e:  # noqa: BLE001 - report any download failure as a staging failure
                    raise StagingError(
                        f"Could not download {src} {cycle} f{hour:03d} ({e}). "
                        + SEED_SOURCE.get(seed, "")
                    ) from e
                if verify(name):
                    ok = True
                    break
            if not ok:  # unreachable: verify raises on the second failure
                raise StagingError(f"{src} {cycle} f{hour:03d} could not be downloaded intact")
            valid.add(name)
        if not unpublished:
            continue
        t = now()
        if deadline is None:
            deadline = t + dt.timedelta(hours=wait_h)
        if t >= deadline:
            hours = ", ".join(f"f{_hour(n):03d}" for n in unpublished)
            raise StagingError(f"{src} {cycle} was not fully published after {wait_h:g} h of waiting: missing {hours}")
        key = (unpublished[0], deadline)
        if announced != key:
            announced = key
            log(f"Waiting for {src} {cycle} f{_hour(unpublished[0]):03d} to be published "
                f"(checking every {poll_s / 60:g} min, giving up at {deadline:%H:%M}Z)")
        wake = t + dt.timedelta(seconds=poll_s)
        while now() < wake:
            if cancelled():
                return in_dir
            sleep(min(2.0, max(0.0, (wake - now()).total_seconds())))
        if cancelled():
            return in_dir
    log(f"{src} {cycle} input verified: {len(names)} files")
    return in_dir
