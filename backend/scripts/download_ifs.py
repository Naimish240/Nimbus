"""
Download ECMWF IFS Open Data (0.25° operational forecast) via direct HTTPS.

Source: https://data.ecmwf.int/forecasts/{date}/{cycle}z/ifs/0p25/oper/
Files:  {YYYYMMDD}{HH}0000-{step}h-oper-fc.grib2

IFS runs 4×/day: 00z, 06z, 12z, 18z
Steps available (for 00z/12z): 0–144 every 3h, then 150–240 every 6h
"""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from utils.http_download import download  # noqa: E402

import datetime
import time
import glob
import urllib.request
import urllib.error

# Constants
DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'data'))
IFS_DIR = os.path.join(DATA_DIR, "IFS")
BASE_URL = "https://data.ecmwf.int/forecasts"


def setup():
    if not os.path.exists(IFS_DIR):
        os.makedirs(IFS_DIR)


def cleanup_old_files():
    """Delete IFS GRIB files older than 7 days."""
    print("Running 7-day cleanup policy for IFS...")
    now = time.time()
    for f in glob.glob(os.path.join(IFS_DIR, "*.grib2*")) + glob.glob(os.path.join(IFS_DIR, ".complete_*")):
        if os.stat(f).st_mtime < now - 7 * 86400:
            print(f"Deleting {f}")
            os.remove(f)
    try:  # point cubes follow their GRIB files
        import re
        from utils import point_cube
        keep = sorted({m.group(1) + m.group(2) for n in os.listdir(IFS_DIR)
                       if (m := re.match(r"^(\d{8})(\d{2})0000-\d+h-oper-fc\.grib2$", n))})
        point_cube.cleanup(IFS_DIR, keep)
    except Exception as e:  # noqa: BLE001
        print(f"Point cube cleanup failed (non-fatal): {e}")


def get_ifs_cycle():
    """
    Get the most recent IFS cycle by probing available directories.
    IFS runs at 00z, 06z, 12z, 18z.
    """
    now = datetime.datetime.now(datetime.timezone.utc)
    for days_back in range(3):
        check_date = now - datetime.timedelta(days=days_back)
        date_str = check_date.strftime("%Y%m%d")
        for cycle in ["18", "12", "06", "00"]:
            test_url = f"{BASE_URL}/{date_str}/{cycle}z/ifs/0p25/oper/{date_str}{cycle}0000-0h-oper-fc.grib2"
            try:
                req = urllib.request.Request(test_url, method="HEAD")
                urllib.request.urlopen(req, timeout=30)
                return date_str, cycle
            except urllib.error.HTTPError:
                pass
                
    return now.strftime("%Y%m%d"), "00"


def get_forecast_steps(max_hours=48):
    """
    Build the list of forecast steps to download.
    IFS 00z/12z disseminates: 0–144h every 3h, then 150–240h every 6h.
    We cap at max_hours by default.
    """
    steps = []
    # 0–144h every 3 hours
    for h in range(0, min(145, max_hours + 1), 3):
        steps.append(h)
    # 150–240h every 6 hours
    for h in range(150, min(241, max_hours + 1), 6):
        steps.append(h)
    return steps


def _build_point_cube(grib_path):
    """Surface fields of this hour as a point cube (forecast screen); never fails the download."""
    try:
        from utils import point_cube
        point_cube.build_cube(grib_path)
    except Exception as e:  # noqa: BLE001
        print(f"    Point cube failed (non-fatal): {e}")


def fetch_ifs_step(date_str, cycle, step):
    """
    Download a single IFS forecast step.

    URL pattern:
      https://data.ecmwf.int/forecasts/{YYYYMMDD}/{HH}z/ifs/0p25/oper/
        {YYYYMMDD}{HH}0000-{step}h-oper-fc.grib2

    Each file contains ALL surface + pressure-level parameters for that step.
    """
    file_name = f"{date_str}{cycle}0000-{step}h-oper-fc.grib2"
    url = f"{BASE_URL}/{date_str}/{cycle}z/ifs/0p25/oper/{file_name}"
    out_file = os.path.join(IFS_DIR, file_name)

    if os.path.exists(out_file):
        print(f"  Already exists: {file_name}")
        # Check if any .idx file exists for this grib file
        idx_files = glob.glob(out_file + "*.idx")
        if not idx_files:
            try:
                import cfgrib
                print(f"    Missing index, generating for {out_file}...")
                cfgrib.open_datasets(out_file)
            except Exception as idx_e:
                print(f"    Index generation failed (non-fatal): {idx_e}")
        else:
            print(f"    Index already exists, skipping download.")
        _build_point_cube(out_file)
        return out_file

    print(f"  Downloading {file_name} ...")
    tmp = out_file + ".part"  # renamed only when whole, so a partial file is never read
    try:
        download(url, tmp)  # timeout + retries
        with open(tmp, "rb") as f:
            if f.read(4) != b"GRIB":
                raise RuntimeError("response is not GRIB")
        os.replace(tmp, out_file)
        
        # Generate .idx file immediately for faster API reads
        try:
            import cfgrib
            print(f"    Generating index for {out_file}...")
            cfgrib.open_datasets(out_file)
        except Exception as idx_e:
            print(f"    Index generation failed (non-fatal): {idx_e}")
            
        _build_point_cube(out_file)
        size_mb = os.path.getsize(out_file) / (1024 * 1024)
        print(f"    -> {size_mb:.1f} MB")
        return out_file
    except urllib.error.HTTPError as e:
        print(f"    HTTP Error {e.code}: {e.reason}")
    except Exception as e:
        print(f"    Error: {e}")
    if os.path.exists(tmp):
        os.remove(tmp)
    return None


def download_ifs(max_hours=48):
    """Download IFS forecast GRIB2 files up to max_hours."""
    date_str, cycle = get_ifs_cycle()
    steps = get_forecast_steps(max_hours)
    print(f"Downloading IFS {date_str} {cycle}z  |  {len(steps)} steps (0–{steps[-1]}h)")
    print(f"Source: {BASE_URL}/{date_str}/{cycle}z/ifs/0p25/oper/")
    print()

    downloaded = []
    for step in steps:
        f = fetch_ifs_step(date_str, cycle, step)
        if f:
            downloaded.append(f)
        time.sleep(1)  # Be polite to ECMWF (750 conn limit)

    print()
    print(f"Done — {len(downloaded)}/{len(steps)} files saved to {IFS_DIR}")
    if len(downloaded) == len(steps):
        open(os.path.join(IFS_DIR, f".complete_{date_str}{cycle}"), "w").close()


if __name__ == "__main__":
    setup()
    cleanup_old_files()
    download_ifs(max_hours=48)
