import os
import sys
import datetime
import urllib.request
import urllib.error
import time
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
    for f in glob.glob(os.path.join(DATA_DIR, "GFS", "*.grib2*")):
        if os.stat(f).st_mtime < now - 7 * 86400:
            print(f"Deleting {f}")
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
                urllib.request.urlopen(req)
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
    
    print(f"Downloading {url}...")
    try:
        urllib.request.urlretrieve(url, out_file)
        # Generate .idx file immediately for faster API reads
        try:
            import cfgrib
            print(f"Generating index for {out_file}...")
            cfgrib.open_datasets(out_file)
        except Exception as idx_e:
            print(f"Index generation failed (non-fatal): {idx_e}")
            
        return out_file
    except urllib.error.HTTPError as e:
        print(f"HTTP Error {e.code}: {e.reason}")
        return None
    except Exception as e:
        print(f"Error downloading: {e}")
        return None

def process_gfs():
    date_str, cycle = get_gfs_cycle()
    print(f"Processing GFS for {date_str} {cycle}z")
    
    grib_files = []
    # Fetch hourly forecast up to +48h
    for h in range(0, 49, 1):
        f = fetch_gfs_hour(date_str, cycle, h)
        if f:
            grib_files.append(f)
            time.sleep(2) # Be nice to NOAA
    
    if not grib_files:
        print("Failed to download any GFS files.")
        return
        
    print(f"Successfully downloaded {len(grib_files)} GRIB2 files into data/GFS/")

if __name__ == "__main__":
    setup()
    cleanup_old_files()
    process_gfs()
