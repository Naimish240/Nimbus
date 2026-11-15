"""The forecast routes against one small real GFS file (tests/fixtures/gfsvol_*_f004.grib2, Delhi +-8 deg)."""
import os
import shutil

import pytest
from fastapi.testclient import TestClient

from utils import forecast_files as ff

FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures", "gfsvol_20261115_t00z_f004.grib2")
T = "2026-11-15T04:00:00Z"


@pytest.fixture
def client(tmp_path, monkeypatch):
    import main

    (tmp_path / "GFS").mkdir()
    (tmp_path / "IFS").mkdir()
    shutil.copy(FIXTURE, tmp_path / "GFS" / "gfs_20261115_t00z_f004.grib2")
    (tmp_path / "GFS" / ".complete_2026111500").write_bytes(b"")
    monkeypatch.setattr(ff, "DATA_DIR", str(tmp_path))
    return TestClient(main.app)


BOX = dict(min_lat=24, max_lat=32, min_lon=73, max_lon=81, zoom=8)


def test_times_lists_the_cycle_and_valid_times(client):
    r = client.get("/forecasts/gfs/times").json()
    assert r["init_time"] == "2026-11-15T00:00:00Z" and r["complete"] is True
    assert r["valid_times"] == [T]
    assert client.get("/forecasts/ifs/times").status_code == 404  # no IFS data in this tree


def test_unknown_source_is_a_404_not_ifs(client):
    assert client.get("/forecasts/ecmwf/times").status_code == 404
    assert client.get("/forecasts/ecmwf/global", params={"target_time": T}).status_code == 404


def test_list_reports_what_is_on_disk(client):
    models = client.get("/forecasts/").json()
    assert [m["model"] for m in models] == ["gfs"] and models[0]["hours"] == [4]


def test_grid_for_a_box_returns_quarter_degree_points_with_physical_values(client):
    r = client.get("/forecasts/gfs/global", params={"target_time": T, **BOX})
    assert r.status_code == 200
    body = r.json()
    assert body["init_time"].startswith("2026-11-15T00:00") and body["valid_time"].startswith("2026-11-15T04:00")
    # zoom 8 is every grid point: a 0.25 degree grid
    assert abs(body["lats"][0] - body["lats"][1]) == pytest.approx(0.25)
    assert abs(body["lons"][1] - body["lons"][0]) == pytest.approx(0.25)
    assert len(body["data"]) > 100
    for p in body["data"]:
        assert -50 < p["t2m"] < 50
        assert 0 <= p["rh"] <= 100
        assert 0 <= p["clouds"] <= 100
        assert p["precip"] >= 0
        assert 0 <= p["pod_lightning"] <= 100 and 0 <= p["pod_rainbow"] <= 100
    assert any(p["t_atm"] is not None for p in body["data"])  # 500 hPa temperature present
    assert all(p["t_atm"] is None or p["t_atm"] < p["t2m"] + 30 for p in body["data"])


def test_grid_bbox_limits_the_points(client):
    small = client.get("/forecasts/gfs/global", params={"target_time": T, "min_lat": 27, "max_lat": 29, "min_lon": 76, "max_lon": 78, "zoom": 8}).json()
    big = client.get("/forecasts/gfs/global", params={"target_time": T, **BOX}).json()
    assert 0 < len(small["data"]) < len(big["data"])
    assert all(27 <= p["lat"] <= 29 and 76 <= p["lon"] <= 78 for p in small["data"])


def test_a_missing_value_does_not_turn_the_response_into_a_500(client):
    # the grid has ocean/high-altitude cells with missing soil or 500 hPa values; it must still answer
    assert client.get("/forecasts/gfs/global", params={"target_time": T}).status_code == 200


def test_times_outside_the_data_are_404_with_the_range(client):
    r = client.get("/forecasts/gfs/global", params={"target_time": "2026-11-20T00:00:00Z", **BOX})
    assert r.status_code == 404 and "2026-11-15T04:00Z" in r.json()["detail"]
    assert client.get("/forecasts/gfs/global", params={"target_time": "garbage"}).status_code == 400


def test_profile_returns_surface_sounding_and_scores(client):
    r = client.get("/forecasts/gfs/profile", params={"lat": 28.6, "lon": 77.2, "target_time": T})
    assert r.status_code == 200
    body = r.json()
    assert body["valid_time"] == T
    assert -50 < body["surface"]["t2m"] < 50
    assert 0 <= body["pod"]["lightning"]["pod"] <= 100
    pressures = [p["pressure_hpa"] for p in body["sounding"] if p.get("pressure_hpa")]
    assert pressures, "sounding should hold pressure levels"
    # altitude comes from the file's geopotential height, so 1000 hPa sits near the ground, 500 hPa near 5.5 km
    by_p = {p["pressure_hpa"]: p["alt_km"] for p in body["sounding"] if p.get("pressure_hpa")}
    assert 4.5 < by_p[500.0] < 6.5


def test_profile_for_a_time_with_no_data_is_a_404(client):
    r = client.get("/forecasts/gfs/profile", params={"lat": 28.6, "lon": 77.2, "target_time": "2026-12-25T00:00:00Z"})
    assert r.status_code == 404
