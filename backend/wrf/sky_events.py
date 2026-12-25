"""Scores (0-100) for rainbows, lightning, sunrises, sunsets, valley fog, seas of cloud and starry
skies over a WRF run's whole area.

Computed once per run, right after its volumes are written (orchestrator._finish), for every output
time and every grid column, and stored next to the volumes as ``sky_scores.npz`` (one per domain).
routes/alerts.py turns them into events; nothing here depends on a request.

These are forecasts diagnosed from model fields, not observations:

- **lightning**: the app's column score (utils/pod.py and the cold-cloud and radar rules of
  frontend/src/lib/phenomena.ts), as the highest within 10 km: a storm that close is what matters,
  and the model does not place storms more exactly than that.
- **rainbow**: rain within 40 km opposite a sun that is up but no higher than 42 deg, and sky open
  towards the sun. Unlike the single-column score on the pin card this looks around the observer; at
  2 km a column with rain is nearly always overcast, so its own cloud cover says nothing useful.
- **sunrise / sunset**: mid and high cloud overhead to catch the light, little low cloud under it, and
  a gap towards the sun out to 250 km for the light to come through. A heuristic, not yet tuned
  against real skies. With it goes a **tone**, golden (0) to pink (100): high thin cloud and clean, dry
  air lean pink, mid-level cloud and humid, hazy air golden. Dust and smoke matter as much and are not
  in the model, so it is only ever worded as possible.
- **valley_fog**: by daylight, fog in ground that lies lower than its surroundings, within 10 km.
- **cloud_sea**: by daylight, fog or low cloud whose top is below the observer over much of the ground
  within 15 km, with the observer's own sky open. Heights are the model's, which smooths hills: a
  summit is lower in it than in reality, so real viewpoints are missed more often than invented.
  Neither is scored on a grid coarser than 10 km.
- **stars**: night, open sky, dry air and no bright moon. City light is not known here.
"""
from __future__ import annotations

import datetime as dt
import glob
import logging
import os
import re
import threading
from typing import Dict, List, Optional, Tuple

import numpy as np

from utils.pod import pod_lightning_grid, solar_position_grid
from volume import format as vf
from wrf import settings as cfg

logger = logging.getLogger(__name__)

TYPES = ("rainbow", "lightning", "sunrise", "sunset", "valley_fog", "cloud_sea", "stars")
VERSION = 3  # raise when a score changes: older files are computed again
FILE_NAME = "sky_scores.npz"
M_PER_DEG = 111_195.0
# Sun this close to the horizon (deg) counts as sunrise / sunset.
TWILIGHT_DEG = 8.0

_VOL = re.compile(r"^(\d{8}T\d{4})Z\.nvol\.gz$")
_build_lock = threading.Lock()


# ── Moving around a (possibly rotated) model grid ──────────────────────────────────────────

