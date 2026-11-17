"""S16: IFS point cubes, the source switch of /forecasts/point, and expiry of WRF runs."""
import datetime as dt
import os
import shutil

import numpy as np
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database.models import Base, WrfDomains, WrfRuns
from routes import point
from utils import point_cube
from wrf import orchestrator as orch
from wrf import settings as cfg

UTC = dt.timezone.utc


def _write_ifs_grib(path, fields):
    """A global 0.25 deg GRIB2 like IFS open data: lat 90 -> -90, longitude starting at -180."""
    import eccodes

    with open(path, "wb") as out:
        for short, values in fields.items():
            h = eccodes.codes_grib_new_from_samples("regular_ll_sfc_grib2")
            for k, v in (("Ni", 1440), ("Nj", 721), ("latitudeOfFirstGridPointInDegrees", 90.0),
                         ("longitudeOfFirstGridPointInDegrees", -180.0),
                         ("latitudeOfLastGridPointInDegrees", -90.0),
                         ("longitudeOfLastGridPointInDegrees", 179.75),
                         ("iDirectionIncrementInDegrees", 0.25), ("jDirectionIncrementInDegrees", 0.25),
                         ("shortName", short)):
                eccodes.codes_set(h, k, v)
            eccodes.codes_set_values(h, np.asarray(values, dtype=np.float64).ravel())
            eccodes.codes_write(h, out)
            eccodes.codes_release(h)


def test_ifs_point_cube_reorders_longitude_and_converts_units(tmp_path):
    pytest.importorskip("eccodes")
    lon = -180.0 + 0.25 * np.arange(1440)[None, :] + np.zeros((721, 1))
    lat = 90.0 - 0.25 * np.arange(721)[:, None] + np.zeros((1, 1440))
    grib = tmp_path / "20261117000000-3h-oper-fc.grib2"
    _write_ifs_grib(str(grib), {
        "2t": 273.15 + 10 + 0 * lat,
        "2d": 273.15 + 10 + 0 * lat,                 # dewpoint = temperature -> 100 % humidity
        "10u": lon / 10.0,                            # encodes the longitude, to check the reorder
        "10v": 0 * lat - 5,
        "tprate": 0 * lat + 1e-3,                     # 3.6 mm/h
        "tcc": 0 * lat + 0.5,
    })
    out = point_cube.build_cube(str(grib))
    assert out.endswith("points/2026111700/f003.f16")
    v = point_cube.sample(out, 28.6, 77.2)
    assert v["t2"] == pytest.approx(10.0, abs=0.05)
    assert v["rh2"] == pytest.approx(100.0, abs=0.5)
    assert v["u10"] == pytest.approx(7.72, abs=0.02)  # lon 77.2 -> reorder is right
    west = point_cube.sample(out, 10.0, -100.0)
    assert west["u10"] == pytest.approx(-10.0, abs=0.02)
    assert v["precip"] == pytest.approx(3.6, abs=0.01)
    assert v["cloud"] == pytest.approx(50.0, abs=0.1)
    assert np.isnan(v["vis"])
    point_cube.cleanup(str(tmp_path), [])
    assert not os.path.exists(out)


def _cycle(model, t0, hours, step=1):
    class C:
        init = t0
        files = {h: f"/x/{model}{h}" for h in hours}

        def __init__(self):
            self.hours = list(hours)

        def valid_time(self, h):
            return t0 + dt.timedelta(hours=h)

    return C()


@pytest.fixture
def two_models(monkeypatch):
    t0 = dt.datetime(2026, 11, 16, tzinfo=UTC)
    cycles = {"gfs": _cycle("gfs", t0, [0, 1, 2]), "ifs": _cycle("ifs", t0, [0, 3])}
    monkeypatch.setattr(point.ff, "latest_cycle", lambda s, volume=False: cycles[s])
    monkeypatch.setattr(point_cube, "ensure_cubes", lambda paths: None)
    monkeypatch.setattr(point_cube, "cube_path", lambda p: p)
    monkeypatch.setattr(point_cube, "sample", lambda c, lat, lon: dict(
        t2=10.0 if c.startswith("/x/gfs") else 20.0, rh2=50.0, u10=0.0, v10=-5.0, precip=0.0,
        cloud=20.0, vis=float("nan") if c.startswith("/x/ifs") else 9000.0, cape=100.0))
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon, run_id=None: [
        {"run_id": "run1", "init": "2026111600", "name": "Delhi",
         "domains": {"d01": {"dx_m": 6000, "files": {t0 + dt.timedelta(hours=1): "d01_1"}}}}])
    monkeypatch.setattr(point, "_wrf_point", lambda path, lat, lon: dict(
        t2=30.0, rh2=40.0, u10=0.0, v10=-3.0, precip=0.0, cloud=10.0))
    return t0


def test_source_gfs_ignores_wrf(two_models):
    r = point.point_series(28.6, 77.2, "gfs")
    assert r["source"] == "gfs" and [h["source"] for h in r["hours"]] == ["gfs"] * 3
    assert {h["label"] for h in r["hours"]} == {"GFS 0.25°"}


