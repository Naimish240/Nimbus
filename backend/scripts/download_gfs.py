import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from utils.http_download import download  # noqa: E402

import sys
import datetime
import urllib.request
import urllib.error
import time
import threading
import glob

# Constants
DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'data'))
NOMADS_BASE = "https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl"

def setup():
    if not os.path.exists(DATA_DIR):
        os.makedirs(DATA_DIR)

def cleanup_old_files():
    print("Running 7-day cleanup policy...")
    now = time.time()
    for f in (glob.glob(os.path.join(DATA_DIR, "GFS", "*.grib2*"))
              + glob.glob(os.path.join(DATA_DIR, "GFS", ".complete_*"))
              + glob.glob(os.path.join(DATA_DIR, "GFS", "ondemand", "*", "*.grib2*"))):
        if os.stat(f).st_mtime < now - 7 * 86400:
            print(f"Deleting {f}")
            os.remove(f)
    # Point cubes: keep those of cycles whose GRIB files are still on disk.
    try:
        from utils import point_cube
        gfs = os.path.join(DATA_DIR, "GFS")
        keep = sorted({m.group(1) + m.group(2) for m in
                       (point_cube._GFS_RE.match(os.path.basename(f)) for f in glob.glob(os.path.join(gfs, "gfs_*.grib2")))
                       if m})
        point_cube.cleanup(gfs, keep)
    except Exception as pc_e:
        print(f"Point cube cleanup failed (non-fatal): {pc_e}")
    # Processed volumes (routes/volume.py) are derived from the files above.
    for f in glob.glob(os.path.join(DATA_DIR, "volume_cache", "*", "*", "*")):
        if os.path.isfile(f) and os.stat(f).st_mtime < now - 7 * 86400:
            os.remove(f)

def get_gfs_cycle():
    # GFS runs 4 times a day: 00z, 06z, 12z, 18z
    # We will try to find the latest available cycle by checking the NOMADS directory.
    now = datetime.datetime.now(datetime.timezone.utc)
    # Check current and previous 2 days to be safe
    for days_back in range(3):
        check_date = now - datetime.timedelta(days=days_back)
        date_str = check_date.strftime("%Y%m%d")
        # Try cycles in reverse order
        for cycle in ["18", "12", "06", "00"]:
            # Check if the f000 file exists
            test_url = f"https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl?file=gfs.t{cycle}z.pgrb2.0p25.f000&dir=%2Fgfs.{date_str}%2F{cycle}%2Fatmos"
            try:
                # If we can read this without a 404, the cycle exists
                req = urllib.request.Request(test_url, method="HEAD")
                urllib.request.urlopen(req, timeout=30)
                print(f"Found latest available GFS cycle: {date_str} {cycle}z")
                return date_str, cycle
            except urllib.error.HTTPError as e:
                pass
                
    # Fallback if everything fails
    date_str = now.strftime("%Y%m%d")
    return date_str, "00"

