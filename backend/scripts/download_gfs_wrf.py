"""Download GFS 0.25° GRIB2 files suitable for seeding WRF.

The visualization downloader (download_gfs.py) asks NOMADS for 12 pressure levels and
a handful of variables. WPS/ungrib needs the full set (all pressure levels, surface
pressure, PRMSL, soil fields, sea ice, snow), so this script requests all levels and all
variables, but only over a subregion around the WRF domain to keep files small.

Output: data/wrf_input/<YYYYMMDD>_<HH>z/gfs.t<HH>z.pgrb2.0p25.f<FFF>

Usage:
    python scripts/download_gfs_wrf.py                      # Delhi, 6 h, newest cycle
    python scripts/download_gfs_wrf.py --lat 19.08 --lon 72.88 --hours 24 --cycle 2026111500
"""
import argparse
import datetime as dt
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from utils.http_download import download  # noqa: E402

# Default domain centre: New Delhi.
DEFAULT_LAT, DEFAULT_LON = 28.61, 77.21

DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'data'))
NOMADS_FILTER = "https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl"


def _file_name(cycle_hh: str, fhour: int) -> str:
    return f"gfs.t{cycle_hh}z.pgrb2.0p25.f{fhour:03d}"


def _dir_param(date_str: str, cycle_hh: str) -> str:
    return f"%2Fgfs.{date_str}%2F{cycle_hh}%2Fatmos"


def _exists(date_str: str, cycle_hh: str, fhour: int) -> bool:
    # A tiny request (one variable, one level, one point) tells us whether the file is published.
    url = (f"{NOMADS_FILTER}?file={_file_name(cycle_hh, fhour)}"
           f"&lev_surface=on&var_PRES=on&subregion=&leftlon=0&rightlon=0.25&toplat=0.25&bottomlat=0"
           f"&dir={_dir_param(date_str, cycle_hh)}")
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            return r.status == 200 and len(r.read(4)) == 4
    except urllib.error.URLError:
        return False


def latest_complete_cycle(last_hour: int) -> tuple[str, str]:
    """Newest cycle whose last needed forecast hour is already published."""
    now = dt.datetime.now(dt.timezone.utc)
    t = now.replace(minute=0, second=0, microsecond=0, hour=(now.hour // 6) * 6)
    for _ in range(12):  # look back 3 days
        date_str, hh = t.strftime("%Y%m%d"), t.strftime("%H")
        if _exists(date_str, hh, last_hour):
            return date_str, hh
        t -= dt.timedelta(hours=6)
    raise RuntimeError("No complete GFS cycle found in the last 3 days")


def fetch(date_str: str, cycle_hh: str, fhour: int, bbox: dict, out_dir: str) -> str:
    name = _file_name(cycle_hh, fhour)
    out_path = os.path.join(out_dir, name)
    if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
        print(f"  have {name}")
        return out_path
    url = (f"{NOMADS_FILTER}?file={name}&all_lev=on&all_var=on"
           f"&subregion=&leftlon={bbox['left']}&rightlon={bbox['right']}"
           f"&toplat={bbox['top']}&bottomlat={bbox['bottom']}"
           f"&dir={_dir_param(date_str, cycle_hh)}")
    tmp = out_path + ".part"
    for attempt in range(3):
        try:
            print(f"  get  {name}")
            # Never urlretrieve: it has no timeout, and one stalled NOMADS connection left a run
            # "RUNNING" at 0 % for 12 hours (2026-11-16). This gives up on a 2-minute stall.
            download(url, tmp, timeout=120, attempts=2, backoff_s=10)
            with open(tmp, 'rb') as f:
                if f.read(4) != b'GRIB':
                    raise RuntimeError(f"{name}: response is not GRIB")
            os.replace(tmp, out_path)  # atomic: a half-written file never looks complete
            return out_path
        except Exception as e:  # noqa: BLE001 - retry any network/server error
            print(f"  attempt {attempt + 1} failed: {e}")
            time.sleep(10 * (attempt + 1))
    if os.path.exists(tmp):
        os.remove(tmp)
    raise RuntimeError(f"Failed to download {name}")


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--lat', type=float, default=DEFAULT_LAT, help='domain centre latitude (default: Delhi)')
    p.add_argument('--lon', type=float, default=DEFAULT_LON, help='domain centre longitude, -180..180 (default: Delhi)')
    p.add_argument('--half-width-deg', type=float, default=4.5,
                   help='half the domain width in degrees (100 x 9 km is about 4.1)')
    p.add_argument('--pad-deg', type=float, default=5.0, help='padding around the domain')
    p.add_argument('--hours', type=int, default=6, help='forecast length in hours')
    p.add_argument('--interval', type=int, default=3, help='hours between files (sets interval_seconds)')
    p.add_argument('--cycle', help='YYYYMMDDHH; default is the newest complete cycle')
    p.add_argument('--out', default=os.path.join(DATA_DIR, 'wrf_input'))
    a = p.parse_args()

    if a.hours % a.interval:
        p.error('--hours must be a multiple of --interval')

    r = a.half_width_deg + a.pad_deg
    lon = a.lon % 360  # NOMADS uses 0..360
    bbox = {
        'left': round(lon - r, 2), 'right': round(lon + r, 2),
        'bottom': round(max(a.lat - r, -90), 2), 'top': round(min(a.lat + r, 90), 2),
    }
    if bbox['left'] < 0 or bbox['right'] > 360:
        p.error('domains crossing the 0° meridian are not supported yet')

    if a.cycle:
        date_str, hh = a.cycle[:8], a.cycle[8:10]
    else:
        date_str, hh = latest_complete_cycle(a.hours)
    out_dir = os.path.join(a.out, f"{date_str}_{hh}z")
    os.makedirs(out_dir, exist_ok=True)
    print(f"GFS {date_str} {hh}z, f000-f{a.hours:03d} every {a.interval} h, bbox {bbox}")

    for fh in range(0, a.hours + 1, a.interval):
        fetch(date_str, hh, fh, bbox, out_dir)
        time.sleep(1)  # be polite to NOMADS
    print(out_dir)
    return 0


if __name__ == '__main__':
    sys.exit(main())
