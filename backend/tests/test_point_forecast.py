"""Point forecast: GFS cubes anywhere, WRF hours (nest first) where the daily run covers."""
import datetime as dt
import math

import numpy as np
import pytest

from routes import point
from utils import point_cube


def test_grid_weights_on_a_rotated_grid():
    # A grid rotated by 20 deg; the field is linear in lat/lon, so bilinear must be exact.
    j, i = np.mgrid[0:40, 0:50].astype(float)
    a = math.radians(20)
    lon = 77.0 + 0.02 * (i * math.cos(a) - j * math.sin(a))
    lat = 28.0 + 0.02 * (i * math.sin(a) + j * math.cos(a))
    field = 3.0 * lat - 2.0 * lon
    w = point.grid_weights(lat, lon, 28.3, 77.4)
    assert w is not None
    assert point._bilinear(field, w) == pytest.approx(3 * 28.3 - 2 * 77.4, abs=1e-3)
    assert point.grid_weights(lat, lon, 20.0, 70.0) is None  # outside


def test_cube_sample_is_bilinear(tmp_path):
    grib = tmp_path / "gfs_20261116_t00z_f003.grib2"
    out = point_cube.cube_path(str(grib))
    assert out.endswith("points/2026111600/f003.f16")
    import os
    os.makedirs(os.path.dirname(out))
    cube = np.zeros((len(point_cube.FIELDS), point_cube.NLAT, point_cube.NLON), np.float16)
    lat = 90 - 0.25 * np.arange(point_cube.NLAT)[:, None]
    lon = 0.25 * np.arange(point_cube.NLON)[None, :]
    cube[0] = (lat + 0.1 * lon).astype(np.float16)
    cube.tofile(out)
    v = point_cube.sample(out, 28.61, 77.21)
    assert v["t2"] == pytest.approx(28.61 + 7.721, abs=0.05)


def test_wrf_hours_replace_gfs_and_nest_wins(monkeypatch):
    t0 = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)

    class Cycle:
        init = t0
        hours = [0, 1, 2]
        files = {h: f"/x/gfs_20261116_t00z_f00{h}.grib2" for h in hours}

        def valid_time(self, h):
            return t0 + dt.timedelta(hours=h)

    monkeypatch.setattr(point.ff, "latest_cycle", lambda s: Cycle())
    monkeypatch.setattr(point.point_cube, "ensure_cubes", lambda paths: None)
    monkeypatch.setattr(point.point_cube, "sample",
                        lambda c, lat, lon: dict(t2=10.0, rh2=50.0, u10=0.0, v10=-5.0, precip=0.0,
                                                 cloud=20.0, vis=9000.0, cape=100.0))
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon: [
        {"run_id": "run1", "init": "2026111600", "name": "Delhi",
         "domains": {"d01": {"dx_m": 6000, "files": {t0: "d01_0", t0 + dt.timedelta(hours=1): "d01_1"}},
                     "d02": {"dx_m": 2000, "files": {t0 + dt.timedelta(hours=1): "d02_1"}}}}])
    monkeypatch.setattr(point, "_wrf_point", lambda path, lat, lon: dict(
        t2=20.0 if path.startswith("d01") else 21.0, rh2=60.0, u10=5.0, v10=0.0, precip=1.0, cloud=None))

    hours = point.point_series(28.6, 77.2)["hours"]
    assert [h["source"] for h in hours] == ["d01", "d02", "gfs"]
    assert [h["t2"] for h in hours] == [20.0, 21.0, 10.0]
    assert hours[0]["vis"] == 9000.0 and hours[0]["cloud"] == 20.0  # WRF gaps filled from GFS
    assert [h["run_name"] for h in hours] == ["Delhi", "Delhi", None]
    assert [h["label"] for h in hours] == ["WRF 6 km · Delhi", "WRF 2 km · Delhi", "GFS 0.25°"]
    assert hours[0]["wind_dir"] == 270.0  # u>0: wind from the west
    assert hours[2]["wind_dir"] == 0.0 and hours[2]["wind_speed"] == 5.0  # v<0: from the north


