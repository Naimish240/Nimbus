"""GFS listener: the 00Z cycle's hours are fetched as NOMADS publishes them; once complete, the
previous cycle's files are deleted, and not before."""
import datetime as dt
import os

import pytest

from scripts import download_gfs as dl

UTC = dt.timezone.utc


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(dl, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(dl.time, "sleep", lambda s: None)
    monkeypatch.setattr(dl, "fetch_gfs_volume_hour", lambda *a, **k: None)
    (tmp_path / "GFS").mkdir()
    return tmp_path


def publish(monkeypatch, data, published_hours):
    """NOMADS has `published_hours` of every cycle; fetch writes the file like the real one."""
    calls = []

    def fetch(date_str, cycle, hour):
        calls.append(hour)
        if hour not in published_hours:
            return None
        p = data / "GFS" / f"gfs_{date_str}_t{cycle}z_f{hour:03d}.grib2"
        p.write_bytes(b"GRIB")
        return str(p)

    monkeypatch.setattr(dl, "fetch_gfs_hour", fetch)
    monkeypatch.setattr(dl, "hour_published", lambda d, c, h: h in published_hours)
    return calls


def old_cycle(data, stamp="2026111500"):
    gfs = data / "GFS"
    for h in range(3):
        (gfs / f"gfs_{stamp[:8]}_t00z_f{h:03d}.grib2").write_bytes(b"GRIB")
        (gfs / f"gfsvol_{stamp[:8]}_t00z_f{h:03d}.grib2").write_bytes(b"GRIB")
    (gfs / f".complete_{stamp}").touch()
    for parent in ("points", "ondemand"):
        (gfs / parent / stamp).mkdir(parents=True)
    (data / "volume_cache" / "gfs" / stamp).mkdir(parents=True)


def test_target_is_todays_00z_once_it_can_be_out():
    assert dl.target_cycle(dt.datetime(2026, 11, 16, 2, tzinfo=UTC)) == ("20261115", "00")
    assert dl.target_cycle(dt.datetime(2026, 11, 16, 3, 30, tzinfo=UTC)) == ("20261116", "00")


def test_hours_arrive_over_several_ticks_and_old_cycle_goes_only_at_the_end(data, monkeypatch):
    old_cycle(data)
    now = dt.datetime(2026, 11, 16, 4, tzinfo=UTC)
    publish(monkeypatch, data, set(range(0, 20)))
    dl.poll_gfs(now)
    assert not dl.cycle_complete("20261116", "00")
    assert (data / "GFS" / "gfs_20261115_t00z_f000.grib2").exists()  # still served meanwhile

    publish(monkeypatch, data, set(range(0, 49)))
    dl.poll_gfs(now + dt.timedelta(minutes=10))
    assert dl.cycle_complete("20261116", "00")
    left = sorted(os.listdir(data / "GFS"))
    assert not [f for f in left if "20261115" in f]
    assert not os.listdir(data / "GFS" / "points") and not os.listdir(data / "volume_cache" / "gfs")
    assert len([f for f in left if f.startswith("gfs_20261116")]) == 49


def test_complete_cycle_costs_nothing(data, monkeypatch):
    calls = publish(monkeypatch, data, set(range(0, 49)))
    now = dt.datetime(2026, 11, 16, 6, tzinfo=UTC)
    dl.poll_gfs(now)
    n = len(calls)
    dl.poll_gfs(now + dt.timedelta(minutes=10))
    assert len(calls) == n


def test_late_nomads_completes_the_day_before(data, monkeypatch):
    # 03:40 UTC and today's f000 is not out: yesterday's cycle (not on disk) is fetched.
    publish(monkeypatch, data, set())
    got = []
    monkeypatch.setattr(dl, "hour_published", lambda d, c, h: d == "20261115")
    monkeypatch.setattr(dl, "process_gfs", lambda d=None, c=None: got.append((d, c)))
    dl.poll_gfs(dt.datetime(2026, 11, 16, 3, 40, tzinfo=UTC))
    assert got == [("20261115", "00")]
