import os
import datetime
import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database.database import get_db
import database.models as models

import xarray as xr

router = APIRouter(prefix="/forecasts", tags=["forecasts"])

DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'data'))

import glob
import re

def get_latest_base_dt(model: str):
    model_dir = os.path.join(DATA_DIR, model.upper())
    if not os.path.exists(model_dir):
        return None
        
    files = glob.glob(os.path.join(model_dir, "*.grib2"))
    if not files:
        return None
        
    latest_dt = None
    for f in files:
        fname = os.path.basename(f)
        if model.lower() == 'gfs':
            m = re.match(r"gfs_(\d{8})_t(\d{2})z_f\d{3}\.grib2", fname)
            if m:
                dt = datetime.datetime.strptime(f"{m.group(1)}{m.group(2)}", "%Y%m%d%H").replace(tzinfo=datetime.timezone.utc)
                if latest_dt is None or dt > latest_dt:
                    latest_dt = dt
        else:
            m = re.match(r"(\d{8})(\d{2})0000-\d+h-oper-fc\.grib2", fname)
            if m:
                dt = datetime.datetime.strptime(f"{m.group(1)}{m.group(2)}", "%Y%m%d%H").replace(tzinfo=datetime.timezone.utc)
                if latest_dt is None or dt > latest_dt:
                    latest_dt = dt
    return latest_dt

import math

def calc_solar_position(lat: float, lon: float, dt: datetime.datetime):
    """
    Computes solar elevation, solar azimuth, and antisolar azimuth in degrees
    using the standard NOAA solar position algorithm.
    """
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    else:
        dt = dt.astimezone(datetime.timezone.utc)
        
    timetuple = dt.timetuple()
    doy = timetuple.tm_yday
    hour = dt.hour + dt.minute / 60.0 + dt.second / 3600.0
    
    # Fractional year in radians
    gamma = 2.0 * math.pi / 365.0 * (doy - 1 + (hour - 12.0) / 24.0)
    
    # Equation of time in minutes
    eqtime = 229.18 * (0.000075 + 0.001868 * math.cos(gamma) - 0.032077 * math.sin(gamma)
                       - 0.014615 * math.cos(2 * gamma) - 0.040849 * math.sin(2 * gamma))
                       
    # Solar declination angle in radians
    decl = (0.006918 - 0.399912 * math.cos(gamma) + 0.070257 * math.sin(gamma)
            - 0.006758 * math.cos(2 * gamma) + 0.000907 * math.sin(2 * gamma)
            - 0.002697 * math.cos(3 * gamma) + 0.00148 * math.sin(3 * gamma))
            
    time_offset = eqtime + 4.0 * lon
    tst = (hour * 60.0 + time_offset) % 1440.0
    ha = math.radians((tst / 4.0) - 180.0)
    
    lat_rad = math.radians(lat)
    
    # Solar zenith angle
    cos_zenith = math.sin(lat_rad) * math.sin(decl) + math.cos(lat_rad) * math.cos(decl) * math.cos(ha)
    cos_zenith = max(-1.0, min(1.0, cos_zenith))
    zenith = math.acos(cos_zenith)
    elevation = 90.0 - math.degrees(zenith)
    
    # Solar azimuth angle
    sin_zenith = math.sin(zenith)
    if abs(sin_zenith) > 1e-4:
        cos_azimuth = (math.sin(decl) - math.sin(lat_rad) * math.cos(zenith)) / (math.cos(lat_rad) * sin_zenith)
        cos_azimuth = max(-1.0, min(1.0, cos_azimuth))
        azimuth = math.degrees(math.acos(cos_azimuth))
        if ha > 0:
            azimuth = 360.0 - azimuth
    else:
        azimuth = 180.0
        
    antisolar_azimuth = (azimuth + 180.0) % 360.0
    return round(elevation, 2), round(azimuth, 2), round(antisolar_azimuth, 2)

