"""Solar position and lightning / rainbow probability-of-detection scores.

Scalar versions are used by the profile route; vectorized versions by the grid route.
"""
import datetime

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


# --- Vectorized versions (grid route) --------------------------------------------------
# These mirror the scalar functions above branch for branch; tests/test_pod.py checks that
# they agree on random inputs. Only the numbers the grid response needs are returned.
import numpy as np


def solar_position_grid(lat, lon, dt: datetime.datetime):
    """Solar elevation and antisolar azimuth (degrees) for arrays of lat/lon at one time."""
    lat = np.asarray(lat, dtype=np.float64)
    lon = np.asarray(lon, dtype=np.float64)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    else:
        dt = dt.astimezone(datetime.timezone.utc)
    doy = dt.timetuple().tm_yday
    hour = dt.hour + dt.minute / 60.0 + dt.second / 3600.0
    gamma = 2.0 * math.pi / 365.0 * (doy - 1 + (hour - 12.0) / 24.0)
    eqtime = 229.18 * (0.000075 + 0.001868 * math.cos(gamma) - 0.032077 * math.sin(gamma)
                       - 0.014615 * math.cos(2 * gamma) - 0.040849 * math.sin(2 * gamma))
    decl = (0.006918 - 0.399912 * math.cos(gamma) + 0.070257 * math.sin(gamma)
            - 0.006758 * math.cos(2 * gamma) + 0.000907 * math.sin(2 * gamma)
            - 0.002697 * math.cos(3 * gamma) + 0.00148 * math.sin(3 * gamma))
    tst = (hour * 60.0 + eqtime + 4.0 * lon) % 1440.0
    ha = np.radians(tst / 4.0 - 180.0)
    lat_rad = np.radians(lat)
    cos_zenith = np.clip(np.sin(lat_rad) * math.sin(decl) + np.cos(lat_rad) * math.cos(decl) * np.cos(ha), -1.0, 1.0)
    zenith = np.arccos(cos_zenith)
    elevation = 90.0 - np.degrees(zenith)
    sin_zenith = np.sin(zenith)
    with np.errstate(divide="ignore", invalid="ignore"):
        cos_az = np.clip((math.sin(decl) - np.sin(lat_rad) * cos_zenith) / (np.cos(lat_rad) * sin_zenith), -1.0, 1.0)
    azimuth = np.degrees(np.arccos(cos_az))
    azimuth = np.where(ha > 0, 360.0 - azimuth, azimuth)
    azimuth = np.where(np.abs(sin_zenith) > 1e-4, azimuth, 180.0)
    return np.round(elevation, 2), np.round((azimuth + 180.0) % 360.0, 2)


def pod_rainbow_grid(precip, clouds, rh, sun_elevation, sun_azimuth):
    """Rainbow PoD (0-100, int array). Inputs are arrays of one shape."""
    e = np.asarray(sun_elevation, dtype=np.float64)
    precip, clouds, rh = (np.asarray(a, dtype=np.float64) for a in (precip, clouds, rh))
    angle = np.select([(e >= 10.0) & (e <= 32.0), e < 10.0], [1.0, np.maximum(0.15, e / 10.0)],
                      np.maximum(0.05, (42.0 - e) / 10.0))
    ps = np.select([precip >= 1.0, precip >= 0.1, rh >= 85.0], [1.0, 0.5 + precip / 2.0, 0.25], 0.05)
    cs = np.select([clouds > 92.0, (clouds >= 20.0) & (clouds <= 75.0), clouds < 20.0],
                   [0.05, 1.0, np.maximum(0.1, clouds / 20.0)], np.maximum(0.1, (92.0 - clouds) / 17.0))
    pod = np.clip(np.round(angle * ps * cs * 100.0), 0, 100).astype(int)
    return np.where((e > 0.0) & (e <= 42.0), pod, 0)


def pod_lightning_grid(cape, precip, clouds, t2m=None, t_atm=None):
    """Lightning PoD (0-100, int array). t_atm may hold NaN where it is unknown."""
    cape, precip, clouds = (np.asarray(a, dtype=np.float64) for a in (cape, precip, clouds))
    if t2m is not None and t_atm is not None:
        lapse = np.asarray(t2m, dtype=np.float64) - np.asarray(t_atm, dtype=np.float64)
        low = np.where(np.isnan(lapse), 0.05, np.minimum(0.6, np.maximum(0.05, (lapse - 25.0) / 30.0)))
    else:
        low = np.full_like(cape, 0.05)
    cape_s = np.select([cape >= 2000.0, cape >= 1000.0, cape >= 400.0, cape >= 100.0],
                       [1.0, 0.75 + (cape - 1000.0) / 4000.0, 0.45 + (cape - 400.0) / 2000.0,
                        0.20 + (cape - 100.0) / 1500.0], low)
    ps = np.select([precip >= 5.0, precip >= 1.5, precip >= 0.2],
                   [1.0, 0.6 + (precip - 1.5) / 8.75, 0.25 + (precip - 0.2) / 3.7], 0.05)
    cs = np.select([clouds >= 70.0, clouds >= 40.0], [1.0, (clouds - 40.0) / 30.0], 0.05)
    return np.clip(np.round((0.55 * cape_s + 0.45 * ps) * cs * 100.0), 0, 100).astype(int)