class Grid:
    """A domain's lat/lon arrays and the way from a place to its (row, column)."""

    def __init__(self, lat: np.ndarray, lon: np.ndarray):
        self.lat, self.lon = lat.astype(np.float64), lon.astype(np.float64)
        self.ny, self.nx = lat.shape
        # Metres east / north per step along the columns (i) and the rows (j).
        k = M_PER_DEG * np.cos(np.radians(self.lat))
        self.e_i, self.n_i = np.gradient(self.lon, axis=1) * k, np.gradient(self.lat, axis=1) * M_PER_DEG
        self.e_j, self.n_j = np.gradient(self.lon, axis=0) * k, np.gradient(self.lat, axis=0) * M_PER_DEG
        self.dx = float(np.mean(np.hypot(self.e_i, self.n_i)))

    def locate(self, lat, lon) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(rows, columns, inside) of the nearest columns to places, by Newton steps from the centre."""
        lat, lon = np.broadcast_arrays(np.asarray(lat, float), np.asarray(lon, float))
        j, i = np.full(lat.shape, (self.ny - 1) / 2.0), np.full(lat.shape, (self.nx - 1) / 2.0)
        for _ in range(6):
            jn = np.clip(np.rint(j), 0, self.ny - 1).astype(int)
            in_ = np.clip(np.rint(i), 0, self.nx - 1).astype(int)
            e = (lon - self.lon[jn, in_]) * M_PER_DEG * np.cos(np.radians(self.lat[jn, in_]))
            n = (lat - self.lat[jn, in_]) * M_PER_DEG
            ei, ni, ej, nj = (a[jn, in_] for a in (self.e_i, self.n_i, self.e_j, self.n_j))
            det = ei * nj - ej * ni
            i, j = in_ + (e * nj - n * ej) / det, jn + (n * ei - e * ni) / det
        inside = (j > -0.5) & (j < self.ny - 0.5) & (i > -0.5) & (i < self.nx - 0.5)
        return (np.clip(np.rint(j), 0, self.ny - 1).astype(int),
                np.clip(np.rint(i), 0, self.nx - 1).astype(int), inside)


def offset(lat, lon, azimuth_deg, dist_m):
    a = np.radians(azimuth_deg)
    return (lat + np.cos(a) * dist_m / M_PER_DEG,
            lon + np.sin(a) * dist_m / (M_PER_DEG * np.cos(np.radians(lat))))


def _window(a: np.ndarray, r: int, how) -> np.ndarray:
    """Mean or max of a (2r+1) x (2r+1) box around every column (edges repeated)."""
    if r <= 0:
        return a
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r, r)
        a = how(np.lib.stride_tricks.sliding_window_view(np.pad(a, pad, mode="edge"), 2 * r + 1, axis=axis), axis=-1)
    return a


# ── Lightning ──────────────────────────────────────────────────────────────────────────────

_G, _RD, _CP, _LV, _EPS = 9.80665, 287.04, 1004.6, 2.501e6, 0.622


def _rsat(t_c, p_hpa):
    e = np.minimum(6.112 * np.exp(17.67 * t_c / (t_c + 243.5)), p_hpa * 0.5)
    return _EPS * e / (p_hpa - e)


def cape(ground, psfc, t2, rh2, levels_m, temp, rh) -> np.ndarray:
    """Surface-based CAPE (J/kg) of n columns: ground, psfc, t2, rh2 are (n,), temp and rh (z, n).
    Vectorised port of capeFromSounding in frontend/src/lib/phenomena.ts."""
    z0, t0 = ground.astype(float), t2 + 273.15
    r0 = np.clip(rh2, 1, 100) / 100 * _rsat(t2, psfc)
    p0, tv0 = psfc.astype(float), t0 * (1 + 0.61 * r0)
    tp, sat, out = t0.copy(), np.zeros(len(z0), bool), np.zeros(len(z0))
    for k, z in enumerate(levels_m):
        ok = (z > ground + 50) & np.isfinite(temp[k]) & np.isfinite(rh[k])
        if not ok.any():
            continue
        dz = np.where(ok, z - z0, 1.0)
        tk, q = np.where(ok, temp[k], 0.0) + 273.15, np.clip(np.where(ok, rh[k], 0.0), 0, 100) / 100
        guess = p0 * np.exp(-_G * dz / (_RD * tv0))
        tv1 = tk * (1 + 0.61 * q * _rsat(tk - 273.15, guess))
        p1 = p0 * np.exp(-_G * dz / (_RD * 0.5 * (tv0 + tv1)))
        tv1 = tk * (1 + 0.61 * q * _rsat(tk - 273.15, p1))
        steps = max(1, int(round(float(dz[ok].max()) / 100)))
        h = dz / steps
        for s in range(steps):
            f = (s + 0.5) / steps
            p, tv = p0 * (p1 / p0) ** f, tv0 + (tv1 - tv0) * f
            rs = _rsat(tp - 273.15, p)
            lapse = np.where(sat, _G * (1 + _LV * rs / (_RD * tp)) / (_CP + _LV * _LV * rs * _EPS / (_RD * tp * tp)),
                             _G / _CP)
            mid = tp - lapse * h * 0.5
            tp = np.where(ok, tp - lapse * h, tp)
            sat |= ok & (_rsat(tp - 273.15, p) <= r0)
            tvp = mid * (1 + 0.61 * np.minimum(r0, _rsat(mid - 273.15, p)))
            out += np.where(ok & sat, np.maximum(0.0, _G * (tvp - tv) / tv * h), 0.0)
        z0, p0, tv0 = np.where(ok, z, z0), np.where(ok, p1, p0), np.where(ok, tv1, tv0)
    return out


def lightning_columns(f: Dict[str, np.ndarray], levels_m) -> np.ndarray:
    """The app's lightning score of every column (stormAt in phenomena.ts)."""
    out = np.zeros(f["t2"].shape)
    condensate = sum(np.nan_to_num(f[k]) for k in ("cloud_water", "cloud_ice", "snow"))
    with np.errstate(invalid="ignore"):
        cold = (f["temp"] <= -10) & (condensate >= 0.01)  # charge separates in cloud this cold
    m = cold.any(axis=0) & (f["cloud_cover"] >= 0.4)
    if not m.any():
        return out
    c = cape(f["terrain"][m], f["psfc"][m], f["t2"][m], f["rh2"][m], levels_m, f["temp"][:, m], f["rh"][:, m])
    pod = pod_lightning_grid(c, f["precip_rate"][m], f["cloud_cover"][m] * 100).astype(float)
    if "refl" in f:  # 35-40 dBZ at the -10 degC level or above precedes lightning
        z = np.where(cold[:, m], np.nan_to_num(f["refl"][:, m], nan=-99), -99).max(axis=0)
        pod = np.where(z >= 40, np.maximum(pod, 70), np.where(z >= 35, np.maximum(pod, 50), pod))
    out[m] = pod
    return out