def fetch_gfs_hour(date_str, cycle, hour):
    # Format the URL
    hour_str = f"{hour:03d}"
    file_name = f"gfs.t{cycle}z.pgrb2.0p25.f{hour_str}"
    dir_path = f"%2Fgfs.{date_str}%2F{cycle}%2Fatmos"
    
    # Variables:
    #   TMP  = temperature
    #   RH   = relative humidity
    #   UGRD = U wind component
    #   VGRD = V wind component
    #   PRATE= precipitation rate (surface)
    #   HGT  = geopotential height (for altitude mapping)
    #   TCDC = total cloud cover (entire atmosphere column)
    #   SOILW= soil moisture
    #   TSOIL= soil temperature
    #   LAND = land-sea mask
    #   CAPE = Convective Available Potential Energy (surface-based, J/kg)
    #   CIN  = Convective Inhibition (surface-based, J/m²)
    #   VIS  = Visibility (surface, metres)
    #
    # Levels:
    #   surface         → PRATE, LAND, CAPE, CIN, VIS, orography
    #   2m above ground → TMP, RH
    #   10m above ground→ UGRD, VGRD  (surface winds)
    #   Pressure levels → TMP, UGRD, VGRD, HGT, RH
    #       1000, 925, 850, 700, 500, 300, 250, 200, 100, 50, 10, 1 mb
    #   Soil depths     → TSOIL, SOILW
    #       0-0.1m, 0.1-0.4m, 0.4-1m, 1-2m below ground
    #   Entire atmosphere → TCDC
    query = (
        f"?file={file_name}"
        f"&lev_10_m_above_ground=on"
        f"&lev_2_m_above_ground=on"
        f"&lev_surface=on"
        f"&lev_1000_mb=on"
        f"&lev_925_mb=on"
        f"&lev_850_mb=on"
        f"&lev_700_mb=on"
        f"&lev_500_mb=on"
        f"&lev_300_mb=on"
        f"&lev_250_mb=on"
        f"&lev_200_mb=on"
        f"&lev_100_mb=on"
        f"&lev_50_mb=on"
        f"&lev_10_mb=on"
        f"&lev_1_mb=on"
        f"&lev_0-0.1_m_below_ground=on"
        f"&lev_0.1-0.4_m_below_ground=on"
        f"&lev_0.4-1_m_below_ground=on"
        f"&lev_1-2_m_below_ground=on"
        f"&lev_entire_atmosphere=on"
        f"&var_TMP=on"
        f"&var_RH=on"
        f"&var_UGRD=on"
        f"&var_VGRD=on"
        f"&var_PRATE=on"
        f"&var_HGT=on"
        f"&var_TCDC=on"
        f"&var_SOILW=on"
        f"&var_TSOIL=on"
        f"&var_LAND=on"
        f"&var_CAPE=on"
        f"&var_CIN=on"
        f"&var_VIS=on"
        f"&dir={dir_path}"
    )
    
    url = NOMADS_BASE + query
    gfs_dir = os.path.join(DATA_DIR, "GFS")
    if not os.path.exists(gfs_dir):
        os.makedirs(gfs_dir)
    out_file = os.path.join(gfs_dir, f"gfs_{date_str}_t{cycle}z_f{hour_str}.grib2")
    
    if os.path.exists(out_file):
        print(f"Already have {os.path.basename(out_file)}")
        return out_file

    # Download under a temporary name so a partial file is never mistaken for a forecast hour.
    tmp = out_file + ".part"
    print(f"Downloading {url}...")
    try:
        download(url, tmp)  # timeout + retries
        with open(tmp, "rb") as f:
            if f.read(4) != b"GRIB":
                raise RuntimeError("response is not GRIB")
        os.replace(tmp, out_file)
        # Generate .idx file immediately for faster API reads
        try:
            import cfgrib
            print(f"Generating index for {out_file}...")
            cfgrib.open_datasets(out_file)
        except Exception as idx_e:
            print(f"Index generation failed (non-fatal): {idx_e}")
        # Point cube for the forecast screen (fast hourly series at any place).
        try:
            from utils import point_cube
            point_cube.build_cube(out_file)
        except Exception as pc_e:
            print(f"Point cube failed (non-fatal): {pc_e}")

        return out_file
    except urllib.error.HTTPError as e:
        print(f"HTTP Error {e.code}: {e.reason}")
    except Exception as e:
        print(f"Error downloading: {e}")
    if os.path.exists(tmp):
        os.remove(tmp)
    return None

# --- Volume download -----------------------------------------------------------------
# The 3D view needs vertical cloud structure on every pressure level. Fetching that globally
# would be ~5x the size of the file above (which is already ~60 MB per hour), so it is fetched
# over a region only. NIMBUS_VOLUME_BBOX="W,S,E,N" (degrees, -180..180); default Delhi +-8 deg.
VOLUME_BBOX_DEFAULT = (69.2, 20.6, 85.2, 36.6)
# Levels on which GFS 0.25 deg carries hydrometeors and layer cloud cover.
VOLUME_LEVELS_HPA = [50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700,
                     750, 800, 850, 900, 925, 950, 975, 1000]
VOLUME_VARS = ["TMP", "RH", "UGRD", "VGRD", "DZDT", "HGT", "CLWMR", "ICMR", "RWMR", "SNMR",
               "GRLE", "TCDC", "PRES", "PRATE"]


