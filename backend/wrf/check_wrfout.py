"""Physical sanity checks on a directory of wrfout files.

    env/bin/python -m wrf.check_wrfout data/wrf_runs/<run>/output

Exits non-zero if any field is missing, non-finite, or outside a physical range. This does not
prove the forecast is good; it catches broken runs (bad level counts, unit mix-ups, blow-ups).
"""
import glob
import os
import sys

import numpy as np
import xarray as xr

# variable -> (min, max) allowed anywhere in the domain
RANGES = {
    'T2': (200.0, 335.0),      # K
    'PSFC': (40000.0, 110000.0),  # Pa (high Himalayan terrain goes well below 600 hPa)
    'Q2': (-1e-3, 0.04),       # kg/kg; the MYJ 2 m diagnostic dips slightly below 0 during spin-up
    'U10': (-60.0, 60.0),      # m/s
    'V10': (-60.0, 60.0),
    'QCLOUD': (-1e-9, 0.01),  # kg/kg; WRF advection leaves tiny negative round-off (seen: -3e-12)
    'QRAIN': (-1e-9, 0.02),
    'RAINNC': (0.0, 500.0),    # mm, accumulated since start
    'REFL_10CM': (-100.0, 80.0),  # dBZ (WRF uses -35 for "no echo")
    'XLAT': (-90.0, 90.0),
    'XLONG': (-180.0, 180.0),
}


def check(run_output: str, domain: str = 'd01') -> list[str]:
    files = sorted(glob.glob(os.path.join(run_output, f'wrfout_{domain}_*')))
    if not files:
        return [f'no wrfout_{domain}_* files in {run_output}']
    problems: list[str] = []
    prev_rain = None
    print(f'{"file":32} {"T2 min/mean/max (C)":>24} {"wind10 max":>10} {"PSFC min hPa":>12} {"rain max mm":>11} {"dBZ max":>8}')
    for path in files:
        name = os.path.basename(path)
        with xr.open_dataset(path) as ds:
            for var, (lo, hi) in RANGES.items():
                if var not in ds:
                    problems.append(f'{name}: {var} missing')
                    continue
                a = ds[var].values
                if not np.all(np.isfinite(a)):
                    problems.append(f'{name}: {var} has non-finite values')
                    continue
                if a.min() < lo or a.max() > hi:
                    problems.append(f'{name}: {var} range {a.min():.4g}..{a.max():.4g} outside {lo}..{hi}')
            rain = ds['RAINNC'].values + (ds['RAINC'].values if 'RAINC' in ds else 0)
            if prev_rain is not None and np.any(rain < prev_rain - 1e-3):
                problems.append(f'{name}: accumulated rain decreased')
            prev_rain = rain
            t2 = ds['T2'].values - 273.15
            wind = np.hypot(ds['U10'].values, ds['V10'].values)
            print(f'{name:32} {t2.min():7.1f} {t2.mean():7.1f} {t2.max():7.1f}   {wind.max():10.1f} '
                  f'{ds["PSFC"].values.min() / 100:12.0f} {rain.max():11.2f} {ds["REFL_10CM"].values.max():8.1f}')
    return problems


if __name__ == '__main__':
    out_dir = sys.argv[1] if len(sys.argv) > 1 else '.'
    found = check(out_dir)
    for dom in ('d02', 'd03'):  # nested domains
        if glob.glob(os.path.join(out_dir, f'wrfout_{dom}_*')):
            found += check(out_dir, dom)
    for p in found:
        print('FAIL', p)
    print('OK' if not found else f'{len(found)} problem(s)')
    sys.exit(1 if found else 0)
