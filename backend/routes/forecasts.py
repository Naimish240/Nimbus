import datetime
import math
import threading
from collections import OrderedDict

import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database.database import get_db

from utils import forecast_files as ff
from utils.pod import (  # noqa: F401  (scalar versions are used by the profile route)
    calc_solar_position, calc_pod_rainbow, calc_pod_lightning,
    solar_position_grid, pod_rainbow_grid, pod_lightning_grid,
)

router = APIRouter(prefix="/forecasts", tags=["forecasts"])

DATA_DIR = ff.DATA_DIR


def _hour_diff_resolve(model: str, target_dt: float):
    """(base_dt, hour, grib_path, valid_dt) for the file nearest to the requested time (404 if none)."""
    cycle, hour, path = ff.resolve(model, datetime.datetime.fromtimestamp(target_dt, tz=datetime.timezone.utc))
    return cycle.init, hour, path, cycle.valid_time(hour)

@router.get("/")
async def list_forecasts(db: Session = Depends(get_db)):
    """
    Retrieve the forecast sources that have data on disk, with the cycle each one is serving.
    """
    res = []
    for source in ff.SOURCES:
        cycle = ff.latest_cycle(source)
        if cycle is None or not cycle.files:
            continue
        res.append({
            "model": source,
            "region": "global",
            "init_time": ff.iso(cycle.init),
            "complete": cycle.complete,
            "hours": cycle.hours,
        })
    return res


@router.get("/{model}/times")
async def get_forecast_times(model: str):
    """
    The cycle served for this source and the valid times available in it. `complete` is false
    while the newest cycle is still downloading (the API then serves what is on disk).
    `volume_valid_times` lists the times that have 3D data (every GFS and IFS hour; see /volume/{source}).
    """
    source = ff.validate_source(model)
    cycle = ff.latest_cycle(source)
    if cycle is None or not cycle.files:
        raise HTTPException(status_code=404, detail="No forecast data available")
    # GFS has 3D data for every hour anywhere: outside the pre-downloaded region the volume API
    # fetches the box it needs from NOMADS (see routes/volume.py).
    # IFS: every downloaded hour too (global files; clouds estimated, see volume/ifs.py).
    vol_times = [ff.iso(cycle.valid_time(h)) for h in cycle.hours]
    return {
        "model": source,
        "init_time": ff.iso(cycle.init),
        "complete": cycle.complete,
        "valid_times": [ff.iso(cycle.valid_time(h)) for h in cycle.hours],
        "volume_valid_times": vol_times,
    }


@router.get("/{model}/profile")
async def get_location_profile(model: str, lat: float, lon: float, target_time: str = None, db: Session = Depends(get_db)):
    """
    Retrieve full vertical sounding profile (soil depths up to high atmosphere) for a specific lat/lon.
    """
    try:
        ff.validate_source(model)
        target_dt = ff.parse_time(target_time).timestamp()
        base_dt, hour_diff, grib_path, valid_dt = _hour_diff_resolve(model, target_dt)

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
                    elif 'd2m' in ds:  # IFS has dewpoint, not relative humidity
                        val_td = ds['d2m'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                        if not np.isnan(val_td) and 't2m' in surface:
                            surface['rh'] = round(float(_rh_from_dewpoint(surface['t2m'] + 273.15, float(val_td))), 1)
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
                        if 'gh' in ds:
                            try:
                                val = ds['gh'].sel(latitude=lat, longitude=norm_lon, isobaricInhPa=p, method='nearest').values
                                if not np.isnan(val): isobaric_data[p_val]['gh'] = float(val)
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

            # 5. Precipitation rate: GFS `prate`, IFS `tprate` (kg m-2 s-1; the instant field wins over the average)
            pname = 'prate' if 'prate' in ds else 'tprate' if 'tprate' in ds else None
            if pname and not (ds[pname].attrs.get('GRIB_stepType') == 'avg' and 'precip' in surface):
                try:
                    try:
                        val = ds[pname].interp(latitude=lat, longitude=norm_lon, method='linear').values
                    except:
                        val = ds[pname].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(val):
                        surface['precip'] = round(float(val) * 3600, 2)
                except Exception:
                    pass

            # 6. Total cloud cover (single level; GFS also has per-level tcc on pressure levels)
            if 'tcc' in ds and 'isobaricInhPa' not in ds['tcc'].dims and not (
                    ds['tcc'].attrs.get('GRIB_stepType') == 'avg' and 'clouds' in surface):
                try:
                    try:
                        val = ds['tcc'].interp(latitude=lat, longitude=norm_lon, method='linear').values
                    except:
                        val = ds['tcc'].sel(latitude=lat, longitude=norm_lon, method='nearest').values
                    if not np.isnan(val):
                        scale = 100.0 if '0 - 1' in ds['tcc'].attrs.get('GRIB_units', '') else 1.0  # IFS: fraction
                        surface['clouds'] = round(float(val) * scale, 1)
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
            cname = 'cape' if 'cape' in ds else 'mucape' if 'mucape' in ds else None
            if cname:
                try:
                    val = ds[cname].sel(latitude=lat, longitude=norm_lon, method='nearest').values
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

            if 'gh' in data:
                alt_km = round(data['gh'] / 1000.0, 2)  # real geopotential height from the file
            else:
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
            "init_time": ff.iso(base_dt),
            "valid_time": ff.iso(valid_dt),
            "nearest_grid": nearest_grid,
            "surface": surface,
            "pod": pod_data,
            "sounding": sounding_points
        }
    except HTTPException:
        raise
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