def volume_bbox():
    raw = os.environ.get("NIMBUS_VOLUME_BBOX")
    if not raw:
        return VOLUME_BBOX_DEFAULT
    w, s, e, n = (float(x) for x in raw.split(","))
    if not (w < e and s < n):
        raise ValueError(f"NIMBUS_VOLUME_BBOX must be W,S,E,N with W<E and S<N, got {raw!r}")
    return w, s, e, n


def volume_file_path(date_str, cycle, hour):
    return os.path.join(DATA_DIR, "GFS", f"gfsvol_{date_str}_t{cycle}z_f{hour:03d}.grib2")


def fetch_gfs_volume_hour(date_str, cycle, hour, bbox=None, out_file=None, raise_errors=False):
    """All pressure levels 50-1000 hPa with hydrometeors, plus surface fields, over a region
    (NIMBUS_VOLUME_BBOX unless `bbox` is given). Read by volume/gfs.py. The volume API also calls
    this on demand for places outside the pre-downloaded region."""
    w, s, e, n = bbox or volume_bbox()
    file_name = f"gfs.t{cycle}z.pgrb2.0p25.f{hour:03d}"
    levels = "".join(f"&lev_{p}_mb=on" for p in VOLUME_LEVELS_HPA)
    levels += "&lev_surface=on&lev_2_m_above_ground=on&lev_10_m_above_ground=on&lev_entire_atmosphere=on"
    variables = "".join(f"&var_{v}=on" for v in VOLUME_VARS)
    # NOMADS takes 0..360; a box across the 0 deg meridian must keep signed longitudes instead
    # (-4.25..4.25 works, 355.75..4.25 returns nothing).
    left, right = (w, e) if w < 0 <= e else (w % 360, e % 360)
    url = (f"{NOMADS_BASE}?file={file_name}{levels}{variables}"
           f"&subregion=&leftlon={left}&rightlon={right}&toplat={n}&bottomlat={s}"
           f"&dir=%2Fgfs.{date_str}%2F{cycle}%2Fatmos")
    out_file = out_file or volume_file_path(date_str, cycle, hour)
    os.makedirs(os.path.dirname(out_file), exist_ok=True)
    tmp = out_file + ".part"
    try:
        download(url, tmp)  # timeout + retries
        with open(tmp, "rb") as f:
            if f.read(4) != b"GRIB":
                raise RuntimeError("response is not GRIB")
        os.replace(tmp, out_file)
        return out_file
    except Exception as e:  # noqa: BLE001 - a failed volume hour must not stop the main download
        print(f"Volume download failed for f{hour:03d}: {e}")
        if os.path.exists(tmp):
            os.remove(tmp)
        if raise_errors:
            raise
        return None


# --- Listener: the 00Z cycle as soon as NOMADS publishes it --------------------------------
# The app shows one forecast a day, from the 00Z GFS run. The scheduler calls poll_gfs() every
# few minutes: it fetches whatever hours of the newest 00Z cycle are published (NOMADS adds them
# one by one from about 3.5 h after 00Z), and once all 49 are on disk it marks the cycle complete
# and deletes the previous cycles' files. Until then the API keeps serving the previous complete
# cycle (forecast_files.latest_cycle prefers complete ones), so there is never a gap.
GFS_CYCLE = "00"
HOURS = list(range(0, 49))
FIRST_HOUR_AFTER_H = 3.25   # earliest time after 00Z worth asking NOMADS for f000
_poll_lock = threading.Lock()
last_check = None  # datetime (UTC) of the listener's latest tick, for GET /status