def test_wrf_times_between_gfs_hours_get_interpolated_gfs_fields(monkeypatch):
    t0 = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)
    at = lambda m: t0 + dt.timedelta(minutes=m)  # noqa: E731
    gfs = {at(0): dict(t2=10.0, vis=8000.0, cape=0.0), at(60): dict(t2=12.0, vis=4000.0, cape=1000.0)}
    monkeypatch.setattr(point, "_model_series", lambda m, lat, lon: (gfs, t0))
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon: [
        {"run_id": "r", "init": "2026111600", "name": None,
         "domains": {"d01": {"dx_m": 6000, "files": {at(m): "f" for m in (0, 15, 30, 45, 60, 75)}}}}])
    monkeypatch.setattr(point, "_wrf_point", lambda path, lat, lon: dict(t2=20.0, precip=1.0))

    hours = point.point_series(28.6, 77.2)["hours"]
    assert [h["time"][11:16] for h in hours] == ["00:00", "00:15", "00:30", "00:45", "01:00", "01:15"]
    assert [h["cape"] for h in hours] == [0, 250, 500, 750, 1000, None]  # nothing past the last GFS hour
    assert hours[2]["vis"] == 6000 and all(h["t2"] == 20.0 for h in hours)


def test_finest_then_newest_run_wins(monkeypatch):
    t0 = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)

    class Cycle:
        init = t0
        hours = [0]
        files = {0: "/x/gfs_20261116_t00z_f000.grib2"}

        def valid_time(self, h):
            return t0

    monkeypatch.setattr(point.ff, "latest_cycle", lambda s: Cycle())
    monkeypatch.setattr(point.point_cube, "ensure_cubes", lambda paths: None)
    monkeypatch.setattr(point.point_cube, "sample", lambda c, lat, lon: dict(t2=10.0))
    monkeypatch.setattr(point, "_wrf_point", lambda path, lat, lon: dict(t2=float(path.split("_")[1])))

    def run(rid, init, name, doms):
        return {"run_id": rid, "init": init, "name": name,
                "domains": {d: {"dx_m": dx, "files": {t0: f"{d}_{rid}"}} for d, dx in doms.items()}}

    # Newest first, as the DB lists them. "b" is newer but only has a 6 km grid; "a" has a nest.
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon: [
        run("2", "2026111612", "b", {"d01": 6000}),
        run("1", "2026111600", "a", {"d01": 6000, "d02": 2000}),
        run("0", "2026111512", "c", {"d01": 3000}),
    ])
    h = point.point_series(28.6, 77.2)["hours"][0]
    assert (h["source"], h["run_id"], h["run_name"]) == ("d02", "1", "a")

    # Without a nest: the finer parent grid beats the newer coarser one.
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon: [
        run("2", "2026111612", "b", {"d01": 6000}), run("0", "2026111512", "c", {"d01": 3000})])
    assert point.point_series(28.6, 77.2)["hours"][0]["run_id"] == "0"

    # Same grid: the newest init wins.
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon: [
        run("2", "2026111612", "b", {"d01": 6000}), run("1", "2026111600", "a", {"d01": 6000})])
    assert point.point_series(28.6, 77.2)["hours"][0]["run_id"] == "2"


def test_three_level_run_prefers_d03_and_labels_real_dx(monkeypatch):
    t0 = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)

    class Cycle:
        init = t0
        hours = [0]
        files = {0: "/x/gfs_20261116_t00z_f000.grib2"}

        def valid_time(self, h):
            return t0

    monkeypatch.setattr(point.ff, "latest_cycle", lambda s: Cycle())
    monkeypatch.setattr(point.point_cube, "ensure_cubes", lambda paths: None)
    monkeypatch.setattr(point.point_cube, "sample", lambda c, lat, lon: dict(t2=10.0))
    monkeypatch.setattr(point, "_wrf_point", lambda path, lat, lon: dict(t2=1.0))
    doms = {d: {"dx_m": dx, "files": {t0: f"{d}_x"}} for d, dx in
            {"d01": 18000, "d02": 6000, "d03": 2000}.items()}
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon: [
        {"run_id": "1", "init": "2026111600", "name": "Delhi", "domains": doms}])
    h = point.point_series(28.6, 77.2)["hours"][0]
    assert (h["source"], h["label"]) == ("d03", "WRF 2 km · Delhi")
    del doms["d03"]
    h = point.point_series(28.6, 77.2)["hours"][0]
    assert (h["source"], h["label"]) == ("d02", "WRF 6 km · Delhi")
