"""Request limits for WRF runs. The numbers come from the O1 measurement (100 x 100 x 35 at 9 km
took 14.5 min for 6 h on 4 cores, about 2.4 min per forecast hour) and from settings."""
from __future__ import annotations

import datetime as dt
import math
from typing import Any, Dict, List

from wrf.namelist_generator import (CU_OFF_BELOW_DX_M, PHYSICS_PRESETS, PROJECTIONS, TARGET_DX_CHOICES_M,
                                    domains_for, nest_layout)
from wrf.settings import WrfSettings

MIN_DX_M, MAX_DX_M = 3000, 27000
MIN_POINTS_SIDE, MAX_POINTS_SIDE = 30, 200
INTERVAL_H = 3  # spacing of the staged GFS files
GFS_CYCLE_HOURS = 6
NOMADS_KEEPS_DAYS = 9
# ECMWF open data (data.ecmwf.int) keeps about 3 days of cycles online.
ECMWF_KEEPS_DAYS = 3
SEED_KEEPS_DAYS = {"gfs": NOMADS_KEEPS_DAYS, "ifs": ECMWF_KEEPS_DAYS}
PAD_DEG = 5.0  # input is fetched this far beyond the domain


def domain_half_width_deg(dx_m: int, n: int) -> float:
    return dx_m * n / 2 / 111_320.0


def input_radius_deg(lat: float, dx_m: int, e_we: int, e_sn: int) -> tuple[float, float]:
    """(latitude, longitude) half-sizes, in degrees, of the input area a domain needs: its corners
    (half a diagonal) plus PAD_DEG. A degree of longitude shrinks with cos(latitude), so away from
    the equator the area is much wider in longitude than in latitude (at 65 N a 900 km domain spans
    about 19 deg of longitude); sizing it as a square in degrees left the corners without input."""
    half_deg = max(domain_half_width_deg(dx_m, e_we), domain_half_width_deg(dx_m, e_sn)) * math.sqrt(2)
    r_lat = half_deg + PAD_DEG
    edge = min(abs(lat) + r_lat, 85.0)              # the most poleward latitude of the area
    r_lon = min(half_deg / math.cos(math.radians(edge)) + PAD_DEG, 180.0)
    return r_lat, r_lon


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


def estimate_domains(domains: list, hours: int) -> float:
    """Minutes for a list of domains (namelist_generator.domains_for), scaled like
    estimate_minutes: points x time steps, relative to the measured 9 km 100 x 100 run."""
    base_per_hour = 14.5 / 6
    scale = sum(d["e_we"] * d["e_sn"] / 10_000 * (9000 / d["dx"]) for d in domains)
    return round(base_per_hour * scale * hours + 4, 1)


def plan(config: Dict[str, Any]) -> Dict[str, Any]:
    """What a run will be, for the app to show before it is submitted: the domains (outermost
    first) with spacing, size and points, where convection is resolved, and the estimate."""
    doms = domains_for(config)
    hours = int((config["end_time"] - config["start_time"]).total_seconds() // 3600) if config.get("end_time") else 24
    return {
        "domains": [{"level": k + 1, "dx_m": d["dx"], "points": d["e_we"], "size_km": d["size_km"],
                     "ratio": d["ratio"], "cumulus": d["dx"] >= CU_OFF_BELOW_DX_M} for k, d in enumerate(doms)],
        "estimated_minutes": estimate_domains(doms, hours),
    }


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

    seed = str(config.get("seed_model") or "gfs").lower()
    if seed not in SEED_KEEPS_DAYS:
        errors.append("seed_model must be 'gfs' or 'ifs'")
    if config.get("physics_suite", "CONUS") not in PHYSICS_PRESETS:
        errors.append(f"physics_suite must be one of {', '.join(PHYSICS_PRESETS)}")

    if start.minute or start.second or start.hour % GFS_CYCLE_HOURS:
        errors.append("start_time must be a GFS cycle: 00, 06, 12 or 18 UTC on the hour")
    keeps = SEED_KEEPS_DAYS.get(seed, NOMADS_KEEPS_DAYS)
    if start < now - dt.timedelta(days=keeps):
        errors.append(f"start_time is older than {keeps:g} days; {seed.upper()} input is no longer available")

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
    if config.get("target_dx_m"):
        if int(config["target_dx_m"]) not in TARGET_DX_CHOICES_M:
            km = ", ".join(f"{v / 1000:g}" for v in TARGET_DX_CHOICES_M)
            errors.append(f"target spacing must be one of {km} km")
        size = float(config.get("target_size_km") or 0)
        if not 30 <= size <= 1500:
            errors.append("target area must be 30 to 1500 km across")
    elif config.get("nest", True) and MIN_DX_M <= dx <= MAX_DX_M:
        try:
            nest_layout(dx, we, sn)
        except ValueError:
            errors.append("the domain is too small to hold the 120 km nest; use more points or a larger dx")

    lat, lon = float(config["center_lat"]), float(config["center_lon"])
    if not -70 <= lat <= 70:
        errors.append("center_lat must be between -70 and 70")
    projection = str(config.get("projection") or "auto").lower()
    if projection not in PROJECTIONS:
        errors.append(f"projection must be one of {', '.join(PROJECTIONS)}")
    elif projection == "mercator" and abs(lat) > 60:
        errors.append("the Mercator projection distorts too much beyond 60 degrees latitude; use lambert or polar")
    elif projection == "polar" and abs(lat) < 30:
        errors.append("the polar projection is only suitable within 30 degrees of a pole (|latitude| 30 or more); "
                      "use lambert or mercator")
    name = config.get("name")
    if name is not None and len(str(name)) > 80:
        errors.append("name is limited to 80 characters")
    if not -180 <= lon <= 180:
        errors.append("center_lon must be between -180 and 180")
    else:
        _, r = input_radius_deg(float(config["center_lat"]), dx, we, sn)
        if (lon % 360) - r < 0 or (lon % 360) + r > 360:
            errors.append("domains whose input area crosses the 0 degree meridian are not supported yet")
    return errors
