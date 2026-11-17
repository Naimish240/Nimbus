"""ECMWF IFS open data (0.25 deg, global GRIB2) -> Nimbus volume.

IFS open data has temperature, humidity, wind and geopotential on 13 pressure levels (1000-50 hPa,
plus 10 hPa) but, unlike GFS, no cloud water, cloud ice or per-level cloud fraction. Clouds are
therefore ESTIMATED, in two steps:

1. A relative-humidity profile of cloud likelihood (Sundqvist: f = 1 - sqrt((1 - RH) / (1 - RHc)),
   RHc 80 % over water, against ice below -20 C, mixed in between).
2. Scaled so each layer holds the cloud IFS itself forecasts: low (surface-800 hPa), medium
   (800-450 hPa) and high (above 450 hPa) cloud cover (lcc, mcc, hcc). The AMOUNT of cloud is
   ECMWF's; only where it sits inside each layer comes from humidity.

Condensate for the renderer: cloud fraction x a typical in-cloud water content (0.25 g/kg liquid
above 0 C, 0.05 g/kg ice below -20 C, mixed between). Rain/snow below cloud from the precipitation
rate (Marshall-Palmer: M = 0.072 R^0.88 g/m3). The volume header says "clouds": "estimated".
"""
from __future__ import annotations

import datetime as dt
from typing import Dict, Optional, Sequence, Tuple

import numpy as np

from volume import format as vf
from volume.vertical import G, interp_to_heights, saturation_vapour_pressure_hpa

RD = 287.04
PL_FIELDS = ("gh", "t", "r", "u", "v", "w")
SFC_FIELDS = ("sp", "z", "2t", "2d", "10u", "10v", "tprate", "tp", "tcc", "lcc", "mcc", "hcc")
LOW_TOP_HPA, MID_TOP_HPA = 800.0, 450.0


def _grid(nj: int, ni: int, lat0: float, lon0: float, d: float) -> Tuple[np.ndarray, np.ndarray]:
    lat = lat0 - d * np.arange(nj)
    lon = ((lon0 + d * np.arange(ni) + 180.0) % 360.0) - 180.0
    return lat, lon


def read_fields(path: str, bbox: Sequence[float], extra_paths: Sequence[str] = ()) -> dict:
    """{'pl': {name: {hPa: 2d}}, 'sfc': {name: 2d}, 'lat': 1d (S->N), 'lon': 1d (W->E), 'init',
    'valid'} cropped to bbox (W, S, E, N; -180..180). Surface fields missing from `path` (the
    terrain geopotential is only in step 0) are taken from extra_paths."""
    import eccodes

    w, s, e, n = bbox
    out: dict = {"pl": {}, "sfc": {}}
    sel = None

    def take(g):
        nonlocal sel
        nj, ni = eccodes.codes_get(g, "Nj"), eccodes.codes_get(g, "Ni")
        d = eccodes.codes_get(g, "iDirectionIncrementInDegrees")
        lat, lon = _grid(nj, ni, eccodes.codes_get(g, "latitudeOfFirstGridPointInDegrees"),
                         eccodes.codes_get(g, "longitudeOfFirstGridPointInDegrees"), d)
        if sel is None:
            jj = np.where((lat >= s - 1e-6) & (lat <= n + 1e-6))[0]
            ii = np.where((lon >= w - 1e-6) & (lon <= e + 1e-6))[0]
            if not len(jj) or not len(ii):
                raise ValueError(f"bbox {bbox} holds no IFS points")
            jj = jj[np.argsort(lat[jj])]   # south -> north
            ii = ii[np.argsort(lon[ii])]   # west -> east
            sel = (jj, ii)
            out["lat"], out["lon"] = lat[jj], lon[ii]
        v = eccodes.codes_get_values(g).reshape(nj, ni)
        return v[np.ix_(sel[0], sel[1])].astype(np.float64)

    for i, p in enumerate((path, *extra_paths)):
        with open(p, "rb") as f:
            while (g := eccodes.codes_grib_new_from_file(f)) is not None:
                try:
                    name, lt = eccodes.codes_get(g, "shortName"), eccodes.codes_get(g, "typeOfLevel")
                    if i == 0 and "init" not in out:
                        out["init"] = dt.datetime.strptime(
                            f"{eccodes.codes_get(g, 'dataDate')}{eccodes.codes_get(g, 'dataTime'):04d}",
                            "%Y%m%d%H%M").replace(tzinfo=dt.timezone.utc)
                        out["valid"] = out["init"] + dt.timedelta(hours=int(eccodes.codes_get(g, "step")))
                    if lt == "isobaricInhPa" and name in PL_FIELDS and i == 0:
                        out["pl"].setdefault(name, {})[float(eccodes.codes_get(g, "level"))] = take(g)
                    elif name in SFC_FIELDS and lt in ("surface", "heightAboveGround", "meanSea") \
                            and name not in out["sfc"]:
                        if i == 0 or name == "z":
                            out["sfc"][name] = take(g)
                finally:
                    eccodes.codes_release(g)
    for need in ("gh", "t", "r", "u", "v"):
        if need not in out["pl"]:
            raise ValueError(f"{path}: IFS file lacks {need!r} on pressure levels")
    for need in ("sp", "z", "2t"):
        if need not in out["sfc"]:
            raise ValueError(f"{path}: IFS file lacks {need!r}")
    return out