# ── Rainbow ────────────────────────────────────────────────────────────────────────────────

def rainbow_scores(f: Dict[str, np.ndarray], g: Grid, elev: np.ndarray, sun_az: np.ndarray) -> np.ndarray:
    up = (elev > 0) & (elev <= 42)
    rate = np.nan_to_num(f["precip_rate"])
    # Rain that evaporates before the ground still makes a bow.
    rate = np.where((np.nan_to_num(f["rain"]) >= 0.02).any(axis=0), np.maximum(rate, 0.1), rate)
    if not up.any() or not (rate >= 0.1).any():
        return np.zeros(elev.shape)
    strength = np.where(rate >= 1, 1.0, np.where(rate >= 0.1, 0.5 + rate / 2, 0.0))

    # Nearest is best: a bow in rain 40 km off is faint.
    rain = strength.copy()
    for d in np.arange(5_000, 40_001, max(5_000, g.dx)):
        near = 1.0 if d <= 15_000 else 1.0 - 0.6 * (d - 15_000) / 25_000
        for da in (0, -12.5, 12.5, -25, 25):
            j, i, inside = g.locate(*offset(g.lat, g.lon, sun_az + 180 + da, d))
            rain = np.maximum(rain, np.where(inside, strength[j, i] * near, 0))
    # The sun has to reach the rain: mean cloud cover from the observer towards the sun.
    total, count = np.zeros(elev.shape), np.zeros(elev.shape)
    for d in range(0, 40_001, 10_000):
        j, i, inside = g.locate(*offset(g.lat, g.lon, sun_az, d))
        total += np.where(inside, f["cloud_cover"][j, i], 0)
        count += inside
    cover = total / np.maximum(count, 1)
    sun = np.where(cover > 0.85, 0.0, np.clip(1 - 0.85 * (cover - 0.5) / 0.35, 0.15, 1.0))
    # The same weight for the sun's height as utils/pod.py.
    angle = np.select([elev < 10, elev <= 32], [np.maximum(0.15, elev / 10), 1.0], np.maximum(0.05, (42 - elev) / 10))
    return np.where(up, 100 * angle * rain * sun, 0)


