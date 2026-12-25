"""Generate namelist.wps and namelist.input for a WRF run of 1-3 nested domains.

Two ways to describe the domains (``domains_for``):

- **Target spacing** (``config['target_dx_m']``, new runs): the owner picks the grid they want
  (TARGET_DX_CHOICES_M) and its area; ``domain_chain`` adds coarser domains, each 3x coarser and
  3x wider, until the outermost is >= 9 km, so every step from GFS/IFS (~25 km) down is <= 3x.
  Every level has the same number of points; each child is centred, with margins as wide as itself.
- **Legacy** (runs made before 2026-11-17): a parent (``grid_dx_m``, ``e_we``, ``e_sn``) and, with
  ``config['nest']``, one centred ~2 km nest (``nest_layout``).

Values that depend on the staged input data are handled like this:

- ``interval_seconds`` comes from ``interval_h`` (spacing of the staged GRIB files).
- ``history_interval`` comes from ``output_minutes`` (WRF_OUTPUT_MINUTES).
- ``num_metgrid_levels``, ``num_metgrid_soil_levels`` and ``num_land_cat`` are written as
  placeholders here and replaced by ``run_wrf.sh`` with the values read from the ``met_em``
  file, because only metgrid knows them. A mismatch makes ``real.exe`` abort.
"""
import datetime as dt
import math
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


def _per(values) -> str:
    """Per-domain namelist values, outermost first."""
    return ", ".join(str(v) for v in values)


# ── Target-spacing domain chains (owner, 2026-11-17) ─────────────────────────────────────────
# The finest grid the owner can ask for. 1 km was left out on purpose: the PBL is in the
# turbulence "grey zone" there, and the 30" terrain/land-use data is ~1 km itself.
TARGET_DX_CHOICES_M = [1500, 2000, 3000, 4000, 5000, 6000, 9000, 12000, 18000, 27000]
CHAIN_RATIO = 3
OUTER_MIN_DX_M = 9000      # outermost domain at least this coarse: GFS/IFS (~25 km) -> outer <= 3x
MAX_DOMAINS = 3
MIN_POINTS = 31            # per side; with a 3x chain each child then has >= 10 parent cells of margin


def chain_dx(target_dx_m: int) -> list:
    """Grid spacings, outermost first: target x3, x3 ... until >= OUTER_MIN_DX_M (max 3 levels)."""
    dxs = [int(target_dx_m)]
    while dxs[0] < OUTER_MIN_DX_M and len(dxs) < MAX_DOMAINS:
        dxs.insert(0, dxs[0] * CHAIN_RATIO)
    return dxs


def chain_points(target_dx_m: int, size_km: float) -> int:
    """Points per side for every level: the target area at the target spacing, rounded so that
    (n - 1) is a multiple of the ratio (WRF's rule for a nest's size)."""
    cells = max(MIN_POINTS - 1, round(size_km * 1000 / target_dx_m))
    cells = int(math.ceil(cells / CHAIN_RATIO) * CHAIN_RATIO)
    return cells + 1


def domain_chain(target_dx_m: int, size_km: float) -> list:
    """Domains outermost first: {dx, e_we, e_sn, parent_id, ratio, i_parent_start, j_parent_start,
    size_km}. Each child spans the middle third of its parent."""
    n = chain_points(target_dx_m, size_km)
    third = (n - 1) // CHAIN_RATIO
    out = []
    for k, dx in enumerate(chain_dx(target_dx_m)):
        out.append(dict(dx=dx, e_we=n, e_sn=n, parent_id=k, ratio=1 if k == 0 else CHAIN_RATIO,
                        i_parent_start=1 if k == 0 else third + 1, j_parent_start=1 if k == 0 else third + 1,
                        size_km=round((n - 1) * dx / 1000, 1)))
    return out


def chain_config(target_dx_m: int, size_km: float) -> Dict[str, Any]:
    """Run-config fields for a target-spacing run. grid_dx_m/e_we/e_sn describe the OUTERMOST
    domain, which is what the input area, validation and estimates are based on."""
    doms = domain_chain(target_dx_m, size_km)
    return dict(target_dx_m=int(target_dx_m), target_size_km=float(size_km),
                grid_dx_m=doms[0]['dx'], e_we=doms[0]['e_we'], e_sn=doms[0]['e_sn'], nest=len(doms) > 1)


def domains_for(config: Dict[str, Any]) -> list:
    """The run's domains, outermost first (target-spacing or legacy description)."""
    if config.get('target_dx_m'):
        return domain_chain(int(config['target_dx_m']), float(config.get('target_size_km') or 120))
    dx = int(config.get('grid_dx_m', 9000))
    we, sn = int(config.get('e_we', 100)), int(config.get('e_sn', 100))
    doms = [dict(dx=dx, e_we=we, e_sn=sn, parent_id=0, ratio=1, i_parent_start=1, j_parent_start=1,
                 size_km=round((we - 1) * dx / 1000, 1))]
    if config.get('nest'):
        n = nest_layout(dx, we, sn)
        doms.append(dict(dx=n['dx'], e_we=n['e_we'], e_sn=n['e_sn'], parent_id=1, ratio=n['ratio'],
                         i_parent_start=n['i_parent_start'], j_parent_start=n['j_parent_start'],
                         size_km=round((n['e_we'] - 1) * n['dx'] / 1000, 1)))
    return doms


