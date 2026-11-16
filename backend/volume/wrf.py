"""WRF wrfout -> Nimbus volume.

    env/bin/python -m volume.wrf data/wrf_runs/<run>/output --out data/volumes/wrf/<run> [--bbox W S E N]

Only numpy/xarray are used. wrf-python and xwrf were left out on purpose: the steps needed here
(destaggering, rotating winds, heights from geopotential) are a few lines each and are tested
directly in tests/test_volume_wrf.py.
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import os
import re
from typing import Optional, Sequence

import numpy as np
import xarray as xr

from volume import format as vf
from volume.vertical import G, RD_CP, interp_to_heights, rh_from_mixing_ratio

_PROJ = {1: 'lambert', 2: 'polar', 3: 'mercator'}
_TIME_RE = re.compile(r'wrfout_(d0\d)_(\d{4}-\d\d-\d\d_\d\d:\d\d:\d\d)$')


def destagger(a: np.ndarray, axis: int) -> np.ndarray:
    """Average neighbouring staggered points onto mass points."""
    a = np.asarray(a)
    lo = [slice(None)] * a.ndim
    hi = [slice(None)] * a.ndim
    lo[axis], hi[axis] = slice(0, -1), slice(1, None)
    return 0.5 * (a[tuple(lo)] + a[tuple(hi)])


def earth_relative(u_grid: np.ndarray, v_grid: np.ndarray, cosalpha: np.ndarray, sinalpha: np.ndarray):
    """Rotate grid-relative winds to earth-relative (same formula as wrf-python's uvmet)."""
    return u_grid * cosalpha - v_grid * sinalpha, v_grid * cosalpha + u_grid * sinalpha


def crop_indices(lat: np.ndarray, lon: np.ndarray, bbox: Optional[Sequence[float]]):
    """Smallest (j0, j1, i0, i1) index window holding every point inside bbox = (W, S, E, N)."""
    ny, nx = lat.shape
    if bbox is None:
        return 0, ny, 0, nx
    w, s, e, n = bbox
    inside = (lat >= s) & (lat <= n) & (lon >= w) & (lon <= e)
    if not inside.any():
        raise ValueError(f'bbox {bbox} does not overlap the WRF domain')
    rows, cols = np.where(inside.any(axis=1))[0], np.where(inside.any(axis=0))[0]
    return int(rows[0]), int(rows[-1]) + 1, int(cols[0]), int(cols[-1]) + 1


def _time(ds: xr.Dataset) -> dt.datetime:
    t = ds['Times'].values[0]
    t = t.decode() if isinstance(t, bytes) else str(t)
    return dt.datetime.strptime(t, '%Y-%m-%d_%H:%M:%S').replace(tzinfo=dt.timezone.utc)


def _total_rain(ds: xr.Dataset) -> np.ndarray:
    r = ds['RAINNC'].values[0].astype(np.float64)
    if 'RAINC' in ds:
        r = r + ds['RAINC'].values[0]
    return r


def process_wrfout(path: str, prev_path: Optional[str] = None, bbox: Optional[Sequence[float]] = None,
                   levels_m: Sequence[float] = vf.DEFAULT_LEVELS_M, run_id: Optional[str] = None) -> vf.Volume:
    """One wrfout file (one time) -> Volume. ``prev_path`` is the previous output time, used to
    turn accumulated rain into a rate; without it the rate is 0 (first output time)."""
    with xr.open_dataset(path, decode_times=False) as ds:
        valid = _time(ds)
        init = dt.datetime.strptime(ds.attrs['SIMULATION_START_DATE'], '%Y-%m-%d_%H:%M:%S').replace(tzinfo=dt.timezone.utc)
        x = lambda name: ds[name].values[0].astype(np.float64)  # noqa: E731 - drop the Time axis

        lat, lon = x('XLAT'), x('XLONG')
        j0, j1, i0, i1 = crop_indices(lat, lon, bbox)
        c2 = (slice(j0, j1), slice(i0, i1))
        c3 = (slice(None), slice(j0, j1), slice(i0, i1))

        cosa, sina = x('COSALPHA')[c2], x('SINALPHA')[c2]
        hgt = x('HGT')[c2]

        # Heights of mass levels from geopotential on w levels.
        z_w = (x('PH') + x('PHB')) / G
        z = destagger(z_w, 0)[c3]

        # Winds: destagger, then rotate to earth-relative.
        u_g = destagger(x('U'), 2)[c3]
        v_g = destagger(x('V'), 1)[c3]
        u, v = earth_relative(u_g, v_g, cosa, sina)
        w = destagger(x('W'), 0)[c3]

        p_pa = (x('P') + x('PB'))[c3]
        theta = x('T')[c3] + 300.0
        t_c = theta * (p_pa / 1e5) ** RD_CP - 273.15
        rh = rh_from_mixing_ratio(np.clip(x('QVAPOR')[c3], 0, None), p_pa / 100.0, t_c)

        g_per_kg = lambda name: np.clip(x(name)[c3], 0.0, None) * 1000.0 if name in ds else np.zeros_like(t_c)  # noqa: E731
        cloudfrac = np.clip(x('CLDFRA')[c3], 0.0, 1.0)
        src = dict(temp=t_c, rh=rh, u=u, v=v, w=w,
                   cloud_water=g_per_kg('QCLOUD'), cloud_ice=g_per_kg('QICE'), rain=g_per_kg('QRAIN'),
                   snow=g_per_kg('QSNOW') + g_per_kg('QGRAUP'), cloud_fraction=cloudfrac)
        if 'REFL_10CM' in ds:
            src['refl'] = x('REFL_10CM')[c3]

        fields = interp_to_heights(src, z, levels_m, ground=hgt, fill_below_lowest=True)

        # Surface fields.
        u10, v10 = earth_relative(x('U10')[c2], x('V10')[c2], cosa, sina)
        psfc_hpa = x('PSFC')[c2] / 100.0
        t2_c = x('T2')[c2] - 273.15
        q2 = np.clip(x('Q2')[c2], 0.0, None)
        rain_now = _total_rain(ds)[c2]
        proj = dict(type=_PROJ.get(int(ds.attrs['MAP_PROJ']), 'unknown'),
                    dx_m=float(ds.attrs['DX']), dy_m=float(ds.attrs['DY']),
                    truelat1=float(ds.attrs['TRUELAT1']), truelat2=float(ds.attrs['TRUELAT2']),
                    stand_lon=float(ds.attrs['STAND_LON']),
                    ref_lat=float(ds.attrs['CEN_LAT']), ref_lon=float(ds.attrs['CEN_LON']),
                    crop=[j0, j1, i0, i1])

    precip_rate = np.zeros_like(rain_now)
    if prev_path is not None:
        with xr.open_dataset(prev_path, decode_times=False) as prev:
            hours = (valid - _time(prev)).total_seconds() / 3600.0
            if hours <= 0:
                raise ValueError(f'{prev_path} is not earlier than {path}')
            precip_rate = np.clip(rain_now - _total_rain(prev)[c2], 0.0, None) / hours

    fields.update(
        lat=lat[c2], lon=((lon[c2] + 180.0) % 360.0) - 180.0, terrain=hgt,
        t2=t2_c, rh2=rh_from_mixing_ratio(q2, psfc_hpa, t2_c),
        u10=u10, v10=v10, psfc=psfc_hpa, precip_rate=precip_rate,
        # Maximum overlap: the column is as cloudy as its cloudiest layer.
        cloud_cover=cloudfrac.max(axis=0),
    )
    extra = {'run_id': run_id} if run_id else {}
    return vf.Volume(source='wrf', init_time=init, valid_time=valid, levels_m=list(levels_m),
                     projection=proj, fields=fields, extra=extra)


def list_wrfout(output_dir: str, domain: str = 'd01') -> list[str]:
    """A domain's wrfout files, oldest first. d01 is the parent, d02 the ~2 km nest."""
    files = [f for f in glob.glob(os.path.join(output_dir, f'wrfout_{domain}_*'))
             if (m := _TIME_RE.search(f)) and m.group(1) == domain]
    return sorted(files, key=lambda f: _TIME_RE.search(f).group(2))


def process_run(output_dir: str, out_dir: str, bbox: Optional[Sequence[float]] = None,
                run_id: Optional[str] = None, domain: str = 'd01') -> list[str]:
    """Every wrfout of one domain -> <out_dir>/<YYYYMMDDTHHMMZ>.nvol.gz."""
    os.makedirs(out_dir, exist_ok=True)
    files = list_wrfout(output_dir, domain)
    written, prev = [], None
    for f in files:
        vol = process_wrfout(f, prev_path=prev, bbox=bbox, run_id=run_id)
        vol.extra['domain'] = domain
        written.append(vf.write(vol, os.path.join(out_dir, vol.valid_time.strftime('%Y%m%dT%H%MZ') + '.nvol.gz')))
        prev = f
    return written


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('output_dir', help='run output directory with wrfout_d01_* files')
    p.add_argument('--out', required=True)
    p.add_argument('--bbox', type=float, nargs=4, metavar=('W', 'S', 'E', 'N'))
    p.add_argument('--run-id')
    p.add_argument('--domain', default='d01', help='d01 (parent) or d02 (nest)')
    a = p.parse_args()
    run_id = a.run_id or os.path.basename(os.path.dirname(os.path.abspath(a.output_dir)))
    for path in process_run(a.output_dir, a.out, a.bbox, run_id, a.domain):
        print(path, os.path.getsize(path))


if __name__ == '__main__':
    main()