def cloud_likelihood(rh_pct: np.ndarray, t_c: np.ndarray) -> np.ndarray:
    """Sundqvist cloud fraction from relative humidity (w.r.t. water, as IFS reports it),
    using RH over ice below -20 C."""
    rh = np.clip(rh_pct / 100.0, 0.0, 1.2)
    es_w = saturation_vapour_pressure_hpa(t_c)
    es_i = 6.112 * np.exp(22.46 * t_c / (272.62 + t_c))
    ice = np.clip((-t_c) / 20.0, 0.0, 1.0)            # 0 at 0 C, 1 at -20 C and colder
    rh_eff = rh * (1 - ice) + rh * (es_w / es_i) * ice
    rhc = 0.80
    f = 1.0 - np.sqrt(np.clip((1.0 - rh_eff) / (1.0 - rhc), 0.0, 1.0))
    return np.clip(f, 0.0, 1.0)


def layer_scaled(cf_rh: np.ndarray, p_hpa: np.ndarray, cover: Dict[str, Optional[np.ndarray]]) -> np.ndarray:
    """Scale the RH-based profile so each layer's peak equals IFS's cover for that layer. Where
    IFS has cloud but humidity shows none in the layer, put it at the layer's most humid level."""
    out = np.zeros_like(cf_rh)
    layers = {"lcc": p_hpa >= LOW_TOP_HPA, "mcc": (p_hpa < LOW_TOP_HPA) & (p_hpa >= MID_TOP_HPA),
              "hcc": p_hpa < MID_TOP_HPA}
    for key, mask in layers.items():
        if not mask.any():
            continue
        sub = cf_rh[mask]
        target = cover.get(key)
        if target is None:          # no layer cover in the file: keep the humidity estimate
            out[mask] = sub
            continue
        target = np.clip(target, 0.0, 1.0)
        peak = sub.max(axis=0)
        with np.errstate(invalid="ignore", divide="ignore"):
            shaped = np.where(peak > 0.02, sub / peak, 0.0)
        empty = (peak <= 0.02) & (target > 0.05)
        if empty.any():
            k = np.argmax(sub, axis=0)                   # most humid level of the layer
            onehot = (np.arange(sub.shape[0])[:, None, None] == k[None]).astype(float)
            shaped = np.where(empty[None], onehot, shaped)
        out[mask] = shaped * target[None]
    return out