# Minutes between WRF output times. Each divides an hour, so every full hour is an output time and
# lines up with GFS.
OUTPUT_MINUTES_CHOICES = (15, 30, 60)
DEFAULT_OUTPUT_MINUTES = 15


def time_step_s(dx_m: int, output_min: int = DEFAULT_OUTPUT_MINUTES) -> int:
    """Outer time step (s): the largest one up to 5 x dx[km] that divides the output interval.
    WRF writes at the first step at or after each output time, so any other step gives late and
    uneven valid times (135 s at 27 km: 00:31:30 instead of 00:30).

    6 x dx[km] is the usual ceiling; 5 x leaves margin over steep terrain (the Himalaya is
    inside a Delhi domain's boundary zone)."""
    interval = output_min * 60
    step = max(1, int(5 * dx_m / 1000))
    while interval % step:
        step -= 1
    return step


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
    doms = domains_for(config)
    return dict(start=start, end=end, interval_s=interval_h * 3600, total_s=total_s, dx=doms[0]['dx'],
                e_we=doms[0]['e_we'], e_sn=doms[0]['e_sn'], doms=doms,
                lat=float(config.get('center_lat', DEFAULT_LAT)),
                lon=float(config.get('center_lon', DEFAULT_LON)))


def generate_namelist_wps(config: Dict[str, Any]) -> str:
    c = _common(config)
    proj = choose_projection(c['lat'], config.get('projection', 'auto'))
    geog_path = config.get('wps_geog_path', '/home/wrfuser/terrestrial_data/WPS_GEOG_LOW_RES/')
    geog_res = config.get('geog_data_res', 'lowres')
    fmt = '%Y-%m-%d_%H:%M:%S'
    doms = c['doms']
    nd = len(doms)
    start_s, end_s = c['start'].strftime(fmt), c['end'].strftime(fmt)
    # Nests only need the initial time; their boundaries come from their parent.
    dates = f"""start_date = {_per([f"'{start_s}'"] * nd)},
 end_date   = {_per([f"'{end_s}'"] + [f"'{start_s}'"] * (nd - 1))},"""
    grid = f"""parent_id         = {_per([1] + [d['parent_id'] for d in doms[1:]])},
 parent_grid_ratio = {_per([d['ratio'] for d in doms])},
 i_parent_start    = {_per([d['i_parent_start'] for d in doms])},
 j_parent_start    = {_per([d['j_parent_start'] for d in doms])},
 e_we              = {_per([d['e_we'] for d in doms])},
 e_sn              = {_per([d['e_sn'] for d in doms])},
 geog_data_res     = {_per([f"'{geog_res}'"] * nd)},"""

    return f"""&share
 wrf_core = 'ARW',
 max_dom = {nd},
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

    output_min = int(config.get('output_minutes') or DEFAULT_OUTPUT_MINUTES)
    if output_min not in OUTPUT_MINUTES_CHOICES:
        raise ValueError(f'output_minutes must be one of {OUTPUT_MINUTES_CHOICES}')
    time_step = time_step_s(dx, output_min)

    preset = config.get('physics_suite', 'CONUS')
    if preset not in PHYSICS_PRESETS:
        raise ValueError(f"unknown physics_suite {preset!r}; choose from {sorted(PHYSICS_PRESETS)}")
    phys = dict(PHYSICS_PRESETS[preset])
    doms = c['doms']
    nd = len(doms)
    # Per-domain values: every domain repeats the outer one's, except where noted.
    rep = lambda v: _per([v] * nd)  # noqa: E731
    # Cumulus only where the grid is too coarse to resolve convection.
    cu = _per([phys['cu_physics'] if d['dx'] >= CU_OFF_BELOW_DX_M else 0 for d in doms])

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
 history_interval                    = {rep(output_min)},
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
 max_dom                             = {nd},
 e_we                                = {_per([d['e_we'] for d in doms])},
 e_sn                                = {_per([d['e_sn'] for d in doms])},
 e_vert                              = {rep(int(config.get('e_vert', 35)))},
 p_top_requested                     = 5000,
 num_metgrid_levels                  = @NUM_METGRID_LEVELS@,
 num_metgrid_soil_levels             = @NUM_METGRID_SOIL_LEVELS@,
 dx                                  = {_per([d['dx'] for d in doms])},
 dy                                  = {_per([d['dx'] for d in doms])},
 grid_id                             = {_per(range(1, nd + 1))},
 parent_id                           = {_per([d['parent_id'] for d in doms])},
 i_parent_start                      = {_per([d['i_parent_start'] for d in doms])},
 j_parent_start                      = {_per([d['j_parent_start'] for d in doms])},
 parent_grid_ratio                   = {_per([d['ratio'] for d in doms])},
 parent_time_step_ratio              = {_per([d['ratio'] for d in doms])},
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