def calc_pod_rainbow(precip: float, clouds: float, rh: float, sun_elevation: float, sun_azimuth: float):
    """
    Computes Rainbow Probability of Detection (0-100%) and geometry.
    Primary rainbow forms when sun is above horizon and <= 42 deg,
    water droplets are present, and cloud cover allows direct sunlight.
    """
    sun_valid = 0.0 < sun_elevation <= 42.0
    as_az = round((sun_azimuth + 180.0) % 360.0, 1)
    dir_label = f"{round(as_az)}°"

    if not sun_valid:
        reason = "Sun below horizon (night)" if sun_elevation <= 0.0 else "Sun is above 42° critical angle"
        return {
            "pod": 0,
            "level": "None",
            "sun_elevation_deg": sun_elevation,
            "sun_azimuth_deg": sun_azimuth,
            "antisolar_azimuth_deg": as_az,
            "direction_label": dir_label,
            "reason": reason,
            "conditions": {
                "sun_angle_valid": False,
                "has_precipitation": bool(precip > 0.05),
                "cloud_transparency_valid": bool(15.0 <= clouds <= 85.0)
            }
        }

    # Elevation factor (peaks at 15-30 deg)
    if 10.0 <= sun_elevation <= 32.0:
        angle_score = 1.0
    elif sun_elevation < 10.0:
        angle_score = max(0.15, sun_elevation / 10.0)
    else:
        angle_score = max(0.05, (42.0 - sun_elevation) / 10.0)

    # Precip / Droplet factor
    if precip >= 1.0:
        precip_score = 1.0
    elif precip >= 0.1:
        precip_score = 0.5 + (precip / 2.0)
    elif rh >= 85.0:
        precip_score = 0.25
    else:
        precip_score = 0.05

    # Cloud cover factor: direct sun must shine through rain
    if clouds > 92.0:
        cloud_score = 0.05
    elif 20.0 <= clouds <= 75.0:
        cloud_score = 1.0
    elif clouds < 20.0:
        cloud_score = max(0.1, clouds / 20.0)
    else:
        cloud_score = max(0.1, (92.0 - clouds) / 17.0)

    pod = int(round(angle_score * precip_score * cloud_score * 100))
    pod = max(0, min(100, pod))
    level = "High" if pod >= 50 else "Moderate" if pod >= 25 else "Low" if pod >= 10 else "Minimal"

    return {
        "pod": pod,
        "level": level,
        "sun_elevation_deg": sun_elevation,
        "sun_azimuth_deg": sun_azimuth,
        "antisolar_azimuth_deg": as_az,
        "direction_label": dir_label,
        "conditions": {
            "sun_angle_valid": True,
            "has_precipitation": bool(precip > 0.05),
            "cloud_transparency_valid": bool(15.0 <= clouds <= 88.0)
        }
    }

def calc_pod_lightning(cape: float, precip: float, clouds: float, t2m: float = None, t_atm: float = None):
    """
    Computes Lightning Probability of Detection (0-100%) based on CAPE convective
    instability, convective precipitation rate, and cumulonimbus cloud depth.
    """
    if cape >= 2000.0:
        cape_score = 1.0
    elif cape >= 1000.0:
        cape_score = 0.75 + (cape - 1000.0) / 4000.0
    elif cape >= 400.0:
        cape_score = 0.45 + (cape - 400.0) / 2000.0
    elif cape >= 100.0:
        cape_score = 0.20 + (cape - 100.0) / 1500.0
    else:
        if t2m is not None and t_atm is not None:
            lapse = t2m - t_atm
            cape_score = min(0.6, max(0.05, (lapse - 25.0) / 30.0))
        else:
            cape_score = 0.05

    if precip >= 5.0:
        precip_score = 1.0
    elif precip >= 1.5:
        precip_score = 0.6 + (precip - 1.5) / 8.75
    elif precip >= 0.2:
        precip_score = 0.25 + (precip - 0.2) / 3.7
    else:
        precip_score = 0.05

    if clouds >= 70.0:
        cloud_score = 1.0
    elif clouds >= 40.0:
        cloud_score = (clouds - 40.0) / 30.0
    else:
        cloud_score = 0.05

    pod = int(round((0.55 * cape_score + 0.45 * precip_score) * cloud_score * 100))
    pod = max(0, min(100, pod))
    level = "Severe" if pod >= 75 else "High" if pod >= 50 else "Moderate" if pod >= 25 else "Low" if pod >= 10 else "Minimal"

    return {
        "pod": pod,
        "level": level,
        "cape_jkg": round(cape, 1),
        "precip_mmh": round(precip, 2),
        "clouds_pct": round(clouds, 1),
        "conditions": {
            "convective_instability": bool(cape >= 400.0 or cape_score >= 0.4),
            "active_downdraft": bool(precip >= 1.0),
            "cumulonimbus_present": bool(clouds >= 60.0)
        }
    }

