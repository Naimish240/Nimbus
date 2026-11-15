"""GFS pressure-level GRIB2 -> Nimbus volume.

Input is a regional volume file from scripts/download_gfs.py (``data/GFS/gfsvol_*.grib2``), or
any GFS 0.25° file that has the same fields (the WRF seed files from download_gfs_wrf.py do).

    env/bin/python -m volume.gfs data/GFS/gfsvol_20261115_t00z_f003.grib2 --bbox 73.2 24.6 81.2 32.6 --out vol.nvol.gz
"""
from __future__ import annotations

import argparse
import datetime as dt
from typing import Optional, Sequence

import numpy as np
import pandas as pd
import xarray as xr

from volume import format as vf
from volume.vertical import interp_to_heights

# GFS shortName -> (volume field, multiplier to volume units)
_LEVEL_VARS = {
    't': ('temp', None), 'r': ('rh', None), 'u': ('u', None), 'v': ('v', None), 'wz': ('w', None),
    'clwmr': ('cloud_water', 1000.0), 'icmr': ('cloud_ice', 1000.0), 'rwmr': ('rain', 1000.0),
    'snmr': ('snow', 1000.0), 'grle': ('snow', 1000.0), 'tcc': ('cloud_fraction', 0.01),
}
_HYDRO = ('cloud_water', 'cloud_ice', 'rain', 'snow', 'cloud_fraction')


def _open(path: str, **keys) -> xr.Dataset:
    return xr.open_dataset(path, engine='cfgrib',
                           backend_kwargs={'indexpath': '', 'filter_by_keys': keys, 'errors': 'ignore'},
                           decode_timedelta=True)


def _crop(da: xr.DataArray, bbox: Optional[Sequence[float]]) -> xr.DataArray:
    """Select points inside bbox (W, S, E, N; -180..180) and order latitude south -> north."""
    lon360 = da['longitude'] % 360
    da = da.assign_coords(longitude=xr.where(lon360 > 180, lon360 - 360, lon360)).sortby('longitude').sortby('latitude')
    if bbox is None:
        return da
    w, s, e, n = bbox
    eps = 1e-6
    return da.sel(latitude=slice(s - eps, n + eps), longitude=slice(w - eps, e + eps))


def process_grib(path: str, bbox: Optional[Sequence[float]] = None,
                 levels_m: Sequence[float] = vf.DEFAULT_LEVELS_M) -> vf.Volume:
    iso = _open(path, typeOfLevel='isobaricInhPa')
    sfc = _open(path, typeOfLevel='surface', stepType='instant')
    h2 = _open(path, typeOfLevel='heightAboveGround', level=2)
    h10 = _open(path, typeOfLevel='heightAboveGround', level=10)
    atm = _open(path, typeOfLevel='atmosphere', stepType='instant')
    try:
        for need, ds in (('gh', iso), ('t', iso), ('sp', sfc), ('orog', sfc), ('t2m', h2), ('u10', h10)):
            if need not in ds:
                raise ValueError(f'{path}: GRIB lacks {need!r}; is this a GFS volume file?')
        # Hydrometeors exist on 50-1000 hPa only; use those levels for every field.
        hydro_levels = iso['clwmr'].dropna('isobaricInhPa', how='all')['isobaricInhPa'] if 'clwmr' in iso else iso['isobaricInhPa']
        iso = iso.sel(isobaricInhPa=hydro_levels).sortby('isobaricInhPa', ascending=False)  # surface first
        crop = lambda da: _crop(da, bbox).values.astype(np.float64)  # noqa: E731

        p_hpa = iso['isobaricInhPa'].values.astype(np.float64)
        gh = crop(iso['gh'])
        sp_hpa = crop(sfc['sp']) / 100.0
        orog = crop(sfc['orog'])
        ref = _crop(sfc['sp'], bbox)
        lat2d, lon2d = np.meshgrid(ref['latitude'].values, ref['longitude'].values, indexing='ij')
        if lat2d.size == 0:
            raise ValueError(f'bbox {bbox} holds no GFS points in {path}')

        # Pressure levels below the ground are extrapolated by GFS: drop them.
        above = p_hpa[:, None, None] < sp_hpa[None]
        first_above = np.argmax(above, axis=0)  # lowest level above ground (levels are surface-first)

        src = {}
        for short, (name, mult) in _LEVEL_VARS.items():
            if short not in iso:
                continue
            a = crop(iso[short])
            if mult is not None:
                a = np.clip(a, 0.0, None) * mult
            src[name] = src.get(name, 0.0) + a  # snow = snow + graupel
        src['temp'] = src['temp'] - 273.15
        src['cloud_fraction'] = np.clip(src['cloud_fraction'], 0.0, 1.0)
        for name in _HYDRO + ('w',):
            src.setdefault(name, np.zeros_like(gh))

        # A surface level at the model terrain from the 2 m / 10 m fields.
        t2 = crop(h2['t2m']) - 273.15
        rh2 = crop(h2['r2']) if 'r2' in h2 else np.full_like(t2, np.nan)
        u10, v10 = crop(h10['u10']), crop(h10['v10'])
        surface = dict(temp=t2, rh=rh2, u=u10, v=v10, w=np.zeros_like(t2))
        for name in _HYDRO:
            surface[name] = np.take_along_axis(src[name], first_above[None], axis=0)[0]
        fields_src = {k: np.concatenate([surface[k][None], np.where(above, v, np.nan)], axis=0)
                      for k, v in src.items()}
        z_src = np.concatenate([orog[None], np.where(above, gh, np.nan)], axis=0)

        fields = interp_to_heights(fields_src, z_src, levels_m, ground=orog, fill_below_lowest=False)

        prate = crop(sfc['prate']) * 3600.0 if 'prate' in sfc else np.zeros_like(t2)  # kg m-2 s-1 -> mm/h
        tcc = crop(atm['tcc']) / 100.0 if 'tcc' in atm else np.nanmax(src['cloud_fraction'], axis=0)
        fields.update(lat=lat2d, lon=lon2d, terrain=orog, t2=t2, rh2=rh2, u10=u10, v10=v10,
                      psfc=sp_hpa, precip_rate=np.clip(prate, 0.0, None), cloud_cover=np.clip(tcc, 0.0, 1.0))

        init = pd.Timestamp(iso['time'].values).to_pydatetime().replace(tzinfo=dt.timezone.utc)
        valid = pd.Timestamp(iso['valid_time'].values).to_pydatetime().replace(tzinfo=dt.timezone.utc)
        dlat = float(abs(np.diff(ref['latitude'].values[:2])[0])) if ref.sizes['latitude'] > 1 else 0.25
        dlon = float(abs(np.diff(ref['longitude'].values[:2])[0])) if ref.sizes['longitude'] > 1 else 0.25
    finally:
        for ds in (iso, sfc, h2, h10, atm):
            ds.close()

    return vf.Volume(source='gfs', init_time=init, valid_time=valid, levels_m=list(levels_m),
                     projection=dict(type='latlon', dlat=dlat, dlon=dlon), fields=fields)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('grib')
    p.add_argument('--out', required=True)
    p.add_argument('--bbox', type=float, nargs=4, metavar=('W', 'S', 'E', 'N'))
    a = p.parse_args()
    vf.write(process_grib(a.grib, a.bbox), a.out)
    print(a.out)


if __name__ == '__main__':
    main()