# ── Sunrise and sunset ─────────────────────────────────────────────────────────────────────

def cloud_layers(f: Dict[str, np.ndarray], levels_m) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(low, mid, high) cloud cover 0-1: below 2.5 km, to 6 km, and higher, above the ground."""
    agl = np.asarray(levels_m, float)[:, None, None] - f["terrain"][None]
    cf = np.nan_to_num(f["cloud_fraction"])
    band = lambda m: np.where(m, cf, 0).max(axis=0)  # noqa: E731
    return band((agl > 0) & (agl < 2500)), band((agl >= 2500) & (agl < 6000)), band(agl >= 6000)


def visible_sky(layers, g: Grid) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Mean (low, mid, high) cover of the sky one sees, not of one column: down to about 10 deg above
    the horizon, which is further away the higher the cloud."""
    return tuple(_window(a, int(min(25, round(reach / g.dx))), np.mean)
                 for a, reach in zip(layers, (12_000, 25_000, 40_000)))


def glow_scores(layers, g: Grid, outer_layers, outer: Grid, elev: np.ndarray, sun_az: np.ndarray) -> np.ndarray:
    """How vivid a sunrise or sunset is where the sun is near the horizon, else 0. ``outer``: the
    run's largest domain, which reaches far enough towards the sun."""
    near = np.abs(elev) <= TWILIGHT_DEG
    if not near.any():
        return np.zeros(elev.shape)
    low, mid, high = visible_sky(layers, g)
    canopy = np.minimum(1.0, high + 0.8 * mid)
    # Best with a broken sheet to light up; a solid one still colours, a bare sky hardly.
    colour = np.interp(canopy, [0, 0.35, 0.8, 1.0], [0, 1, 1, 0.65])
    block = np.maximum(outer_layers[0], 0.8 * outer_layers[1])
    total, count = np.zeros(elev.shape), np.zeros(elev.shape)
    for d in (50_000, 100_000, 150_000, 200_000, 250_000):
        j, i, inside = outer.locate(*offset(g.lat, g.lon, sun_az, d))
        total += np.where(inside, block[j, i], 0)
        count += inside
    gap = np.where(count > 0, 1 - total / np.maximum(count, 1), 0.6)  # beyond the model: unknown
    return np.where(near, 100 * (1 - 0.9 * low) * gap * (0.15 + 0.85 * colour), 0)


def tone(layers, f: Dict[str, np.ndarray], levels_m, g: Grid) -> np.ndarray:
    """0 (golden) to 100 (pink): the likely colour of a sunrise or sunset, if it is a colourful one."""
    _, mid, high = visible_sky(layers, g)
    high_share = high / np.maximum(high + mid, 0.05)
    agl = np.asarray(levels_m, float)[:, None, None] - f["terrain"][None]
    low = (agl > 0) & (agl < 2000)
    rh = np.where(low, np.nan_to_num(f["rh"]), 0).sum(axis=0) / np.maximum(low.sum(axis=0), 1)
    clean = np.interp(rh, [40, 80], [1, 0])
    return 100 * (0.6 * high_share + 0.4 * clean)


# ── Fog and seas of cloud ──────────────────────────────────────────────────────────────────

DAYLIGHT_DEG = -6.0  # civil twilight: light enough to see fog
HILLS_DX_M = 10_000  # a coarser grid has no valleys to speak of


def fog_columns(f: Dict[str, np.ndarray], levels_m) -> np.ndarray:
    """Fog at the ground, 0-100: cloud water in the lowest 200 m, or calm, dry-weather saturation at
    2 m (shallow fog is thinner than the volume's levels)."""
    agl = np.asarray(levels_m, float)[:, None, None] - f["terrain"][None]
    water = np.where((agl >= 0) & (agl <= 200), np.nan_to_num(f["cloud_water"]), 0).max(axis=0)
    wind = np.hypot(np.nan_to_num(f["u10"]), np.nan_to_num(f["v10"]))
    calm = np.interp(wind, [2, 5], [1, 0])
    dry = np.nan_to_num(f["precip_rate"]) < 0.1
    damp = np.interp(np.nan_to_num(f["rh2"]), [94, 99], [0, 80]) * calm * dry
    return np.maximum(np.interp(water, [0.005, 0.02, 0.1], [0, 60, 100]), damp)


