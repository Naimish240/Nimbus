import datetime as dt
from typing import Dict, Any

def generate_namelist_wps(config: Dict[str, Any]) -> str:
    """
    Generate namelist.wps based on configuration parameters.
    """
    start_time: dt.datetime = config['start_time']
    end_time: dt.datetime = config['end_time']
    
    start_date = start_time.strftime('%Y-%m-%d_%H:%M:%S')
    end_date = end_time.strftime('%Y-%m-%d_%H:%M:%S')
    
    center_lat = config.get('center_lat', 40.0)
    center_lon = config.get('center_lon', -100.0)
    
    # Simple setup for 1 domain for now
    e_we = config.get('e_we', 100)
    e_sn = config.get('e_sn', 100)
    dx = config.get('grid_dx_m', 9000)
    dy = dx
    
    wps_geog_path = config.get('wps_geog_path', '/data/WPS_GEOG/')
    
    template = f"""&share
 wrf_core = 'ARW',
 max_dom = 1,
 start_date = '{start_date}',
 end_date   = '{end_date}',
 interval_seconds = 21600,
 io_form_geogrid = 2,
/

&geogrid
 parent_id         = 1,
 parent_grid_ratio = 1,
 i_parent_start    = 1,
 j_parent_start    = 1,
 e_we              = {e_we},
 e_sn              = {e_sn},
 geog_data_res     = 'default',
 dx = {dx},
 dy = {dy},
 map_proj = 'mercator',
 ref_lat   = {center_lat},
 ref_lon   = {center_lon},
 truelat1  = {center_lat - 5},
 truelat2  = {center_lat + 5},
 stand_lon = {center_lon},
 geog_data_path = '{wps_geog_path}',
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
    return template


def generate_namelist_input(config: Dict[str, Any]) -> str:
    """
    Generate namelist.input based on configuration parameters.
    """
    start_time: dt.datetime = config['start_time']
    end_time: dt.datetime = config['end_time']
    
    run_days = (end_time - start_time).days
    run_hours = (end_time - start_time).seconds // 3600
    
    e_we = config.get('e_we', 100)
    e_sn = config.get('e_sn', 100)
    dx = config.get('grid_dx_m', 9000)
    dy = dx
    
    # Very basic default time step
    time_step = int(dx / 1000 * 6)
    
    # Map physics suite string to WRF namelist options
    # We will use 'tropical' or 'CONUS' as simple examples
    physics_suite = config.get('physics_suite', 'CONUS')
    
    # These are defaults for CONUS
    mp_physics = 8
    cu_physics = 6
    ra_lw_physics = 4
    ra_sw_physics = 4
    bl_pbl_physics = 2
    sf_sfclay_physics = 2
    sf_surface_physics = 2
    
    if physics_suite == 'tropical':
        mp_physics = 6
        cu_physics = 16
        ra_lw_physics = 4
        ra_sw_physics = 4
        bl_pbl_physics = 1
        sf_sfclay_physics = 1
        sf_surface_physics = 2
    
    template = f"""&time_control
 run_days                            = {run_days},
 run_hours                           = {run_hours},
 run_minutes                         = 0,
 run_seconds                         = 0,
 start_year                          = {start_time.year},
 start_month                         = {start_time.month},
 start_day                           = {start_time.day},
 start_hour                          = {start_time.hour},
 end_year                            = {end_time.year},
 end_month                           = {end_time.month},
 end_day                             = {end_time.day},
 end_hour                            = {end_time.hour},
 interval_seconds                    = 21600,
 input_from_file                     = .true.,
 history_interval                    = 60,
 frames_per_outfile                  = 1,
 restart                             = .false.,
 restart_interval                    = 7200,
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
 e_we                                = {e_we},
 e_sn                                = {e_sn},
 e_vert                              = 35,
 p_top_requested                     = 5000,
 num_metgrid_levels                  = 34,
 num_metgrid_soil_levels             = 4,
 dx                                  = {dx},
 dy                                  = {dy},
 grid_id                             = 1,
 parent_id                           = 0,
 i_parent_start                      = 1,
 j_parent_start                      = 1,
 parent_grid_ratio                   = 1,
 parent_time_step_ratio              = 1,
 feedback                            = 1,
 smooth_option                       = 0
/

&physics
 physics_suite                       = '{physics_suite}',
 mp_physics                          = {mp_physics},
 cu_physics                          = {cu_physics},
 ra_lw_physics                       = {ra_lw_physics},
 ra_sw_physics                       = {ra_sw_physics},
 bl_pbl_physics                      = {bl_pbl_physics},
 sf_sfclay_physics                   = {sf_sfclay_physics},
 sf_surface_physics                  = {sf_surface_physics},
 radt                                = 30,
 bldt                                = 0,
 cudt                                = 5,
 icloud                              = 1,
 num_land_cat                        = 21,
 sf_urban_physics                    = 0,
/

&fdda
/

&dynamics
 hybrid_opt                          = 2,
 w_damping                           = 0,
 diff_opt                            = 2,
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
 specified                           = .true.
/

&grib2
/

&namelist_quilt
 nio_tasks_per_group = 0,
 nio_groups = 1,
/
"""
    return template
