"""Create a WRF run directory: namelist.wps, namelist.input and a copy of run_wrf.sh.

The orchestrator (S7) calls ``prepare_run_dir``; for a manual run use the CLI:

    python -m wrf.prepare_run --input data/wrf_input/20261115_00z --hours 6 --out data/wrf_runs/test

Then run the container as shown in wrf/README.md.
"""
import argparse
import datetime as dt
import os
import re
import shutil
from typing import Any, Dict

from wrf.namelist_generator import (DEFAULT_LAT, DEFAULT_LON, DEFAULT_OUTPUT_MINUTES, OUTPUT_MINUTES_CHOICES,
                                    geog_data_res_for, generate_namelist_input, generate_namelist_wps)

HERE = os.path.dirname(os.path.abspath(__file__))
_GFS_NAME = re.compile(r'gfs\.t(\d\d)z\.pgrb2\.0p25\.f(\d{3})$')


DEFAULT_GEOG_DIR = os.path.join(HERE, '..', 'data', 'geog', 'WPS_GEOG_LOW_RES')


def prepare_run_dir(run_dir: str, config: Dict[str, Any], geog_dir: str = DEFAULT_GEOG_DIR) -> str:
    """Write the namelists and run script. Every run gets the ~2 km nest over its centre unless
    config['nest'] is explicitly False; the geog resolution follows what is installed in geog_dir
    (a host path) unless config['geog_data_res'] is given."""
    config = {'nest': True, **config}
    config.setdefault('geog_data_res', geog_data_res_for(geog_dir))
    os.makedirs(run_dir, exist_ok=True)
    with open(os.path.join(run_dir, 'namelist.wps'), 'w') as f:
        f.write(generate_namelist_wps(config))
    with open(os.path.join(run_dir, 'namelist.input'), 'w') as f:
        f.write(generate_namelist_input(config))
    shutil.copy(os.path.join(HERE, 'run_wrf.sh'), os.path.join(run_dir, 'run_wrf.sh'))
    # Vtables the WRF image does not ship (IFS open data); run_wrf.sh prefers a local copy.
    vt_dir = os.path.join(HERE, 'vtables')
    if os.path.isdir(vt_dir):
        for name in os.listdir(vt_dir):
            shutil.copy(os.path.join(vt_dir, name), os.path.join(run_dir, name))
    # The container user (wrfuser, uid 5000) must be able to write here when we do not
    # run it as the host uid.
    os.chmod(run_dir, 0o777)
    return run_dir


def cycle_from_input_dir(input_dir: str) -> dt.datetime:
    """Init time from a data/wrf_input/<YYYYMMDD>_<HH>z directory name."""
    name = os.path.basename(os.path.normpath(input_dir))
    return dt.datetime.strptime(name, '%Y%m%d_%Hz')


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--input', required=True, help='directory of staged GFS files (data/wrf_input/<cycle>)')
    p.add_argument('--out', required=True, help='run directory to create')
    p.add_argument('--hours', type=int, default=6)
    p.add_argument('--interval', type=int, default=3)
    p.add_argument('--lat', type=float, default=DEFAULT_LAT)
    p.add_argument('--lon', type=float, default=DEFAULT_LON)
    p.add_argument('--dx', type=int, default=6000, help='parent grid spacing in metres (nest: dx / 3)')
    p.add_argument('--size', type=int, default=100, help='grid points per side')
    p.add_argument('--physics', default='CONUS')
    p.add_argument('--output-minutes', type=int, default=DEFAULT_OUTPUT_MINUTES, choices=OUTPUT_MINUTES_CHOICES,
                   help='minutes between output times')
    p.add_argument('--no-nest', action='store_true', help='single domain, no 2 km nest')
    a = p.parse_args()

    start = cycle_from_input_dir(a.input)
    have = sorted(int(m.group(2)) for f in os.listdir(a.input) if (m := _GFS_NAME.match(f)))
    need = list(range(0, a.hours + 1, a.interval))
    missing = [h for h in need if h not in have]
    if missing:
        p.error(f'missing forecast hours in {a.input}: {missing}')

    cfg = dict(start_time=start, end_time=start + dt.timedelta(hours=a.hours), interval_h=a.interval,
               center_lat=a.lat, center_lon=a.lon, grid_dx_m=a.dx, e_we=a.size, e_sn=a.size,
               physics_suite=a.physics, nest=not a.no_nest, output_minutes=a.output_minutes)
    print(prepare_run_dir(a.out, cfg))


if __name__ == '__main__':
    main()
