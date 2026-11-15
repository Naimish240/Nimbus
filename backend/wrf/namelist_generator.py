"""Generate namelist.wps and namelist.input for a single-domain WRF run.

Values that depend on the staged input data are handled like this:

- ``interval_seconds`` comes from ``interval_h`` (spacing of the staged GRIB files).
- ``num_metgrid_levels``, ``num_metgrid_soil_levels`` and ``num_land_cat`` are written as
  placeholders here and replaced by ``run_wrf.sh`` with the values read from the ``met_em``
  file, because only metgrid knows them. A mismatch makes ``real.exe`` abort.
"""
import datetime as dt
from typing import Any, Dict

# Default domain centre: New Delhi.
DEFAULT_LAT = 28.61
DEFAULT_LON = 77.21

# Our own physics presets. They are written out scheme by scheme; WRF's ``physics_suite``
# option is not used, so what is in the namelist is exactly what runs.
PHYSICS_PRESETS: Dict[str, Dict[str, int]] = {
    # Thompson MP, Tiedtke cumulus, RRTMG, MYJ PBL / Eta sfclay, Noah LSM (the WRF "CONUS" suite).
    'CONUS': dict(mp_physics=8, cu_physics=6, ra_lw_physics=4, ra_sw_physics=4,
                  bl_pbl_physics=2, sf_sfclay_physics=2, sf_surface_physics=2),
    # WSM6, new Tiedtke, RRTMG, YSU PBL / revised MM5 sfclay, Noah LSM (the WRF "tropical" suite).
    'tropical': dict(mp_physics=6, cu_physics=16, ra_lw_physics=4, ra_sw_physics=4,
                     bl_pbl_physics=1, sf_sfclay_physics=1, sf_surface_physics=2),
}

# Below this grid spacing convection is resolved explicitly and cumulus must be off.
CU_OFF_BELOW_DX_M = 4000


def choose_projection(lat: float) -> Dict[str, Any]:
    """Map projection by latitude: Mercator in the tropics, Lambert at mid-latitudes, polar near the poles."""
    if abs(lat) < 15:
        return dict(map_proj='mercator', truelat1=lat, truelat2=0.0)
    if abs(lat) < 70:
        # A tangent cone at the domain centre keeps map-scale factors close to 1 over a small domain.
        return dict(map_proj='lambert', truelat1=lat, truelat2=lat)
    return dict(map_proj='polar', truelat1=lat, truelat2=0.0)


def _common(config: Dict[str, Any]) -> Dict[str, Any]:
    start: dt.datetime = config['start_time']
    end: dt.datetime = config['end_time']
    if end <= start:
        raise ValueError('end_time must be after start_time')
    interval_h = int(config.get('interval_h', 3))
    total_s = int((end - start).total_seconds())
    if total_s % (interval_h * 3600):
        raise ValueError('run length must be a whole number of input intervals')
    dx = int(config.get('grid_dx_m', 9000))
    return dict(start=start, end=end, interval_s=interval_h * 3600, total_s=total_s, dx=dx,
                e_we=int(config.get('e_we', 100)), e_sn=int(config.get('e_sn', 100)),
                lat=float(config.get('center_lat', DEFAULT_LAT)),
                lon=float(config.get('center_lon', DEFAULT_LON)))


def generate_namelist_wps(config: Dict[str, Any]) -> str:
    c = _common(config)
    proj = choose_projection(c['lat'])
    geog_path = config.get('wps_geog_path', '/home/wrfuser/terrestrial_data/WPS_GEOG_LOW_RES/')
    geog_res = config.get('geog_data_res', 'lowres')
    fmt = '%Y-%m-%d_%H:%M:%S'

    return f"""&share
 wrf_core = 'ARW',
 max_dom = 1,
 start_date = '{c['start'].strftime(fmt)}',
 end_date   = '{c['end'].strftime(fmt)}',
 interval_seconds = {c['interval_s']},
 io_form_geogrid = 2,
/

&geogrid
 parent_id         = 1,
 parent_grid_ratio = 1,
 i_parent_start    = 1,
 j_parent_start    = 1,
 e_we              = {c['e_we']},
 e_sn              = {c['e_sn']},
 geog_data_res     = '{geog_res}',
 dx = {c['dx']},
 dy = {c['dx']},
 map_proj  = '{proj['map_proj']}',
 ref_lat   = {c['lat']},
 ref_lon   = {c['lon']},
 truelat1  = {proj['truelat1']},
 truelat2  = {proj['truelat2']},
 stand_lon = {c['lon']},
 geog_data_path = '{geog_path}',
/

&ungrib
 out_format = 'WPS',
 prefix = 'FILE',
/

&metgrid
 fg_name = 'FILE',
 io_form_metgrid = 2,
/
"""