# --- Gridded forecast (2D map and 3D view) -------------------------------------------------

WIND_LEVELS_HPA = [850, 500, 300, 200]
_GRID_CACHE: "OrderedDict" = OrderedDict()
_GRID_CACHE_MAX = 32
_grid_lock = threading.Lock()


def _find(dss, names, coord=None, level=None, step="instant", dim=None):
    """First variable called one of ``names`` whose vertical coordinate is ``coord`` (any one of
    them if a tuple) and, for heightAboveGround, equal to ``level``. ``dim`` requires that the
    coordinate is a dimension, i.e. the variable has several levels."""
    coords = (coord,) if isinstance(coord, str) else coord
    for name in names:
        for ds in dss:
            if name not in ds:
                continue
            da = ds[name]
            if da.attrs.get("GRIB_stepType") not in (None, step):
                continue
            if coords is not None:
                have = [c for c in coords if c in da.coords]
                if not have:
                    continue
                if dim is not None and dim not in da.dims:
                    continue
                if level is not None and not np.isclose(float(da[have[0]].values.max()), level):
                    continue
            elif dim is None and any(d in da.dims for d in ("isobaricInhPa", "depthBelowLandLayer")):
                continue
            return da
    return None


def _slice(da, lat_slice, lon_slice, **sel):
    """2D numpy array (float, NaN for missing) from a variable, first soil layer if it has several."""
    if da is None:
        return None
    if sel:
        da = da.sel(**sel)
    if "depthBelowLandLayer" in da.dims:
        da = da.isel(depthBelowLandLayer=0)
    return da.isel(latitude=lat_slice, longitude=lon_slice).values.astype(np.float64)


def _surface_precip_mmh(dss, lat_slice, lon_slice):
    """Precipitation rate in mm/h from GFS `prate` or IFS `tprate` (both kg m-2 s-1)."""
    for step in ("instant", "avg"):
        da = _find(dss, ("prate", "tprate"), coord="surface", step=step)
        if da is not None:
            return _slice(da, lat_slice, lon_slice) * 3600.0
    return None


def _rh_from_dewpoint(t_k, td_k):
    """Relative humidity (%) from 2 m temperature and dewpoint in K (Magnus formula)."""
    t, td = t_k - 273.15, td_k - 273.15
    es = lambda x: np.exp(17.625 * x / (243.04 + x))  # noqa: E731
    return np.clip(100.0 * es(td) / es(t), 0.0, 100.0)


