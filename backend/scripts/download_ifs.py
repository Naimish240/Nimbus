"""
Download ECMWF IFS Open Data (0.25° operational forecast) via direct HTTPS.

Source: https://data.ecmwf.int/forecasts/{date}/{cycle}z/ifs/0p25/oper/
Files:  {YYYYMMDD}{HH}0000-{step}h-oper-fc.grib2

IFS runs 4×/day: 00z, 06z, 12z, 18z
Steps available (for 00z/12z): 0–144 every 3h, then 150–240 every 6h
"""

import os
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
    for f in glob.glob(os.path.join(IFS_DIR, "*.grib2*")):
        if os.stat(f).st_mtime < now - 7 * 86400:
            print(f"Deleting {f}")
            os.remove(f)


def get_ifs_cycle():
    """
    Get the most recent IFS cycle.
    IFS runs at 00z, 06z, 12z, 18z.
    We target the latest 00z run by default.
    """
    now = datetime.datetime.now(datetime.timezone.utc)
    date_str = now.strftime("%Y%m%d")
    cycle = "00"
    return date_str, cycle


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
        print(f"  Already exists: {file_name}, skipping")
        return out_file

    print(f"  Downloading {file_name} ...")
    try:
        urllib.request.urlretrieve(url, out_file)
        
        # Generate .idx file immediately for faster API reads
        try:
            import cfgrib
            print(f"    Generating index for {out_file}...")
            cfgrib.open_datasets(out_file)
        except Exception as idx_e:
            print(f"    Index generation failed (non-fatal): {idx_e}")
            
        size_mb = os.path.getsize(out_file) / (1024 * 1024)
        print(f"    -> {size_mb:.1f} MB")
        return out_file
    except urllib.error.HTTPError as e:
        print(f"    HTTP Error {e.code}: {e.reason}")
        return None
    except Exception as e:
        print(f"    Error: {e}")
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


if __name__ == "__main__":
    setup()
    cleanup_old_files()
    download_ifs(max_hours=48)
