"""Generate namelist.wps and namelist.input for a WRF run: one domain, or a parent with one
centred nest (``config['nest']``, see ``nest_layout``).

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

# The nest: about 2 km spacing over about 120 km around the domain centre (owner, 2026-11-15:
# "always run a nested domain at around 2 km over the centre"; 120 km chosen for run time).
NEST_TARGET_DX_M = 2000
NEST_SIZE_M = 120_000
NEST_MARGIN_CELLS = 5  # parent cells kept between the nest and the parent's edge


def nest_layout(parent_dx: int, parent_we: int, parent_sn: int,
                target_dx: int = NEST_TARGET_DX_M, size_m: int = NEST_SIZE_M) -> Dict[str, int]:
    """A nest centred in the parent. The ratio is the odd number (3 or 5) that brings the nest
    closest to target_dx; the nest's points per side satisfy WRF's (e - 1) % ratio == 0."""
    ratio = min((3, 5), key=lambda r: abs(parent_dx / r - target_dx))
    dx = parent_dx // ratio
    cells = max(2, round(size_m / parent_dx))  # parent cells the nest spans per side
    we = sn = cells * ratio + 1
    span = cells  # in parent cells
    i0 = (parent_we - 1 - span) // 2 + 1  # 1-based parent index of the nest's lower-left corner
    j0 = (parent_sn - 1 - span) // 2 + 1
    # At least NEST_MARGIN_CELLS parent cells on every side (WRF's boundary zone is 5 cells).
    margins = (i0 - 1, j0 - 1, (parent_we - 1) - (i0 - 1 + span), (parent_sn - 1) - (j0 - 1 + span))
    if min(margins) < NEST_MARGIN_CELLS:
        raise ValueError('the parent domain is too small for a 120 km nest')
    return dict(ratio=ratio, dx=dx, e_we=we, e_sn=sn, i_parent_start=i0, j_parent_start=j0)


HIGH_RES_GEOG = 'gmted2010_30s+modis_30s_lake+lowres'
HIGH_RES_DIRS = ('topo_gmted2010_30s', 'modis_landuse_20class_30s_with_lakes')


def geog_data_res_for(geog_dir: str) -> str:
    """30-arc-second terrain and land use when they are installed next to the low-res set (they
    matter at the nest's 2 km), the low-res mandatory set otherwise."""
    import os

    if all(os.path.isdir(os.path.join(geog_dir, d)) for d in HIGH_RES_DIRS):
        return HIGH_RES_GEOG
    return 'lowres'


def _pair(a: Any, b: Any = None) -> str:
    """One value for a single domain, 'a, b' for a parent and its nest."""
    return f"{a}" if b is None else f"{a}, {b}"


PROJECTIONS = ("auto", "lambert", "mercator", "polar")


def resolve_projection(lat: float, kind: str = "auto") -> str:
    """Name of the map projection: `kind` itself, or for "auto" the latitude rule."""
    kind = (kind or "auto").lower()
    if kind != "auto":
        return kind
    if abs(lat) < 15:
        return "mercator"
    return "lambert" if abs(lat) < 70 else "polar"


def choose_projection(lat: float, kind: str = "auto") -> Dict[str, Any]:
    """Map projection settings. "auto": Mercator in the tropics, Lambert at mid-latitudes, polar
    near the poles; or the explicitly requested one (validation limits where each is allowed)."""
    name = resolve_projection(lat, kind)
    if name == "mercator":
        return dict(map_proj='mercator', truelat1=lat, truelat2=0.0)
    if name == "lambert":
        # A tangent cone at the domain centre keeps map-scale factors close to 1 over a small domain.
        return dict(map_proj='lambert', truelat1=lat, truelat2=lat)
    if name == "polar":
        return dict(map_proj='polar', truelat1=lat, truelat2=0.0)
    raise ValueError(f"unknown projection {kind!r}")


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
    e_we, e_sn = int(config.get('e_we', 100)), int(config.get('e_sn', 100))
    nest = nest_layout(dx, e_we, e_sn) if config.get('nest') else None
    return dict(start=start, end=end, interval_s=interval_h * 3600, total_s=total_s, dx=dx,
                e_we=e_we, e_sn=e_sn, nest=nest,
                lat=float(config.get('center_lat', DEFAULT_LAT)),
                lon=float(config.get('center_lon', DEFAULT_LON)))


def generate_namelist_wps(config: Dict[str, Any]) -> str:
    c = _common(config)
    proj = choose_projection(c['lat'], config.get('projection', 'auto'))
    geog_path = config.get('wps_geog_path', '/home/wrfuser/terrestrial_data/WPS_GEOG_LOW_RES/')
    geog_res = config.get('geog_data_res', 'lowres')
    fmt = '%Y-%m-%d_%H:%M:%S'
    n = c['nest']
    start_s, end_s = c['start'].strftime(fmt), c['end'].strftime(fmt)
    if n is None:
        dates = f"""start_date = '{start_s}',
 end_date   = '{end_s}',"""
        grid = f"""parent_id         = 1,
 parent_grid_ratio = 1,
 i_parent_start    = 1,
 j_parent_start    = 1,
 e_we              = {c['e_we']},
 e_sn              = {c['e_sn']},
 geog_data_res     = '{geog_res}',"""
    else:
        # The nest only needs the initial time; its boundaries come from the parent.
        dates = f"""start_date = '{start_s}', '{start_s}',
 end_date   = '{end_s}', '{start_s}',"""
        grid = f"""parent_id         = 1, 1,
 parent_grid_ratio = 1, {n['ratio']},
 i_parent_start    = 1, {n['i_parent_start']},
 j_parent_start    = 1, {n['j_parent_start']},
 e_we              = {c['e_we']}, {n['e_we']},
 e_sn              = {c['e_sn']}, {n['e_sn']},
 geog_data_res     = '{geog_res}', '{geog_res}',"""

    return f"""&share
 wrf_core = 'ARW',
 max_dom = {1 if n is None else 2},
 {dates}
 interval_seconds = {c['interval_s']},
 io_form_geogrid = 2,
/

&geogrid
 {grid}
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
    n = c['nest']
    two = n is not None
    # Per-domain values: the nest repeats the parent's, except where noted.
    rep = (lambda v: _pair(v, v)) if two else (lambda v: _pair(v))
    cu = _pair(phys['cu_physics'], 0) if two else _pair(phys['cu_physics'])  # explicit convection at ~2 km

    run_h, run_rem = divmod(c['total_s'], 3600)
    run_m, run_s = divmod(run_rem, 60)

    return f"""&time_control
 run_days                            = 0,
 run_hours                           = {run_h},
 run_minutes                         = {run_m},
 run_seconds                         = {run_s},
 start_year                          = {rep(start.year)},
 start_month                         = {rep(start.month)},
 start_day                           = {rep(start.day)},
 start_hour                          = {rep(start.hour)},
 end_year                            = {rep(end.year)},
 end_month                           = {rep(end.month)},
 end_day                             = {rep(end.day)},
 end_hour                            = {rep(end.hour)},
 interval_seconds                    = {c['interval_s']},
 input_from_file                     = {rep('.true.')},
 history_interval                    = {rep(60)},
 frames_per_outfile                  = {rep(1)},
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
 max_dom                             = {2 if two else 1},
 e_we                                = {_pair(c['e_we'], n['e_we']) if two else c['e_we']},
 e_sn                                = {_pair(c['e_sn'], n['e_sn']) if two else c['e_sn']},
 e_vert                              = {rep(int(config.get('e_vert', 35)))},
 p_top_requested                     = 5000,
 num_metgrid_levels                  = @NUM_METGRID_LEVELS@,
 num_metgrid_soil_levels             = @NUM_METGRID_SOIL_LEVELS@,
 dx                                  = {_pair(dx, n['dx']) if two else dx},
 dy                                  = {_pair(dx, n['dx']) if two else dx},
 grid_id                             = {_pair(1, 2) if two else 1},
 parent_id                           = {_pair(0, 1) if two else 0},
 i_parent_start                      = {_pair(1, n['i_parent_start']) if two else 1},
 j_parent_start                      = {_pair(1, n['j_parent_start']) if two else 1},
 parent_grid_ratio                   = {_pair(1, n['ratio']) if two else 1},
 parent_time_step_ratio              = {_pair(1, n['ratio']) if two else 1},
 feedback                            = 1,
 smooth_option                       = 0,
/

&physics
 mp_physics                          = {rep(phys['mp_physics'])},
 cu_physics                          = {cu},
 ra_lw_physics                       = {rep(phys['ra_lw_physics'])},
 ra_sw_physics                       = {rep(phys['ra_sw_physics'])},
 bl_pbl_physics                      = {rep(phys['bl_pbl_physics'])},
 sf_sfclay_physics                   = {rep(phys['sf_sfclay_physics'])},
 sf_surface_physics                  = {rep(phys['sf_surface_physics'])},
 radt                                = {rep(max(1, round(dx / 1000)))},
 bldt                                = {rep(0)},
 cudt                                = {rep(0)},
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