@router.get("/{model}/{region}")
def get_forecast_grid(model: str, region: str, target_time: str = None, min_lat: float = None, max_lat: float = None, min_lon: float = None, max_lon: float = None, zoom: int = None, wind_level: int = None, db: Session = Depends(get_db)):
    """
    Gridded surface fields (plus 500 hPa temperature and four wind levels) for the nearest
    available valid time. `init_time` and `valid_time` say which cycle and hour were served.
    """
    try:
        source = ff.validate_source(model)
        cycle, hour, grib_path = ff.resolve(source, ff.parse_time(target_time))
        base_dt, valid_dt = cycle.init, cycle.valid_time(hour)

        step = 32  # Default for global overview
        if zoom is not None:
            if zoom >= 8: step = 1
            elif zoom == 7: step = 2
            elif zoom == 6: step = 4
            elif zoom == 5: step = 8
            elif zoom == 4: step = 16
            else: step = 32

        key = (grib_path, step, min_lat, max_lat, min_lon, max_lon, wind_level)
        with _grid_lock:
            hit = _GRID_CACHE.get(key)
            if hit is not None:
                _GRID_CACHE.move_to_end(key)
                return hit

        import cfgrib
        # One pass over the file for every variable (the index written at download time makes
        # this fast), instead of one open per variable.
        dss = cfgrib.open_datasets(grib_path)
        try:
            ds_2m = _find(dss, ("t2m",), coord="heightAboveGround", level=2)
            if ds_2m is None:
                raise HTTPException(status_code=500, detail="2 m temperature missing from forecast file")
            lats_full = ds_2m["latitude"].values
            lons_full = ds_2m["longitude"].values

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
            lats = lats_full[lat_slice]
            lons = lons_full[lon_slice]

            def surf(names, **kw):
                return _slice(_find(dss, names, **kw), lat_slice, lon_slice)

            t2m = _slice(ds_2m, lat_slice, lon_slice)
            r2 = surf(("r2",), coord="heightAboveGround", level=2)
            if r2 is None:
                td = surf(("d2m",), coord="heightAboveGround", level=2)
                r2 = _rh_from_dewpoint(t2m, td) if td is not None else None

            # Surface wind, or upper-air wind for the 2D map's wind_level selection
            u_ml = _find(dss, ("u",), coord="isobaricInhPa", dim="isobaricInhPa")
            v_ml = _find(dss, ("v",), coord="isobaricInhPa", dim="isobaricInhPa")
            u10 = v10 = None
            if wind_level is not None and wind_level > 0 and u_ml is not None and v_ml is not None:
                u10 = _slice(u_ml, lat_slice, lon_slice, isobaricInhPa=wind_level, method="nearest")
                v10 = _slice(v_ml, lat_slice, lon_slice, isobaricInhPa=wind_level, method="nearest")
            if u10 is None:
                u10 = surf(("u10",), coord="heightAboveGround", level=10)
                v10 = surf(("v10",), coord="heightAboveGround", level=10)

            precip = _surface_precip_mmh(dss, lat_slice, lon_slice)
            t500 = None
            t_iso = _find(dss, ("t",), coord="isobaricInhPa", dim="isobaricInhPa")
            if t_iso is not None and 500 in t_iso["isobaricInhPa"].values:
                t500 = _slice(t_iso, lat_slice, lon_slice, isobaricInhPa=500)  # K, upper air
            t_soil = surf(("st", "stl1"), coord="depthBelowLandLayer")
            tcc_da = _find(dss, ("tcc",))  # single-level; IFS names no vertical coordinate for it
            tcc = _slice(tcc_da, lat_slice, lon_slice)
            if tcc is not None and "0 - 1" in tcc_da.attrs.get("GRIB_units", ""):
                tcc = tcc * 100.0  # IFS gives a fraction, GFS a percentage
            cape = surf(("cape", "mucape"))  # GFS surface-based, IFS most-unstable
            vis = surf(("vis",), coord="surface")
            land = surf(("lsm", "land"), coord="surface")

            wind_level_grids = []
            if u_ml is not None and v_ml is not None:
                for hpa in WIND_LEVELS_HPA:
                    u_lv = _slice(u_ml, lat_slice, lon_slice, isobaricInhPa=hpa, method="nearest")
                    v_lv = _slice(v_ml, lat_slice, lon_slice, isobaricInhPa=hpa, method="nearest")
                    wind_level_grids.append({
                        "hpa": hpa,
                        "u": np.nan_to_num(u_lv).tolist(),
                        "v": np.nan_to_num(v_lv).tolist(),
                    })
        finally:
            for ds in dss:
                ds.close()

        shape = t2m.shape
        nan = np.full(shape, np.nan)
        orn = lambda a, d=np.nan: np.full(shape, d) if a is None else a  # noqa: E731  (None -> array of d)
        u10, v10 = np.nan_to_num(orn(u10, 0.0)), np.nan_to_num(orn(v10, 0.0))
        rh = np.where(np.isnan(orn(r2)), 50.0, orn(r2))
        precip = np.nan_to_num(orn(precip, 0.0))
        clouds = np.nan_to_num(orn(tcc, 0.0))
        t_atm = orn(t500) - 273.15 if t500 is not None else nan
        t_soil = orn(t_soil) - 273.15 if t_soil is not None else nan
        cape = np.nan_to_num(orn(cape, 0.0))
        land = orn(land)
        is_land = np.where(np.isnan(land), ~np.isnan(t_soil), land > 0.5)
        is_ocean = ~is_land
        temp_c = t2m - 273.15

        if vis is not None:
            vis_km = np.where(np.isnan(vis), np.nan, vis / 1000.0)
        else:
            vis_km = nan
        derived_vis = 20.0 * (1.0 - clouds / 100.0) ** 2 * np.maximum(0.4, 1.0 - rh / 120.0)
        visibility_km = np.where(np.isnan(vis_km), derived_vis, vis_km)

        thunder = np.where(cape > 0, cape >= 500.0, (precip > 3.0) & ~np.isnan(t_atm) & (t_atm < -10.0))

        lat2d, lon2d = np.meshgrid(lats, lons, indexing="ij")
        s_elev, as_az = solar_position_grid(lat2d, lon2d, valid_dt)
        p_r, c_r, rh_r = np.round(precip, 2), np.round(clouds, 1), np.round(rh, 1)
        pod_rain = pod_rainbow_grid(p_r, c_r, rh_r, s_elev, as_az)
        pod_ltng = pod_lightning_grid(cape, p_r, c_r, np.round(temp_c, 1), t_atm)

        data_points = []
        for i, j in np.argwhere(~np.isnan(temp_c)):
            data_points.append({
                "lat": float(lats[i]),
                "lon": float(lons[j]),
                "t2m": round(float(temp_c[i, j]), 1),
                "u10": float(u10[i, j]),
                "v10": float(v10[i, j]),
                "rh": round(float(rh[i, j]), 1),
                "precip": round(float(precip[i, j]), 2),
                "clouds": round(float(clouds[i, j]), 1),
                "t_atm": None if np.isnan(t_atm[i, j]) else round(float(t_atm[i, j]), 1),
                "t_soil": None if np.isnan(t_soil[i, j]) else round(float(t_soil[i, j]), 1),
                "is_ocean": bool(is_ocean[i, j]),
                "sst": round(float(temp_c[i, j]), 1) if is_ocean[i, j] else None,
                "cape": round(float(cape[i, j]), 1),
                "visibility_km": round(float(visibility_km[i, j]), 1),
                "thunder": bool(thunder[i, j]),
                "pod_lightning": int(pod_ltng[i, j]),
                "pod_rainbow": int(pod_rain[i, j]),
                "antisolar_azimuth": float(as_az[i, j]),
                "sun_elevation": float(s_elev[i, j]),
            })

        result = {
            "model": source,
            "region": "global",
            "init_time": base_dt.isoformat(),
            "valid_time": valid_dt.isoformat(),
            "lats": lats.tolist(),
            "lons": lons.tolist(),
            "wind_levels": wind_level_grids,
            "data": data_points,
        }
        with _grid_lock:
            _GRID_CACHE[key] = result
            while len(_GRID_CACHE) > _GRID_CACHE_MAX:
                _GRID_CACHE.popitem(last=False)
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