@router.get("/")
async def list_forecasts(db: Session = Depends(get_db)):
    """
    Retrieve all available forecast grids.
    """
    # For this prototype, we'll just check if the .nc files exist
    res = []
    if os.path.exists(os.path.join(DATA_DIR, "gfs_latest.nc")):
        res.append({
            "model": "gfs",
            "region": "global",
            "init_time": datetime.datetime.utcnow().isoformat()
        })
    return res

@router.get("/{model}/profile")
async def get_location_profile(model: str, lat: float, lon: float, target_time: str = None, db: Session = Depends(get_db)):
    """
    Retrieve full vertical sounding profile (soil depths up to high atmosphere) for a specific lat/lon.
    """
    try:
        if target_time:
            target_dt = datetime.datetime.fromisoformat(target_time.replace("Z", "+00:00")).timestamp()
        else:
            target_dt = datetime.datetime.now(datetime.timezone.utc).timestamp()
            
        base_dt = get_latest_base_dt(model)
        if not base_dt:
            raise HTTPException(status_code=404, detail="No forecast data available")
            
        hour_diff = int(round((target_dt - base_dt.timestamp()) / 3600))
        max_h = 240 if model.lower() == 'ifs' else 48
        
        # IFS is available every 3h, GFS is every 1h in our downloads
        if model.lower() == 'ifs':
            hour_diff = int(round(hour_diff / 3.0) * 3)
            if hour_diff > 144: hour_diff = int(round(hour_diff / 6.0) * 6)
            
        hour_diff = max(0, min(max_h, hour_diff))
        
        date_str = base_dt.strftime("%Y%m%d")
        cycle = base_dt.strftime("%H")
        
        if model.lower() == 'ifs':
            model_dir = os.path.join(DATA_DIR, "IFS")
            file_name = f"{date_str}{cycle}0000-{hour_diff}h-oper-fc.grib2"
            grib_path = os.path.join(model_dir, file_name)
        else:
            model_dir = os.path.join(DATA_DIR, "GFS")
            grib_path = os.path.join(model_dir, f"gfs_{date_str}_t{cycle}z_f{hour_diff:03d}.grib2")
        
        if not os.path.exists(grib_path):
            raise HTTPException(status_code=404, detail=f"Forecast file not found: {grib_path}")
            
        norm_lon = lon % 360
        import cfgrib
        
        # Open all hypercubes in the GRIB file in a single pass.
        # Now that .idx files are generated at download time, this is extremely fast.
        try:
            dss = cfgrib.open_datasets(grib_path)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Failed to read GRIB: {e}")

        sounding_points = []
        surface = {}
        nearest_grid = None
        isobaric_data = {}
        
        # We need to map variables we want to find in the datasets
        for ds in dss:
            # 1. Soil
            if 'st' in ds and 'depthBelowLandLayer' in ds:
                try:
                    st_var = ds['st']
                    depths = ds['depthBelowLandLayer'].values
                    st_sel = st_var.sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    st_arr = st_sel if hasattr(st_sel, '__iter__') else [st_sel]
                    
                    has_valid_soil = any(not np.isnan(v) for v in st_arr)
                    if not has_valid_soil:
                        sub_st = st_var.sel(
                            latitude=slice(lat + 1.2, lat - 1.2),
                            longitude=slice(max(0, norm_lon - 1.2), min(360, norm_lon + 1.2))
                        )
                        if sub_st.size > 0:
                            sub_lats = sub_st['latitude'].values
                            sub_lons = sub_st['longitude'].values
                            vals_3d = sub_st.values
                            best_dist = float('inf')
                            best_st_arr = None
                            for i_lat, c_lat in enumerate(sub_lats):
                                for j_lon, c_lon in enumerate(sub_lons):
                                    d_lat = (c_lat - lat) * 111.0
                                    d_lon = (c_lon - norm_lon) * 111.0 * np.cos(np.radians(lat))
                                    dist_km = np.sqrt(d_lat * d_lat + d_lon * d_lon)
                                    if dist_km <= 100.0:
                                        cell_vals = vals_3d[:, i_lat, j_lon] if vals_3d.ndim == 3 else [vals_3d[i_lat, j_lon]]
                                        if any(not np.isnan(v) for v in cell_vals):
                                            if dist_km < best_dist:
                                                best_dist = dist_km
                                                best_st_arr = cell_vals
                            if best_st_arr is not None:
                                st_arr = best_st_arr

                    depth_arr = depths if hasattr(depths, '__iter__') else [depths]
                    for idx, val in enumerate(st_arr):
                        if not np.isnan(val):
                            d_m = float(depth_arr[min(idx, len(depth_arr)-1)])
                            alt_km = round(-d_m / 1000.0, 5)
                            sounding_points.append({
                                "alt_km": alt_km,
                                "alt_mi": round(alt_km * 0.621371, 5),
                                "pressure_hpa": None,
                                "temp_c": round(float(val) - 273.15, 1),
                                "layer": f"Soil ({d_m}m)"
                            })
                except Exception as e:
                    print("Profile soil error:", e)

            # 2. Surface Air (2m) and Surface exact extraction
            if 't2m' in ds:
                try:
                    # sounding entry
                    val_near = ds['t2m'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(val_near):
                        sounding_points.append({
                            "alt_km": 0.002,
                            "alt_mi": 0.0012,
                            "pressure_hpa": 1013.25,
                            "temp_c": round(float(val_near) - 273.15, 1),
                            "layer": "Surface (2m)"
                        })
                    
                    # surface exact
                    nearest_pt = ds['t2m'].sel(latitude=lat, longitude=norm_lon, method='nearest')
                    nearest_grid = {
                        "lat": round(float(nearest_pt.latitude.values), 4),
                        "lon": round(float(nearest_pt.longitude.values), 4)
                    }
                    try:
                        val = ds['t2m'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                    except:
                        val = val_near
                    if not np.isnan(val):
                        surface['t2m'] = round(float(val) - 273.15, 1)
                        
                    if 'r2' in ds:
                        try:
                            val_rh = ds['r2'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                        except:
                            val_rh = ds['r2'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                        if not np.isnan(val_rh):
                            surface['rh'] = round(float(val_rh), 1)
                except Exception as e:
                    print("Profile surface 2m error:", e)

            # 3. Atmosphere Pressure Levels - Collect isobaric variables
            if 'isobaricInhPa' in ds:
                try:
                    levels = ds['isobaricInhPa'].values
                    levels_list = levels if hasattr(levels, '__iter__') else [levels]
                    for p in levels_list:
                        p_val = float(p)
                        if p_val not in isobaric_data:
                            isobaric_data[p_val] = {}
                        if 't' in ds:
                            try:
                                val = ds['t'].sel(latitude=lat, longitude=norm_lon, isobaricInhPa=p, method='nearest').values
                                if not np.isnan(val): isobaric_data[p_val]['t'] = float(val) - 273.15
                            except Exception: pass
                        if 'r' in ds:
                            try:
                                val = ds['r'].sel(latitude=lat, longitude=norm_lon, isobaricInhPa=p, method='nearest').values
                                if not np.isnan(val): isobaric_data[p_val]['rh'] = float(val)
                            except Exception: pass
                        if 'u' in ds:
                            try:
                                val = ds['u'].sel(latitude=lat, longitude=norm_lon, isobaricInhPa=p, method='nearest').values
                                if not np.isnan(val): isobaric_data[p_val]['u'] = float(val)
                            except Exception: pass
                        if 'v' in ds:
                            try:
                                val = ds['v'].sel(latitude=lat, longitude=norm_lon, isobaricInhPa=p, method='nearest').values
                                if not np.isnan(val): isobaric_data[p_val]['v'] = float(val)
                            except Exception: pass
                except Exception as e:
                    print("Profile isobaric collection error:", e)

            # 4. 10m Wind
            if 'u10' in ds and 'v10' in ds:
                try:
                    try:
                        u = ds['u10'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                        v = ds['v10'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                    except:
                        u = ds['u10'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                        v = ds['v10'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(u) and not np.isnan(v):
                        surface['u10'] = round(float(u), 2)
                        surface['v10'] = round(float(v), 2)
                except Exception:
                    pass

            # 5. Precipitation
            if 'prate' in ds:
                try:
                    try:
                        val = ds['prate'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                    except:
                        val = ds['prate'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(val):
                        surface['precip'] = round(float(val) * 3600, 2)
                except Exception:
                    pass

            # 6. Clouds
            if 'tcc' in ds:
                try:
                    try:
                        val = ds['tcc'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                    except:
                        val = ds['tcc'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(val):
                        surface['clouds'] = round(float(val), 1)
                except Exception:
                    pass

            # 7. Visibility
            if 'vis' in ds:
                try:
                    try:
                        val = ds['vis'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                    except:
                        val = ds['vis'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(val):
                        surface['visibility_km'] = round(float(val) / 1000.0, 1)
                except Exception:
                    pass

            # 8. CAPE
            if 'cape' in ds:
                try:
                    val = ds['cape'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(val):
                        surface['cape'] = round(float(val), 1)
                except Exception:
                    pass

        # Cleanup in-memory datasets
        for ds in dss:
            ds.close()

        # Assemble multi-parameter isobaric sounding points
        sorted_p_levels = sorted(isobaric_data.keys(), reverse=True)
        for p_float in sorted_p_levels:
            data = isobaric_data[p_float]
            if 't' not in data:
                continue

            alt_m = 44330.0 * (1.0 - (max(0.1, p_float) / 1013.25) ** 0.1903)
            alt_km = round(alt_m / 1000.0, 2)

            if alt_km < 12.0: layer_name = "Troposphere"
            elif alt_km < 14.0: layer_name = "Tropopause"
            elif alt_km < 50.0: layer_name = "Stratosphere"
            elif alt_km < 52.0: layer_name = "Stratopause"
            elif alt_km < 85.0: layer_name = "Mesosphere"
            else: layer_name = "Thermosphere"

            rh_val = round(data['rh'], 1) if 'rh' in data else None
            w_spd = None
            w_dir = None
            if 'u' in data and 'v' in data:
                u_val, v_val = data['u'], data['v']
                w_spd = round(math.hypot(u_val, v_val) * 3.6, 1)
                w_dir = int(round((math.atan2(-u_val, -v_val) * 180.0 / math.pi + 360.0) % 360.0))

            sounding_points.append({
                "alt_km": alt_km,
                "alt_mi": round(alt_km * 0.621371, 2),
                "pressure_hpa": p_float,
                "temp_c": round(data['t'], 1),
                "rh": rh_val,
                "wind_speed_kmh": w_spd,
                "wind_dir_deg": w_dir,
                "layer": layer_name
            })

        # Sort sounding points from soil (negative km) up to thermosphere
        sounding_points.sort(key=lambda pt: pt.get("alt_km", 0))

        # Calculate PoD
        target_datetime = datetime.datetime.fromtimestamp(target_dt, tz=datetime.timezone.utc)
        sun_elev, sun_az, as_az = calc_solar_position(lat, lon, target_datetime)

        precip_val = surface.get('precip', 0.0)
        clouds_val = surface.get('clouds', 0.0)
        rh_val = surface.get('rh', 50.0)
        cape_val = surface.get('cape', 0.0)
        t2m_val = surface.get('t2m', 15.0)

        t_atm_val = None
        if 500.0 in isobaric_data and 't' in isobaric_data[500.0]:
            t_atm_val = isobaric_data[500.0]['t']

        pod_data = {
            "lightning": calc_pod_lightning(cape_val, precip_val, clouds_val, t2m_val, t_atm_val),
            "rainbow": calc_pod_rainbow(precip_val, clouds_val, rh_val, sun_elev, sun_az)
        }

        return {
            "model": model,
            "lat": lat,
            "lon": lon,
            "target_time": target_datetime.isoformat(),
            "nearest_grid": nearest_grid,
            "surface": surface,
            "pod": pod_data,
            "sounding": sounding_points
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/{model}/pod")
async def get_detection_probabilities(model: str, lat: float, lon: float, target_time: str = None, db: Session = Depends(get_db)):
    """
    Dedicated endpoint to retrieve Lightning and Rainbow Probability of Detection (PoD)
    and physical solar/optical conditions for a given location and timestamp.
    """
    profile = await get_location_profile(model, lat, lon, target_time, db)
    return {
        "model": model,
        "lat": lat,
        "lon": lon,
        "target_time": profile.get("target_time"),
        "pod": profile.get("pod"),
        "surface": profile.get("surface")
    }

@router.get("/{model}/{region}")
async def get_forecast_grid(model: str, region: str, target_time: str = None, min_lat: float = None, max_lat: float = None, min_lon: float = None, max_lon: float = None, zoom: int = None, wind_level: int = None, db: Session = Depends(get_db)):
    """
    Retrieve the grid data from the latest NetCDF file.
    """
    try:
        if target_time:
            target_dt = datetime.datetime.fromisoformat(target_time.replace("Z", "+00:00")).timestamp()
        else:
            target_dt = datetime.datetime.now(datetime.timezone.utc).timestamp()
            
        target_datetime = datetime.datetime.fromtimestamp(target_dt, tz=datetime.timezone.utc)
        base_dt = get_latest_base_dt(model)
        if not base_dt:
            raise HTTPException(status_code=404, detail="No forecast data available")
            
        hour_diff = int(round((target_dt - base_dt.timestamp()) / 3600))
        max_h = 240 if model.lower() == 'ifs' else 48
        
        # IFS is available every 3h, GFS is every 1h in our downloads
        if model.lower() == 'ifs':
            hour_diff = int(round(hour_diff / 3.0) * 3)
            if hour_diff > 144: hour_diff = int(round(hour_diff / 6.0) * 6)
            
        hour_diff = max(0, min(max_h, hour_diff))
        
        date_str = base_dt.strftime("%Y%m%d")
        cycle = base_dt.strftime("%H")
        
        if model.lower() == 'ifs':
            model_dir = os.path.join(DATA_DIR, "IFS")
            file_name = f"{date_str}{cycle}0000-{hour_diff}h-oper-fc.grib2"
            grib_path = os.path.join(model_dir, file_name)
        else:
            model_dir = os.path.join(DATA_DIR, "GFS")
            grib_path = os.path.join(model_dir, f"gfs_{date_str}_t{cycle}z_f{hour_diff:03d}.grib2")
        
        if not os.path.exists(grib_path):
            # Fallback to database or 404
            raise HTTPException(status_code=404, detail=f"Forecast file not found: {grib_path}")
            
        step = 32  # Default for global overview
        if zoom is not None:
            if zoom >= 8: step = 1
            elif zoom == 7: step = 2
            elif zoom == 6: step = 4
            elif zoom == 5: step = 8
            elif zoom == 4: step = 16
            else: step = 32
            
        # Open datasets using cfgrib filters
        ds_2m = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'heightAboveGround', 'level': 2}})
        ds_10m = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'heightAboveGround', 'level': 10}})
        ds_surf = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'surface', 'stepType': 'instant'}})
        
        # Try to open atmospheric, soil, cloud cover, CAPE/CIN, and VIS datasets
        try:
            ds_atm = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'isobaricInhPa', 'shortName': 't'}})
        except Exception:
            ds_atm = None
        try:
            ds_soil = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'depthBelowLandLayer', 'shortName': 'st'}})
        except Exception:
            ds_soil = None
        try:
            ds_cloud = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'atmosphere', 'stepType': 'instant'}})
        except Exception:
            try:
                ds_cloud = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'atmosphere'}})
            except Exception:
                ds_cloud = None
        # CAPE / CIN — surface-based convective instability (J/kg)
        try:
            ds_cape = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'surface', 'shortName': 'cape'}})
        except Exception:
            ds_cape = None
        # VIS — surface visibility (metres)
        try:
            ds_vis = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'surface', 'shortName': 'vis'}})
        except Exception:
            ds_vis = None
        # Multi-level wind datasets for 3D layered streamlines
        WIND_LEVELS_HPA = [850, 500, 300, 200]
        ds_u_ml = None
        ds_v_ml = None
        try:
            ds_u_ml = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'isobaricInhPa', 'shortName': 'u'}})
            ds_v_ml = xr.open_dataset(grib_path, engine='cfgrib', backend_kwargs={'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'isobaricInhPa', 'shortName': 'v'}})
        except Exception:
            pass
            
        lats_full = ds_2m['latitude'].values
        lons_full = ds_2m['longitude'].values
        
        lat_start, lat_end = 0, len(lats_full)
        if min_lat is not None and max_lat is not None:
            valid_lat_idx = np.where((lats_full >= min_lat) & (lats_full <= max_lat))[0]
            if len(valid_lat_idx) > 0:
                lat_start, lat_end = valid_lat_idx[0], valid_lat_idx[-1] + 1
                
        lon_start, lon_end = 0, len(lons_full)
        if min_lon is not None and max_lon is not None:
            norm_min = min_lon % 360
            norm_max = max_lon % 360
            if (max_lon - min_lon) < 360 and norm_min <= norm_max:
                valid_lon_idx = np.where((lons_full >= norm_min) & (lons_full <= norm_max))[0]
                if len(valid_lon_idx) > 0:
                    lon_start, lon_end = valid_lon_idx[0], valid_lon_idx[-1] + 1
        
        lat_slice = slice(lat_start, lat_end, step)
        lon_slice = slice(lon_start, lon_end, step)
        
        lats = lats_full[lat_slice].tolist()
        lons = lons_full[lon_slice].tolist()
        
        def get_slice(ds, var, is_3d=False):
            if ds is None or var not in ds: return None
            if is_3d:
                return ds[var].isel(isobaricInhPa=0, latitude=lat_slice, longitude=lon_slice).values
            else:
                if 'depthBelowLandLayer' in ds[var].dims:
                    return ds[var].isel(depthBelowLandLayer=0, latitude=lat_slice, longitude=lon_slice).values
                return ds[var].isel(latitude=lat_slice, longitude=lon_slice).values

        t2m_grid = get_slice(ds_2m, 't2m')
        r2_grid = get_slice(ds_2m, 'r2')

        # Surface wind — or upper-air wind for the 2D map wind_level selection
        if wind_level is not None and wind_level > 0 and ds_u_ml is not None and ds_v_ml is not None:
            try:
                u_sel = ds_u_ml['u'].sel(isobaricInhPa=wind_level, method='nearest')
                v_sel = ds_v_ml['v'].sel(isobaricInhPa=wind_level, method='nearest')
                u10_grid = u_sel.isel(latitude=lat_slice, longitude=lon_slice).values
                v10_grid = v_sel.isel(latitude=lat_slice, longitude=lon_slice).values
            except Exception as e:
                print("Wind level slicing error:", e)
                u10_grid = get_slice(ds_10m, 'u10')
                v10_grid = get_slice(ds_10m, 'v10')
        else:
            u10_grid = get_slice(ds_10m, 'u10')
            v10_grid = get_slice(ds_10m, 'v10')

        prate_grid = get_slice(ds_surf, 'prate')
        t_atm_grid = get_slice(ds_atm, 't', is_3d=True)
        st_soil_grid = get_slice(ds_soil, 'st')
        tcc_grid = get_slice(ds_cloud, 'tcc')
        cape_grid = get_slice(ds_cape, 'cape') if ds_cape is not None else None
        vis_grid = get_slice(ds_vis, 'vis') if ds_vis is not None else None

        land_grid = get_slice(ds_surf, 'land')
        if land_grid is None:
            land_grid = get_slice(ds_surf, 'lsm')

        # Build multi-level wind grids for 3D layered streamlines
        wind_level_grids = []  # List of {hpa, u_grid, v_grid} serializable grids
        if ds_u_ml is not None and ds_v_ml is not None:
            for hpa in WIND_LEVELS_HPA:
                try:
                    u_lv = ds_u_ml['u'].sel(isobaricInhPa=hpa, method='nearest').isel(latitude=lat_slice, longitude=lon_slice).values
                    v_lv = ds_v_ml['v'].sel(isobaricInhPa=hpa, method='nearest').isel(latitude=lat_slice, longitude=lon_slice).values
                    wind_level_grids.append({
                        'hpa': hpa,
                        'u': [[float(u_lv[ii][jj]) if not np.isnan(u_lv[ii][jj]) else 0.0 for jj in range(u_lv.shape[1])] for ii in range(u_lv.shape[0])],
                        'v': [[float(v_lv[ii][jj]) if not np.isnan(v_lv[ii][jj]) else 0.0 for jj in range(v_lv.shape[1])] for ii in range(v_lv.shape[0])],
                    })
                except Exception as wle:
                    print(f"Multi-level wind {hpa} hPa error:", wle)
            
        data_points = []
        if lats and lons:
            for i, lat in enumerate(lats):
                for j, lon in enumerate(lons):
                    temp = float(t2m_grid[i][j]) if t2m_grid is not None and not np.isnan(t2m_grid[i][j]) else None
                    u = float(u10_grid[i][j]) if u10_grid is not None and not np.isnan(u10_grid[i][j]) else 0.0
                    v = float(v10_grid[i][j]) if v10_grid is not None and not np.isnan(v10_grid[i][j]) else 0.0
                    rh = float(r2_grid[i][j]) if r2_grid is not None and not np.isnan(r2_grid[i][j]) else 50.0
                    precip = float(prate_grid[i][j]) * 3600 if prate_grid is not None and not np.isnan(prate_grid[i][j]) else 0.0
                    clouds = float(tcc_grid[i][j]) if tcc_grid is not None and not np.isnan(tcc_grid[i][j]) else 0.0

                    t_atm = float(t_atm_grid[i][j]) - 273.15 if t_atm_grid is not None and not np.isnan(t_atm_grid[i][j]) else None
                    t_soil = float(st_soil_grid[i][j]) - 273.15 if st_soil_grid is not None and not np.isnan(st_soil_grid[i][j]) else None
                    
                    # Determine land/sea mask (1 = land, 0 = ocean)
                    is_land = True
                    if land_grid is not None and not np.isnan(land_grid[i][j]):
                        is_land = bool(land_grid[i][j] > 0.5)
                    else:
                        is_land = bool(t_soil is not None)
                        
                    is_ocean = not is_land
                    sst = round(temp - 273.15, 1) if (temp is not None and is_ocean) else None

                    # CAPE (J/kg) — real value if available, else 0
                    cape_val = float(cape_grid[i][j]) if cape_grid is not None and not np.isnan(cape_grid[i][j]) else 0.0

                    # Visibility (km) — real GFS VIS (metres → km) if available, else derive from TCC + RH
                    if vis_grid is not None and not np.isnan(vis_grid[i][j]):
                        visibility_km = round(float(vis_grid[i][j]) / 1000.0, 1)
                    else:
                        cloud_factor = (1.0 - clouds / 100.0) ** 2
                        rh_factor = max(0.4, 1.0 - rh / 120.0)
                        visibility_km = round(20.0 * cloud_factor * rh_factor, 1)

                    # Thunderstorm indicator — real CAPE ≥ 500 J/kg signals deep convection
                    # Falls back to precip + cold upper-air proxy if CAPE not in file
                    if cape_val > 0:
                        thunder = bool(cape_val >= 500.0)
                    else:
                        thunder = bool(precip > 3.0 and t_atm is not None and t_atm < -10.0)

                    # Lightning & Rainbow PoD for this grid point
                    s_elev, s_az, as_az = calc_solar_position(float(lat), float(lon), target_datetime)
                    p_rain = calc_pod_rainbow(round(precip, 2), round(clouds, 1), round(rh, 1), s_elev, s_az)
                    p_ltng = calc_pod_lightning(cape_val, round(precip, 2), round(clouds, 1), round(temp - 273.15, 1), t_atm)

                    if temp is not None:
                        data_points.append({
                            "lat": float(lat),
                            "lon": float(lon),
                            "t2m": round(temp - 273.15, 1),
                            "u10": u,
                            "v10": v,
                            "rh": round(rh, 1),
                            "precip": round(precip, 2),
                            "clouds": round(clouds, 1),
                            "t_atm": round(t_atm, 1) if t_atm else None,
                            "t_soil": round(t_soil, 1) if t_soil else None,
                            "is_ocean": is_ocean,
                            "sst": sst,
                            "cape": round(cape_val, 1),
                            "visibility_km": visibility_km,
                            "thunder": thunder,
                            "pod_lightning": p_ltng["pod"],
                            "pod_rainbow": p_rain["pod"],
                            "antisolar_azimuth": as_az,
                            "sun_elevation": s_elev
                        })
                        
        ds_2m.close()
        ds_10m.close()
        ds_surf.close()
        if ds_atm: ds_atm.close()
        if ds_soil: ds_soil.close()
        if ds_cloud: ds_cloud.close()
        if ds_cape: ds_cape.close()
        if ds_vis: ds_vis.close()
        if ds_u_ml: ds_u_ml.close()
        if ds_v_ml: ds_v_ml.close()

        return {
            "model": model,
            "region": "global",
            "init_time": base_dt.isoformat(),
            "lats": lats,
            "lons": lons,
            "wind_levels": wind_level_grids,
            "data": data_points
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
