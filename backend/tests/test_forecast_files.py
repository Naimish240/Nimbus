"""Cycle selection and time resolution, using empty stand-in files."""
import datetime as dt
import os

import pytest
from fastapi import HTTPException

from utils import forecast_files as ff

UTC = dt.timezone.utc


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(ff, "DATA_DIR", str(tmp_path))
    (tmp_path / "GFS").mkdir()
    (tmp_path / "IFS").mkdir()
    return tmp_path


def gfs(data, date, cycle, hours, complete=False, prefix="gfs"):
    for h in hours:
        (data / "GFS" / f"{prefix}_{date}_t{cycle}z_f{h:03d}.grib2").write_bytes(b"GRIB")
    if complete:
        (data / "GFS" / f".complete_{date}{cycle}").write_bytes(b"")


def test_complete_cycle_preferred_over_newer_partial(data):
    gfs(data, "20261114", "12", range(49), complete=True)
    gfs(data, "20261115", "00", range(3))  # still downloading
    c = ff.latest_cycle("gfs")
    assert c.init == dt.datetime(2026, 11, 14, 12, tzinfo=UTC) and c.complete


def test_partial_cycle_used_when_nothing_is_complete(data):
    gfs(data, "20261115", "00", range(3))
    c = ff.latest_cycle("gfs")
    assert c.init == dt.datetime(2026, 11, 15, tzinfo=UTC) and not c.complete and c.hours == [0, 1, 2]


def test_part_files_are_ignored(data):
    (data / "GFS" / "gfs_20261115_t00z_f000.grib2.part").write_bytes(b"GR")
    assert ff.latest_cycle("gfs") is None


def test_resolve_picks_nearest_and_rejects_out_of_range(data):
    gfs(data, "20261115", "00", range(4), complete=True)
    cycle, hour, path = ff.resolve("gfs", dt.datetime(2026, 11, 15, 2, 20, tzinfo=UTC))
    assert hour == 2 and os.path.basename(path) == "gfs_20261115_t00z_f002.grib2"
    with pytest.raises(HTTPException) as e:
        ff.resolve("gfs", dt.datetime(2026, 11, 15, 9, 0, tzinfo=UTC))  # old code clamped to f003
    assert e.value.status_code == 404


def test_unknown_source_is_404_not_ifs():
    with pytest.raises(HTTPException) as e:
        ff.validate_source("ecmwf")
    assert e.value.status_code == 404


def test_ifs_three_hour_steps(data):
    for h in (0, 3, 6):
        (data / "IFS" / f"20261115000000-{h}h-oper-fc.grib2").write_bytes(b"GRIB")
    cycle, hour, _ = ff.resolve("ifs", dt.datetime(2026, 11, 15, 4, 0, tzinfo=UTC))
    assert hour == 3


def test_volume_files_follow_main_cycle_marker(data):
    gfs(data, "20261115", "00", range(49), complete=True)
    gfs(data, "20261115", "00", [3, 4], prefix="gfsvol")
    v = ff.latest_cycle("gfs", volume=True)
    assert v.hours == [3, 4] and v.complete


def test_parse_time_defaults_and_validates():
    assert ff.parse_time("2026-11-15T06:00:00Z") == dt.datetime(2026, 11, 15, 6, tzinfo=UTC)
    assert ff.parse_time("2026-11-15T06:00:00").tzinfo is not None
    with pytest.raises(HTTPException):
        ff.parse_time("yesterday")
