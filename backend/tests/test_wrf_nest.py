"""The always-on ~2 km nest: layout, namelists, d02 output handling."""
import datetime as dt
import os

import pytest

from wrf import validation
from wrf.namelist_generator import (HIGH_RES_GEOG, generate_namelist_input, generate_namelist_wps,
                                    geog_data_res_for, nest_layout)
from wrf.prepare_run import prepare_run_dir

START = dt.datetime(2026, 11, 16, 0)


def cfg(**over):
    c = dict(start_time=START, end_time=START + dt.timedelta(hours=6), interval_h=3, center_lat=28.61,
             center_lon=77.21, grid_dx_m=6000, e_we=100, e_sn=100, physics_suite="CONUS", nest=True)
    c.update(over)
    return c


@pytest.mark.parametrize("dx,ratio,ndx", [(6000, 3, 2000), (9000, 5, 1800), (12000, 5, 2400)])
def test_nest_is_about_2km_and_valid_for_wrf(dx, ratio, ndx):
    n = nest_layout(dx, 100, 100)
    assert (n["ratio"], n["dx"]) == (ratio, ndx)
    assert (n["e_we"] - 1) % n["ratio"] == 0 and (n["e_sn"] - 1) % n["ratio"] == 0
    span_km = (n["e_we"] - 1) * n["dx"] / 1000
    assert 100 <= span_km <= 140
    # centred: the nest's middle sits on the parent's middle cell (within one cell)
    mid = n["i_parent_start"] + (n["e_we"] - 1) / n["ratio"] / 2
    assert abs(mid - 50.5) <= 1


def test_too_small_parent_is_rejected():
    with pytest.raises(ValueError):
        nest_layout(6000, 30, 30)


def test_nested_namelists_list_both_domains():
    wps = generate_namelist_wps(cfg())
    assert "max_dom = 2" in wps
    assert "e_we              = 100, 61" in wps
    # the nest needs only the initial time from metgrid
    assert "end_date   = '2026-11-16_06:00:00', '2026-11-16_00:00:00'" in wps
    inp = generate_namelist_input(cfg())
    assert "max_dom                             = 2" in inp
    assert "dx                                  = 6000, 2000" in inp
    assert "cu_physics                          = 6, 0" in inp  # explicit convection on the nest
    assert "parent_time_step_ratio              = 1, 3" in inp


def test_single_domain_unchanged_without_nest():
    assert "max_dom = 1" in generate_namelist_wps(cfg(nest=False))


def test_high_res_geog_detected(tmp_path):
    assert geog_data_res_for(str(tmp_path)) == "lowres"
    for d in ("topo_gmted2010_30s", "modis_landuse_20class_30s_with_lakes"):
        os.makedirs(tmp_path / d)
    assert geog_data_res_for(str(tmp_path)) == HIGH_RES_GEOG


def test_prepare_run_nests_by_default(tmp_path):
    run = prepare_run_dir(str(tmp_path / "run"), cfg(nest=None) | {"nest": True}, geog_dir=str(tmp_path))
    with open(os.path.join(run, "namelist.wps")) as f:
        assert "max_dom = 2" in f.read()
    c = cfg()
    del c["nest"]
    run2 = prepare_run_dir(str(tmp_path / "run2"), c, geog_dir=str(tmp_path))
    with open(os.path.join(run2, "namelist.input")) as f:
        assert "max_dom                             = 2" in f.read()


def test_validation_flags_domains_too_small_for_the_nest():
    from wrf import settings
    s = settings.load()
    c = cfg(grid_dx_m=6000, e_we=30, e_sn=30, start_time=dt.datetime.now(dt.timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0))
    c["end_time"] = c["start_time"] + dt.timedelta(hours=6)
    errs = validation.validate(c, s)
    assert any("nest" in e for e in errs)


def test_list_wrfout_by_domain(tmp_path):
    from volume.wrf import list_wrfout
    for name in ("wrfout_d01_2026-11-16_01:00:00", "wrfout_d01_2026-11-16_00:00:00",
                 "wrfout_d02_2026-11-16_00:00:00", "wrfout_d02_2026-11-16_01:00:00"):
        (tmp_path / name).write_bytes(b"")
    d1 = [os.path.basename(f) for f in list_wrfout(str(tmp_path))]
    d2 = [os.path.basename(f) for f in list_wrfout(str(tmp_path), "d02")]
    assert d1 == ["wrfout_d01_2026-11-16_00:00:00", "wrfout_d01_2026-11-16_01:00:00"]
    assert d2 == ["wrfout_d02_2026-11-16_00:00:00", "wrfout_d02_2026-11-16_01:00:00"]