def target_cycle(now=None):
    """(YYYYMMDD, "00") of the newest 00Z cycle that may be on NOMADS by now."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    cyc = now.replace(hour=int(GFS_CYCLE), minute=0, second=0, microsecond=0)
    if (now - cyc).total_seconds() < FIRST_HOUR_AFTER_H * 3600:
        cyc -= datetime.timedelta(days=1)
    return cyc.strftime("%Y%m%d"), GFS_CYCLE


def _stamp(date_str, cycle):
    return f"{date_str}{cycle}"


def cycle_complete(date_str, cycle):
    return os.path.exists(os.path.join(DATA_DIR, "GFS", f".complete_{_stamp(date_str, cycle)}"))


def hour_published(date_str, cycle, hour):
    url = (f"{NOMADS_BASE}?file=gfs.t{cycle}z.pgrb2.0p25.f{hour:03d}"
           f"&dir=%2Fgfs.{date_str}%2F{cycle}%2Fatmos")
    try:
        urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=30)
        return True
    except Exception:  # noqa: BLE001 - 404 (not yet) or a network error: try again next poll
        return False


def delete_cycles_before(keep_stamp):
    """Delete every GFS file of cycles older than keep_stamp (YYYYMMDDHH): GRIB hours, regional
    volumes, on-demand volume boxes, point cubes, processed volumes and markers."""
    import re
    import shutil

    gfs = os.path.join(DATA_DIR, "GFS")
    file_re = re.compile(r"^(?:gfs|gfsvol)_(\d{8})_t(\d{2})z_f\d{3}\.grib2")
    removed = 0
    for f in glob.glob(os.path.join(gfs, "*.grib2*")):
        m = file_re.match(os.path.basename(f))
        if m and m.group(1) + m.group(2) < keep_stamp:
            os.remove(f)
            removed += 1
    for f in glob.glob(os.path.join(gfs, ".complete_*")):
        if os.path.basename(f)[len(".complete_"):] < keep_stamp:
            os.remove(f)
    for parent in (os.path.join(gfs, "points"), os.path.join(gfs, "ondemand"),
                   os.path.join(DATA_DIR, "volume_cache", "gfs")):
        for d in glob.glob(os.path.join(parent, "*")):
            name = os.path.basename(d)
            if len(name) == 10 and name.isdigit() and name < keep_stamp:
                shutil.rmtree(d, ignore_errors=True)
                removed += 1
    if removed:
        print(f"Deleted {removed} GFS files/folders of cycles before {keep_stamp}")


def process_gfs(date_str=None, cycle=None):
    """Fetch every published hour of a cycle (default: the newest 00Z one) that is not on disk
    yet. Returns True when the cycle is complete."""
    if date_str is None:
        date_str, cycle = target_cycle()
    stamp = _stamp(date_str, cycle)
    if cycle_complete(date_str, cycle):
        delete_cycles_before(stamp)
        return True
    print(f"Processing GFS for {date_str} {cycle}z")
    have = 0
    for h in HOURS:
        f = fetch_gfs_hour(date_str, cycle, h)
        if not f:
            # Hours are published in order: the rest are not out yet. The next poll continues.
            print(f"GFS {date_str} {cycle}z: f{h:03d} not available yet ({have}/{len(HOURS)} hours on disk)")
            return False
        have += 1
        if fetch_gfs_volume_hour(date_str, cycle, h):
            time.sleep(1)
    marker = os.path.join(DATA_DIR, "GFS", f".complete_{stamp}")
    open(marker, "w").close()
    print(f"Cycle {date_str} {cycle}z complete.")
    delete_cycles_before(stamp)
    return True


def poll_gfs(now=None):
    """One listener tick: download the newest 00Z cycle's new hours if it has been published.
    Cheap when there is nothing to do (one HEAD request, or none once the cycle is complete)."""
    if not _poll_lock.acquire(blocking=False):
        return  # a tick is already downloading
    global last_check
    try:
        last_check = datetime.datetime.now(datetime.timezone.utc)
        setup()
        date_str, cycle = target_cycle(now)
        if cycle_complete(date_str, cycle):
            delete_cycles_before(_stamp(date_str, cycle))
            return
        if not hour_published(date_str, cycle, 0):
            # Not out yet (NOMADS is late): make sure the day before is complete meanwhile.
            prev = (datetime.datetime.strptime(date_str, "%Y%m%d") - datetime.timedelta(days=1)).strftime("%Y%m%d")
            if not cycle_complete(prev, cycle):
                process_gfs(prev, cycle)
            return
        process_gfs(date_str, cycle)
    finally:
        _poll_lock.release()


if __name__ == "__main__":
    setup()
    cleanup_old_files()
    poll_gfs()
