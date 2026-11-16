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
    monkeypatch.setattr(point, "_daily_runs_covering", lambda lat, lon: [
        ("run1", "2026111600", {"d01": {t0: "d01_0", t0 + dt.timedelta(hours=1): "d01_1"},
                                "d02": {t0 + dt.timedelta(hours=1): "d02_1"}})])
    monkeypatch.setattr(point, "_wrf_point", lambda path, lat, lon: dict(
        t2=20.0 if path.startswith("d01") else 21.0, rh2=60.0, u10=5.0, v10=0.0, precip=1.0, cloud=None))

    hours = point.point_series(28.6, 77.2)["hours"]
    assert [h["source"] for h in hours] == ["d01", "d02", "gfs"]
    assert [h["t2"] for h in hours] == [20.0, 21.0, 10.0]
    assert hours[0]["vis"] == 9000.0 and hours[0]["cloud"] == 20.0  # WRF gaps filled from GFS
    assert hours[0]["wind_dir"] == 270.0  # u>0: wind from the west
    assert hours[2]["wind_dir"] == 0.0 and hours[2]["wind_speed"] == 5.0  # v<0: from the north