def valley_fog_scores(fog: np.ndarray, terrain: np.ndarray, g: Grid, elev: np.ndarray) -> np.ndarray:
    light = elev >= DAYLIGHT_DEG
    if g.dx > HILLS_DX_M or not light.any() or not (fog > 0).any():
        return np.zeros(fog.shape)
    r = max(1, int(round(10_000 / g.dx)))
    # A valley: ground well below the highest around it, and in the lower half of what is there.
    top, bottom = _window(terrain, r, np.max), -_window(-terrain, r, np.max)
    relief = np.interp(top - terrain, [80, 250], [0, 1]) * (terrain <= (top + bottom) / 2)
    return np.where(light, _window(fog * relief, r, np.max), 0)


def cloud_sea_scores(fog: np.ndarray, f: Dict[str, np.ndarray], levels_m, g: Grid, elev: np.ndarray) -> np.ndarray:
    light = elev >= DAYLIGHT_DEG
    terrain = np.asarray(f["terrain"], float)
    z = np.asarray(levels_m, float)[:, None, None]
    agl = z - terrain[None]
    cloudy = (np.nan_to_num(f["cloud_fraction"]) >= 0.5) & (agl >= 0)
    # Top of the low cloud (m above sea level); fog too shallow for the levels is taken as 100 m deep.
    top = np.where(cloudy & (agl < 2500), z, -np.inf).max(axis=0)
    top = np.maximum(top, np.where(fog >= 50, terrain + 100, -np.inf))
    if g.dx > HILLS_DX_M or not light.any() or not np.isfinite(top).any():
        return np.zeros(fog.shape)
    r = max(1, int(round(15_000 / g.dx)))
    step = max(1, r // 5)
    offs = [(a, b) for a in range(-r, r + 1, step) for b in range(-r, r + 1, step)
            if (a or b) and a * a + b * b <= r * r]
    padded = np.pad(top, r, mode="constant", constant_values=-np.inf)
    ny, nx = terrain.shape
    below = np.zeros(terrain.shape)
    for a, b in offs:
        t = padded[r + a:r + a + ny, r + b:r + b + nx]
        below += np.isfinite(t) & (t <= terrain - 50)
    share = below / len(offs)
    # The observer stands in the open, with sky above.
    own = np.where(cloudy, np.nan_to_num(f["cloud_fraction"]), 0).max(axis=0)
    clear = (1 - np.clip(fog / 50, 0, 1)) * np.interp(own, [0.4, 1.0], [1, 0.4])
    return np.where(light, 100 * np.interp(share, [0.1, 0.45], [0, 1]) * clear, 0)


# ── Stars ──────────────────────────────────────────────────────────────────────────────────

def moon_at(lat, lon, t: dt.datetime) -> Tuple[np.ndarray, float]:
    """(elevation in degrees, lit share 0-1) of the moon: the main terms of its motion, good to about
    a degree, which is plenty for how much it brightens the sky."""
    d = (t - dt.datetime(2000, 1, 1, 12, tzinfo=dt.timezone.utc)).total_seconds() / 86400.0
    sin, cos, rad = np.sin, np.cos, np.radians
    mean, anomaly, node = 218.316 + 13.176396 * d, rad(134.963 + 13.064993 * d), rad(93.272 + 13.229350 * d)
    sun_anomaly, elong = rad(357.529 + 0.98560028 * d), rad(297.850 + 12.190749 * d)
    lam = rad(mean + 6.289 * sin(anomaly) + 1.274 * sin(2 * elong - anomaly) + 0.658 * sin(2 * elong)
              - 0.186 * sin(sun_anomaly))
    beta = rad(5.128 * sin(node))
    sun_lam = rad(280.459 + 0.98564736 * d + 1.915 * sin(sun_anomaly))
    lit = float((1 - cos(beta) * cos(lam - sun_lam)) / 2)
    eps = rad(23.439)
    ra = np.arctan2(sin(lam) * cos(eps) - np.tan(beta) * sin(eps), cos(lam))
    dec = np.arcsin(sin(beta) * cos(eps) + cos(beta) * sin(eps) * sin(lam))
    hour_angle = rad((280.46062 + 360.98564737 * d + np.asarray(lon, float)) % 360) - ra
    la = rad(np.asarray(lat, float))
    return np.degrees(np.arcsin(np.clip(sin(la) * sin(dec) + cos(la) * cos(dec) * cos(hour_angle), -1, 1))), lit


def star_scores(f: Dict[str, np.ndarray], levels_m, fog: np.ndarray, g: Grid, elev: np.ndarray, t: dt.datetime) -> np.ndarray:
    night = elev <= -12
    if not night.any():
        return np.zeros(elev.shape)
    dark = np.interp(-elev, [12, 18], [0.6, 1.0])
    # The whole sky one sees counts, not one column.
    cover = _window(np.nan_to_num(f["cloud_cover"]), int(min(10, round(10_000 / g.dx))), np.mean)
    open_sky = np.interp(cover, [0.05, 0.6], [1, 0])
    moon, lit = moon_at(g.lat, g.lon, t)
    moonlight = np.where(moon > 0, lit * np.interp(moon, [0, 30], [0.3, 1]), 0)
    # Moist air scatters light and hides faint stars.
    agl = np.asarray(levels_m, float)[:, None, None] - f["terrain"][None]
    low = (agl > 0) & (agl < 3000)
    rh = np.where(low, np.nan_to_num(f["rh"]), 0).sum(axis=0) / np.maximum(low.sum(axis=0), 1)
    clear_air = np.interp(rh, [50, 95], [1, 0.6])
    return np.where(night, 100 * dark * open_sky * (1 - 0.8 * moonlight) * clear_air * (1 - np.clip(fog / 60, 0, 1)), 0)


# ── A whole run ────────────────────────────────────────────────────────────────────────────

def sun_at(lat, lon, t: dt.datetime) -> Tuple[np.ndarray, np.ndarray]:
    """(elevation, azimuth) of the sun, degrees."""
    elev, anti = solar_position_grid(lat, lon, t)
    return elev, (anti + 180.0) % 360.0


def _domains(volume_dir: str) -> Dict[str, Dict[dt.datetime, str]]:
    """{domain: {valid time: volume file}}, outermost first."""
    out = {}
    for dom in ("d01", "d02", "d03"):
        d = volume_dir if dom == "d01" else os.path.join(volume_dir, dom)
        files = {dt.datetime.strptime(m.group(1), "%Y%m%dT%H%M").replace(tzinfo=dt.timezone.utc): p
                 for p in glob.glob(os.path.join(d, "*.nvol.gz")) if (m := _VOL.match(os.path.basename(p)))}
        if files:
            out[dom] = dict(sorted(files.items()))
    return out


def scores_path(volume_dir: str, domain: str) -> str:
    return os.path.join(volume_dir, "" if domain == "d01" else domain, FILE_NAME)


def build_run(volume_dir: str) -> List[str]:
    """Score every domain and time of a run; returns the files written."""
    doms = _domains(volume_dir)
    scores: Dict[str, List[np.ndarray]] = {d: [] for d in doms}
    tones: Dict[str, List[np.ndarray]] = {d: [] for d in doms}
    kept: Dict[str, List[dt.datetime]] = {d: [] for d in doms}
    grids: Dict[str, Grid] = {}
    for t in sorted({t for files in doms.values() for t in files}):
        outer_layers = None
        for dom, files in doms.items():
            if t not in files:
                continue
            header, f = vf.read(files[t])
            g = grids.setdefault(dom, Grid(f["lat"], f["lon"]))
            layers = cloud_layers(f, header["levels_m"])
            if outer_layers is None:
                outer_layers, outer = layers, g
            elev, az = sun_at(g.lat, g.lon, t)
            glow = glow_scores(layers, g, outer_layers, outer, elev, az)
            storm = _window(lightning_columns(f, header["levels_m"]), int(10_000 // g.dx), np.max)
            east = az < 180
            fog = fog_columns(f, header["levels_m"])
            s = np.stack([rainbow_scores(f, g, elev, az), storm, np.where(east, glow, 0), np.where(east, 0, glow),
                          valley_fog_scores(fog, f["terrain"], g, elev),
                          cloud_sea_scores(fog, f, header["levels_m"], g, elev),
                          star_scores(f, header["levels_m"], fog, g, elev, t)])
            scores[dom].append(np.clip(np.rint(s), 0, 100).astype(np.uint8))
            tones[dom].append(np.where(glow > 0, np.rint(tone(layers, f, header["levels_m"], g)), 0).astype(np.uint8))
            kept[dom].append(t)
    written = []
    for dom, s in scores.items():
        path = scores_path(volume_dir, dom)
        with open(path + ".part", "wb") as fh:
            np.savez_compressed(fh, version=VERSION, scores=np.stack(s), tone=np.stack(tones[dom]),
                                lat=grids[dom].lat.astype(np.float32),
                                lon=grids[dom].lon.astype(np.float32),
                                times=np.array([int(t.timestamp()) for t in kept[dom]], np.int64))
        os.replace(path + ".part", path)
        written.append(path)
    return written


class RunScores:
    """One domain's stored scores."""

    def __init__(self, path: str):
        with np.load(path) as z:
            if int(z["version"]) != VERSION:
                raise ValueError(f"{path} has scores of an older version")
            self.scores = z["scores"]  # (time, type, y, x)
            self.tone = z["tone"]  # (time, y, x), 0 golden to 100 pink, where the sun is low
            self.grid = Grid(z["lat"], z["lon"])
            self.times = [dt.datetime.fromtimestamp(int(t), dt.timezone.utc) for t in z["times"]]


_cache: Dict[Tuple[str, float], RunScores] = {}


def load(volume_dir: str) -> Optional[Dict[str, RunScores]]:
    """Every domain's scores, or None while any of them is missing or outdated."""
    out = {}
    for dom in _domains(volume_dir):
        path = scores_path(volume_dir, dom)
        try:
            key = (path, os.path.getmtime(path))
            if key not in _cache:
                fresh = RunScores(path)
                for old in [k for k in list(_cache) if k[0] == path or not os.path.exists(k[0])]:
                    _cache.pop(old, None)
                _cache[key] = fresh
            out[dom] = _cache[key]
        except (OSError, ValueError, KeyError):
            return None
    return out or None


def ensure_run(job_id: str) -> bool:
    """Score a run if that has not been done; True if it was done now."""
    d = cfg.volume_dir(job_id)
    with _build_lock:
        if load(d) is not None or not _domains(d):
            return False
        t0 = dt.datetime.now()
        build_run(d)
    logger.info("Sky event scores for run %s took %.0f s", job_id, (dt.datetime.now() - t0).total_seconds())
    return True


def ensure_all() -> int:
    """Score every completed run that lacks scores (made before this existed, or interrupted)."""
    from database.database import SessionLocal
    from database.models import WrfRuns

    with SessionLocal() as db:
        ids = [r.id for r in db.query(WrfRuns).filter(WrfRuns.status == "COMPLETED").all()]
    done = 0
    for job_id in ids:
        try:
            done += ensure_run(job_id)
        except Exception:  # noqa: BLE001 - one bad run must not stop the others
            logger.exception("Sky event scores failed for run %s", job_id)
    return done