def test_source_ifs_uses_ifs_cubes_and_no_vis(two_models):
    r = point.point_series(28.6, 77.2, "ifs")
    assert r["source"] == "ifs" and len(r["hours"]) == 2
    assert r["hours"][0]["t2"] == 20.0 and r["hours"][0]["vis"] is None
    assert r["hours"][0]["label"] == "IFS 0.25°"


def test_source_wrf_run_only_returns_the_run_hours(two_models):
    r = point.point_series(28.6, 77.2, "wrf:run1")
    assert r["source"] == "wrf:run1" and len(r["hours"]) == 1
    h = r["hours"][0]
    assert h["t2"] == 30.0 and h["run_id"] == "run1" and h["vis"] is None and h["label"].startswith("WRF 6 km")


def test_source_wrf_unknown_run_is_404_and_bad_source_400(two_models, monkeypatch):
    monkeypatch.setattr(point, "_runs_covering", lambda lat, lon, run_id=None: [])
    with pytest.raises(HTTPException) as e:
        point.point_series(28.6, 77.2, "wrf:nope")
    assert e.value.status_code == 404
    with pytest.raises(HTTPException) as e:
        point.parse_source("bogus")
    assert e.value.status_code == 400


def test_source_auto_unchanged(two_models):
    r = point.point_series(28.6, 77.2)
    assert r["source"] == "auto" and [h["source"] for h in r["hours"]] == ["gfs", "d01", "gfs"]


# ── expiry ───────────────────────────────────────────────────────────────────

@pytest.fixture
def db(tmp_path, monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    monkeypatch.setattr(orch, "SessionLocal", Session)
    monkeypatch.setattr(cfg, "DATA_DIR", str(tmp_path))
    with Session() as s:
        s.add(WrfDomains(id="d", label="d", center_lat=0, center_lon=0, grid_dx_m=9000, nx=10, ny=10))
        s.commit()
    return Session, tmp_path


def _add(Session, tmp, rid, status, end, vol_times=()):
    with Session() as s:
        s.add(WrfRuns(id=rid, domain_id="d", init_time="2026111600", duration_h=6, status=status,
                      end_time=end.isoformat()))
        s.commit()
    for sub in ("wrf_runs", "wrf_volumes"):
        os.makedirs(tmp / sub / rid / "d02", exist_ok=True)
        (tmp / sub / rid / "junk.bin").write_bytes(b"x")
    (tmp / "wrf_runs" / rid / "run.log").write_text("log")
    for t in vol_times:
        (tmp / "wrf_volumes" / rid / f"{t:%Y%m%dT%H%M}Z.nvol.gz").write_bytes(b"v")


def _status(Session, rid):
    with Session() as s:
        return s.get(WrfRuns, rid).status


def test_expiry_deletes_past_runs_and_failed_files_only(db):
    Session, tmp = db
    now = dt.datetime(2026, 11, 17, 12, tzinfo=UTC)
    _add(Session, tmp, "old", "COMPLETED", now - dt.timedelta(days=1), [now - dt.timedelta(hours=2)])
    _add(Session, tmp, "live", "COMPLETED", now - dt.timedelta(days=1), [now + dt.timedelta(hours=2)])  # volumes win
    _add(Session, tmp, "bad", "FAILED", now)
    _add(Session, tmp, "stop", "CANCELLED", now)
    _add(Session, tmp, "run", "RUNNING", now - dt.timedelta(days=3))
    _add(Session, tmp, "wait", "QUEUED", now - dt.timedelta(days=3))
    assert orch.expire_runs(now) == 3
    assert _status(Session, "old") == "EXPIRED"
    assert not (tmp / "wrf_runs" / "old").exists() and not (tmp / "wrf_volumes" / "old").exists()
    assert _status(Session, "live") == "COMPLETED" and (tmp / "wrf_volumes" / "live").exists()
    for rid, st in (("bad", "FAILED"), ("stop", "CANCELLED")):
        assert _status(Session, rid) == st
        assert not (tmp / "wrf_volumes" / rid).exists()
        assert sorted(os.listdir(tmp / "wrf_runs" / rid)) == ["run.log"]
    for rid in ("run", "wait"):
        assert (tmp / "wrf_runs" / rid / "junk.bin").exists() and (tmp / "wrf_volumes" / rid).exists()
    assert orch.expire_runs(now) == 0  # idempotent


def test_expiry_falls_back_to_end_time_without_volumes(db):
    Session, tmp = db
    now = dt.datetime(2026, 11, 17, 12, tzinfo=UTC)
    _add(Session, tmp, "a", "COMPLETED", now - dt.timedelta(hours=1))
    _add(Session, tmp, "b", "COMPLETED", now + dt.timedelta(hours=1))
    orch.expire_runs(now)
    assert _status(Session, "a") == "EXPIRED" and _status(Session, "b") == "COMPLETED"
