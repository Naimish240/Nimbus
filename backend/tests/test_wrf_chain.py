"""Target-spacing runs: the owner picks the grid; coarser domains are added around it so each
step from GFS/IFS (~25 km) down is at most 3x."""
import datetime as dt

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from wrf import daily, validation
from wrf import namelist_generator as ng
from wrf import settings as cfg

UTC = dt.timezone.utc


@pytest.mark.parametrize("target, chain", [
    (1500, [13500, 4500, 1500]), (2000, [18000, 6000, 2000]), (3000, [9000, 3000]), (4000, [12000, 4000]),
    (5000, [15000, 5000]), (6000, [18000, 6000]), (9000, [9000]), (12000, [12000]), (27000, [27000]),
])
def test_the_table(target, chain):
    assert ng.chain_dx(target) == chain
    assert all(dx >= 9000 for dx in chain[:1]) and chain[-1] == target
    assert all(a == 3 * b for a, b in zip(chain, chain[1:]))


def test_every_level_same_points_and_child_in_the_middle_third():
    doms = ng.domain_chain(2000, 120)
    assert [d["e_we"] for d in doms] == [61, 61, 61]
    assert [d["size_km"] for d in doms] == [1080.0, 360.0, 120.0]
    for d in doms[1:]:
        assert (d["e_we"] - 1) % d["ratio"] == 0          # WRF's nest-size rule
        assert d["i_parent_start"] - 1 == (d["e_we"] - 1) // 3  # margin = a third of the parent


def test_three_domain_namelists():
    c = {**ng.chain_config(2000, 120), "center_lat": 28.6, "center_lon": 77.2,
         "start_time": dt.datetime(2026, 11, 16, tzinfo=UTC), "end_time": dt.datetime(2026, 11, 17, tzinfo=UTC)}
    wps, inp = ng.generate_namelist_wps(c), ng.generate_namelist_input(c)
    assert "max_dom = 3," in wps and "parent_id         = 1, 1, 2," in wps
    assert "dx                                  = 18000, 6000, 2000," in inp
    assert "cu_physics                          = 6, 6, 0," in inp   # explicit convection at 2 km
    assert "parent_time_step_ratio              = 1, 3, 3," in inp


def test_plan_route_and_validation():
    from routes import wrf as wrf_routes

    app = FastAPI()
    app.include_router(wrf_routes.router)
    c = TestClient(app)
    r = c.get("/wrf/plan", params={"target_dx_m": 6000, "target_size_km": 180, "hours": 24}).json()
    assert [d["dx_m"] for d in r["domains"]] == [18000, 6000] and r["errors"] == []
    assert r["domains"][-1]["cumulus"] is True and r["estimated_minutes"] > 0
    bad = c.get("/wrf/plan", params={"target_dx_m": 1000}).json()
    assert any("target spacing" in e for e in bad["errors"])
    assert 2000 in c.get("/wrf/limits").json()["target_dx_m"]


def test_daily_uses_the_two_km_chain(tmp_path, monkeypatch):
    monkeypatch.setattr(daily, "STATE_PATH", str(tmp_path / "d.json"))
    loc = daily.save_location(28.6, 77.2)
    conf = daily.build_config(loc, dt.datetime(2026, 11, 17, tzinfo=UTC), 24)
    assert [d["dx"] for d in ng.domains_for(conf)] == [18000, 6000, 2000]
    assert conf["grid_dx_m"] == 18000 and validation.validate(conf, cfg.load(), dt.datetime(2026, 11, 17, 6, tzinfo=UTC)) == []