def process_grib(path: str, bbox: Sequence[float], step0_path: Optional[str] = None,
                 levels_m: Sequence[float] = vf.DEFAULT_LEVELS_M) -> vf.Volume:
    f = read_fields(path, bbox, [step0_path] if step0_path else [])
    pl, sfc = f["pl"], f["sfc"]
    levels = sorted(pl["gh"], reverse=True)              # surface first (1000 hPa ...)
    p_hpa = np.array(levels)
    stack = lambda name: np.stack([pl[name][lv] for lv in levels])  # noqa: E731
    gh, t_c, rh = stack("gh"), stack("t") - 273.15, stack("r")
    u, v = stack("u"), stack("v")
    if "w" in pl:   # omega (Pa/s) -> w (m/s) = -omega / (rho g)
        rho = (p_hpa[:, None, None] * 100.0) / (RD * (t_c + 273.15))
        w = -stack("w") / (rho * G)
    else:
        w = np.zeros_like(t_c)
    sp_hpa = sfc["sp"] / 100.0
    terrain = sfc["z"] / G
    above = p_hpa[:, None, None] < sp_hpa[None]

    cover = {k: sfc.get(k) for k in ("lcc", "mcc", "hcc")}
    cf = layer_scaled(cloud_likelihood(rh, t_c), p_hpa, cover)
    liquid = np.clip((t_c + 20.0) / 20.0, 0.0, 1.0)      # 1 above 0 C, 0 below -20 C
    cloud_water = cf * 0.25 * liquid
    cloud_ice = cf * 0.05 * (1.0 - liquid)

    # Precipitation (mm/h) as rain/snow from the ground to the lowest cloud (or 3 km).
    if "tprate" in sfc:
        prate = np.clip(sfc["tprate"] * 3600.0, 0.0, None)
    else:
        prate = np.zeros_like(sp_hpa)
    rho = (p_hpa[:, None, None] * 100.0) / (RD * (t_c + 273.15))
    m_gm3 = 0.072 * np.power(prate, 0.88)[None]           # g/m3
    q_precip = np.where(prate[None] > 0.05, m_gm3 / rho, 0.0)  # g/kg
    has_cloud = cf > 0.05
    base_idx = np.where(has_cloud.any(axis=0), np.argmax(has_cloud, axis=0), 0)
    below_base = (np.arange(len(levels))[:, None, None] <= np.maximum(base_idx, 1)[None]) | (gh < terrain[None] + 3000.0)
    q_precip = np.where(below_base | has_cloud, q_precip, 0.0)
    rain = np.where(t_c > 0.5, q_precip, 0.0)
    snow = np.where(t_c <= 0.5, q_precip, 0.0)

    t2 = sfc["2t"] - 273.15
    if "2d" in sfc:
        td = sfc["2d"] - 273.15
        rh2 = np.clip(100.0 * saturation_vapour_pressure_hpa(td) / saturation_vapour_pressure_hpa(t2), 0.0, 100.0)
    else:
        rh2 = np.full_like(t2, np.nan)
    u10, v10 = sfc.get("10u", np.zeros_like(t2)), sfc.get("10v", np.zeros_like(t2))

    src = dict(temp=t_c, rh=rh, u=u, v=v, w=w, cloud_water=cloud_water, cloud_ice=cloud_ice,
               rain=rain, snow=snow, cloud_fraction=cf)
    lowest = np.argmax(above, axis=0)
    surface = dict(temp=t2, rh=rh2, u=u10, v=v10, w=np.zeros_like(t2))
    for k in ("cloud_water", "cloud_ice", "rain", "snow", "cloud_fraction"):
        surface[k] = np.take_along_axis(src[k], lowest[None], axis=0)[0]
    fields_src = {k: np.concatenate([surface[k][None], np.where(above, val, np.nan)], axis=0)
                  for k, val in src.items()}
    z_src = np.concatenate([terrain[None], np.where(above, gh, np.nan)], axis=0)
    fields = interp_to_heights(fields_src, z_src, levels_m, ground=terrain, fill_below_lowest=False)

    tcc = sfc.get("tcc")
    tcc = np.clip(tcc, 0.0, 1.0) if tcc is not None else np.nanmax(cf, axis=0)
    lat2d, lon2d = np.meshgrid(f["lat"], f["lon"], indexing="ij")
    fields.update(lat=lat2d, lon=lon2d, terrain=terrain, t2=t2, rh2=rh2, u10=u10, v10=v10,
                  psfc=sp_hpa, precip_rate=prate, cloud_cover=tcc)
    d = float(abs(f["lat"][1] - f["lat"][0])) if len(f["lat"]) > 1 else 0.25
    vol = vf.Volume(source="ifs", init_time=f["init"], valid_time=f["valid"], levels_m=list(levels_m),
                    projection=dict(type="latlon", dlat=d, dlon=d), fields=fields)
    vol.extra["clouds"] = "estimated"  # from humidity, scaled to IFS low/medium/high cloud cover
    return vol
