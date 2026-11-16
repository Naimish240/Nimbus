"""Request limits for WRF runs. The numbers come from the O1 measurement (100 x 100 x 35 at 9 km
took 14.5 min for 6 h on 4 cores, about 2.4 min per forecast hour) and from settings."""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List

from wrf.namelist_generator import PHYSICS_PRESETS, nest_layout
from wrf.settings import WrfSettings

MIN_DX_M, MAX_DX_M = 3000, 27000
MIN_POINTS_SIDE, MAX_POINTS_SIDE = 30, 200
INTERVAL_H = 3  # spacing of the staged GFS files
GFS_CYCLE_HOURS = 6
NOMADS_KEEPS_DAYS = 9
PAD_DEG = 5.0  # input is fetched this far beyond the domain


def domain_half_width_deg(dx_m: int, n: int) -> float:
    return dx_m * n / 2 / 111_320.0


def estimate_minutes(dx_m: int, e_we: int, e_sn: int, hours: int, nest: bool = True) -> float:
    """Rough wall-clock estimate scaled from the measured 14.5 min for 6 h at 9 km, 100 x 100.
    Cost grows with points and with the smaller time step at finer spacing; the ~2 km nest that
    every run gets is costed the same way."""
    base_per_hour = 14.5 / 6
    scale = (e_we * e_sn) / 10_000 * (9000 / dx_m)
    if nest:
        try:
            n = nest_layout(dx_m, e_we, e_sn)
            scale += (n["e_we"] * n["e_sn"]) / 10_000 * (9000 / n["dx"])
        except ValueError:
            pass  # too small for a nest; validate() reports it
    return round(base_per_hour * scale * hours + 4, 1)  # +4 for table / WPS overhead


def validate(config: Dict[str, Any], s: WrfSettings, now: dt.datetime | None = None) -> List[str]:
    """A list of problems with a run request; empty if it is acceptable."""
    now = now or dt.datetime.now(dt.timezone.utc)
    errors: List[str] = []
    start: dt.datetime = config["start_time"]
    end: dt.datetime = config["end_time"]
    if start.tzinfo is None:
        start = start.replace(tzinfo=dt.timezone.utc)
    if end.tzinfo is None:
        end = end.replace(tzinfo=dt.timezone.utc)

    if config.get("seed_model", "gfs").lower() != "gfs":
        errors.append("seed_model must be 'gfs' (IFS is not supported as a WRF seed yet)")
    if config.get("physics_suite", "CONUS") not in PHYSICS_PRESETS:
        errors.append(f"physics_suite must be one of {', '.join(PHYSICS_PRESETS)}")

    if start.minute or start.second or start.hour % GFS_CYCLE_HOURS:
        errors.append("start_time must be a GFS cycle: 00, 06, 12 or 18 UTC on the hour")
    if start < now - dt.timedelta(days=NOMADS_KEEPS_DAYS):
        errors.append(f"start_time is older than {NOMADS_KEEPS_DAYS} days; GFS input is no longer available")

    hours = (end - start).total_seconds() / 3600
    if hours <= 0:
        errors.append("end_time must be after start_time")
    elif hours % INTERVAL_H:
        errors.append(f"the run length must be a multiple of {INTERVAL_H} hours")
    elif hours > s.max_hours:
        errors.append(f"the run length is limited to {s.max_hours} hours")

    dx = int(config.get("grid_dx_m", 9000))
    if not MIN_DX_M <= dx <= MAX_DX_M:
        errors.append(f"grid_dx_m must be between {MIN_DX_M} and {MAX_DX_M}")
    we, sn = int(config.get("e_we", 100)), int(config.get("e_sn", 100))
    for name, n in (("e_we", we), ("e_sn", sn)):
        if not MIN_POINTS_SIDE <= n <= MAX_POINTS_SIDE:
            errors.append(f"{name} must be between {MIN_POINTS_SIDE} and {MAX_POINTS_SIDE}")
    if we * sn > s.max_points:
        errors.append(f"e_we x e_sn is limited to {s.max_points} points")
    if config.get("nest", True) and MIN_DX_M <= dx <= MAX_DX_M:
        try:
            nest_layout(dx, we, sn)
        except ValueError:
            errors.append("the domain is too small to hold the 120 km nest; use more points or a larger dx")

    lat, lon = float(config["center_lat"]), float(config["center_lon"])
    if not -70 <= lat <= 70:
        errors.append("center_lat must be between -70 and 70")
    if not -180 <= lon <= 180:
        errors.append("center_lon must be between -180 and 180")
    else:
        r = max(domain_half_width_deg(dx, we), domain_half_width_deg(dx, sn)) + PAD_DEG
        if (lon % 360) - r < 0 or (lon % 360) + r > 360:
            errors.append("domains whose input area crosses the 0 degree meridian are not supported yet")
    return errors