def generate_namelist_input(config: Dict[str, Any]) -> str:
    c = _common(config)
    start, end, dx = c['start'], c['end'], c['dx']

    # 6 x dx[km] is the usual ceiling; 5 x leaves margin over steep terrain (the Himalaya is
    # inside a Delhi domain's boundary zone).
    time_step = max(1, int(5 * dx / 1000))

    preset = config.get('physics_suite', 'CONUS')
    if preset not in PHYSICS_PRESETS:
        raise ValueError(f"unknown physics_suite {preset!r}; choose from {sorted(PHYSICS_PRESETS)}")
    phys = dict(PHYSICS_PRESETS[preset])
    if dx < CU_OFF_BELOW_DX_M:
        phys['cu_physics'] = 0

    run_h, run_rem = divmod(c['total_s'], 3600)
    run_m, run_s = divmod(run_rem, 60)

    return f"""&time_control
 run_days                            = 0,
 run_hours                           = {run_h},
 run_minutes                         = {run_m},
 run_seconds                         = {run_s},
 start_year                          = {start.year},
 start_month                         = {start.month},
 start_day                           = {start.day},
 start_hour                          = {start.hour},
 end_year                            = {end.year},
 end_month                           = {end.month},
 end_day                             = {end.day},
 end_hour                            = {end.hour},
 interval_seconds                    = {c['interval_s']},
 input_from_file                     = .true.,
 history_interval                    = 60,
 frames_per_outfile                  = 1,
 restart                             = .false.,
 restart_interval                    = 100000,
 io_form_history                     = 2,
 io_form_restart                     = 2,
 io_form_input                       = 2,
 io_form_boundary                    = 2,
/

&domains
 time_step                           = {time_step},
 time_step_fract_num                 = 0,
 time_step_fract_den                 = 1,
 max_dom                             = 1,
 e_we                                = {c['e_we']},
 e_sn                                = {c['e_sn']},
 e_vert                              = {int(config.get('e_vert', 35))},
 p_top_requested                     = 5000,
 num_metgrid_levels                  = @NUM_METGRID_LEVELS@,
 num_metgrid_soil_levels             = @NUM_METGRID_SOIL_LEVELS@,
 dx                                  = {dx},
 dy                                  = {dx},
 grid_id                             = 1,
 parent_id                           = 0,
 i_parent_start                      = 1,
 j_parent_start                      = 1,
 parent_grid_ratio                   = 1,
 parent_time_step_ratio              = 1,
 feedback                            = 1,
 smooth_option                       = 0,
/

&physics
 mp_physics                          = {phys['mp_physics']},
 cu_physics                          = {phys['cu_physics']},
 ra_lw_physics                       = {phys['ra_lw_physics']},
 ra_sw_physics                       = {phys['ra_sw_physics']},
 bl_pbl_physics                      = {phys['bl_pbl_physics']},
 sf_sfclay_physics                   = {phys['sf_sfclay_physics']},
 sf_surface_physics                  = {phys['sf_surface_physics']},
 radt                                = {max(1, round(dx / 1000))},
 bldt                                = 0,
 cudt                                = 0,
 icloud                              = 1,
 num_land_cat                        = @NUM_LAND_CAT@,
 sf_urban_physics                    = 0,
 do_radar_ref                        = 1,
/

&fdda
/

&dynamics
 hybrid_opt                          = 2,
 w_damping                           = 1,
 diff_opt                            = 1,
 km_opt                              = 4,
 diff_6th_opt                        = 0,
 diff_6th_factor                     = 0.12,
 base_temp                           = 290.,
 damp_opt                            = 3,
 zdamp                               = 5000.,
 dampcoef                            = 0.2,
 khdif                               = 0,
 kvdif                               = 0,
 non_hydrostatic                     = .true.,
 moist_adv_opt                       = 1,
 scalar_adv_opt                      = 1,
 gwd_opt                             = 1,
/

&bdy_control
 spec_bdy_width                      = 5,
 specified                           = .true.,
/

&grib2
/

&namelist_quilt
 nio_tasks_per_group = 0,
 nio_groups = 1,
/
"""
