"""Phase 2 backend: S11 input waiting/verification, S12 projection, S13 names/daily options/status."""
import datetime as dt
import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database.database import Base, get_db
from database.models import WrfRuns
from utils import security
from wrf import daily, namelist_generator as nl, staging, validation
from wrf import orchestrator as orch
from wrf import settings as cfg
from wrf.staging import StagingError

UTC = dt.timezone.utc
START = dt.datetime(2026, 11, 15, 0, tzinfo=UTC)
PASSWORD = "test-password-for-phase2"


def base(**over):
    c = {"seed_model": "gfs", "physics_suite": "CONUS", "center_lat": 28.61, "center_lon": 77.21,
         "grid_dx_m": 9000, "e_we": 100, "e_sn": 100,
         "start_time": START, "end_time": START + dt.timedelta(hours=6)}
    c.update(over)
    return c


# ── S11 ─────────────────────────────────────────────────────────────────────

def make_grib(path, bbox, body=b"x", end=b"7777", lat_pad=0.0, lon_pad=0.0):
    """A one-message GRIB2 on a regular lat/lon grid spanning bbox (+pad), via eccodes."""
    import eccodes
    import numpy as np

    g = eccodes.codes_grib_new_from_samples("regular_ll_sfc_grib2")
    ni, nj = 8, 8
    lon1, lon2 = bbox["left"] - lon_pad, bbox["right"] + lon_pad
    lat1, lat2 = bbox["top"] + lat_pad, bbox["bottom"] - lat_pad
    eccodes.codes_set(g, "Ni", ni)
    eccodes.codes_set(g, "Nj", nj)
    eccodes.codes_set(g, "latitudeOfFirstGridPointInDegrees", lat1)
    eccodes.codes_set(g, "latitudeOfLastGridPointInDegrees", lat2)
    eccodes.codes_set(g, "longitudeOfFirstGridPointInDegrees", lon1)
    eccodes.codes_set(g, "longitudeOfLastGridPointInDegrees", lon2)
    eccodes.codes_set(g, "iDirectionIncrementInDegrees", (lon2 - lon1) / (ni - 1))
    eccodes.codes_set(g, "jDirectionIncrementInDegrees", (lat1 - lat2) / (nj - 1))
    eccodes.codes_set_values(g, np.zeros(ni * nj) + 1.0)
    with open(path, "wb") as f:
        eccodes.codes_write(g, f)
    eccodes.codes_release(g)


def test_check_grib_accepts_a_covering_file_and_rejects_the_rest(tmp_path):
    bbox = staging.download_bbox(base())
    good = str(tmp_path / "good")
    make_grib(good, bbox, lat_pad=0.1, lon_pad=0.1)
    assert staging.check_grib(good, bbox) is None
    small = str(tmp_path / "small")
    make_grib(small, bbox, lat_pad=-3.0, lon_pad=-3.0)
    assert "does not cover" in staging.check_grib(small, bbox)
    trunc = tmp_path / "trunc"
    trunc.write_bytes(open(good, "rb").read()[:-4] + b"0000")
    assert "truncated" in staging.check_grib(str(trunc), bbox)
    junk = tmp_path / "junk"
    junk.write_bytes(b"<html>error</html>")
    assert "not a GRIB" in staging.check_grib(str(junk), bbox)


class Clock:
    """Injectable clock: sleeping advances it."""

    def __init__(self):
        self.t = dt.datetime(2026, 11, 15, 12, tzinfo=UTC)
        self.sleeps = []

    def now(self):
        return self.t

    def sleep(self, s):
        self.sleeps.append(s)
        self.t += dt.timedelta(seconds=s)


def stage(tmp_path, monkeypatch, published, fetch=None, check=None, clock=None, cancelled=lambda: False,
          cfg_=None, log=None):
    monkeypatch.setenv("WRF_INPUT_POLL_S", "600")
    monkeypatch.setenv("WRF_INPUT_WAIT_H", "6")
    clock = clock or Clock()

    def default_fetch(date, hh, hour, bbox, out_dir):
        open(os.path.join(out_dir, f"gfs.t{hh}z.pgrb2.0p25.f{hour:03d}"), "wb").write(b"GRIB7777")

    return staging.stage_inputs(
        str(tmp_path), cfg_ or base(), cfg.load(), fetch=fetch or default_fetch,
        cancelled=cancelled, log=(log.append if log is not None else (lambda m: None)),
        probe=lambda d, h, hour: published(hour, clock.now()),
        check=check or (lambda p, b: None), sleep=clock.sleep, now=clock.now)


def test_waits_for_unpublished_hours_then_succeeds(tmp_path, monkeypatch):
    clock, log = Clock(), []
    ready_at = clock.t + dt.timedelta(minutes=25)
    stage(tmp_path, monkeypatch, lambda hour, now: hour < 6 or now >= ready_at, clock=clock, log=log)
    assert len(os.listdir(tmp_path / "input")) == 3
    text = "\n".join(log)
    assert "Waiting for GFS 2026-11-15 00z f006 to be published (checking every 10 min, giving up at 18:00Z)" in text
    assert "input verified" in text
    assert max(clock.sleeps) <= 2.0  # slices, so cancel is prompt


def test_gives_up_after_the_deadline_naming_the_hours(tmp_path, monkeypatch):
    with pytest.raises(StagingError) as e:
        stage(tmp_path, monkeypatch, lambda hour, now: hour < 3)
    assert "f003, f006" in str(e.value) and "6 h" in str(e.value)


def test_cancel_during_the_wait_returns_promptly(tmp_path, monkeypatch):
    clock = Clock()
    calls = {"n": 0}

    def cancelled():
        calls["n"] += 1
        return clock.t >= dt.datetime(2026, 11, 15, 12, 1, tzinfo=UTC)

    stage(tmp_path, monkeypatch, lambda hour, now: False, clock=clock, cancelled=cancelled)
    assert clock.t < dt.datetime(2026, 11, 15, 12, 5, tzinfo=UTC)  # nowhere near the 10 min poll


def test_corrupt_file_is_deleted_and_fetched_again(tmp_path, monkeypatch):
    os.makedirs(tmp_path / "input")
    (tmp_path / "input" / "gfs.t00z.pgrb2.0p25.f000").write_bytes(b"GRIB-truncated")
    fetched, log = [], []

    def fetch(date, hh, hour, bbox, out_dir):
        fetched.append(hour)
        open(os.path.join(out_dir, f"gfs.t{hh}z.pgrb2.0p25.f{hour:03d}"), "wb").write(b"GRIB7777")

    def check(path, bbox):
        return None if open(path, "rb").read().endswith(b"7777") else "is truncated"

    stage(tmp_path, monkeypatch, lambda h, n: True, fetch=fetch, check=check, log=log)
    assert fetched == [0, 3, 6]
    assert any("f000 is truncated; deleted" in m for m in log)


def test_file_that_stays_bad_fails_naming_it(tmp_path, monkeypatch):
    with pytest.raises(StagingError, match="f000.*still bad"):
        stage(tmp_path, monkeypatch, lambda h, n: True, check=lambda p, b: "does not cover the domain")


def test_real_check_rejects_file_not_covering_the_domain(tmp_path, monkeypatch):
    cfg_ = base()
    bbox = staging.download_bbox(cfg_)

    def fetch(date, hh, hour, b, out_dir):
        make_grib(os.path.join(out_dir, f"gfs.t{hh}z.pgrb2.0p25.f{hour:03d}"), bbox, lat_pad=-4, lon_pad=-4)

    monkeypatch.setenv("WRF_INPUT_POLL_S", "600")
    with pytest.raises(StagingError, match="does not cover"):
        staging.stage_inputs(str(tmp_path), cfg_, cfg.load(), fetch=fetch, probe=lambda *a: True)


# ── S12 ─────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("kind,lat,expect", [
    ("auto", 5, "mercator"), ("auto", 40, "lambert"), ("auto", 75, "polar"),
    ("lambert", 5, "lambert"), ("mercator", 40, "mercator"), ("polar", 40, "polar")])
def test_namelist_uses_the_requested_projection(kind, lat, expect):
    text = nl.generate_namelist_wps({**base(center_lat=lat, nest=False), "projection": kind})
    assert f"map_proj  = '{expect}'" in text
    assert f"stand_lon = 77.21" in text
    if expect == "lambert":
        assert f"truelat1  = {float(lat)}" in text or f"truelat1  = {lat}" in text


def test_namelist_default_is_auto():
    assert "map_proj  = 'lambert'" in nl.generate_namelist_wps(base(nest=False))


@pytest.mark.parametrize("over,fragment", [
    ({"projection": "mercator", "center_lat": 62}, "Mercator"),
    ({"projection": "polar", "center_lat": 20}, "polar"),
    ({"projection": "conic"}, "projection must be one of"),
])
def test_validation_refuses_bad_projection(over, fragment):
    errs = validation.validate(base(**over), cfg.load(), now=dt.datetime(2026, 11, 15, 12, tzinfo=UTC))
    assert any(fragment in e for e in errs), errs


def test_validation_allows_good_projection_choices():
    now = dt.datetime(2026, 11, 15, 12, tzinfo=UTC)
    for over in ({"projection": "mercator", "center_lat": 60}, {"projection": "polar", "center_lat": 30},
                 {"projection": "lambert", "center_lat": 5}, {"projection": "auto"}):
        assert validation.validate(base(**over), cfg.load(), now=now) == []


# ── S13 ─────────────────────────────────────────────────────────────────────

@pytest.fixture
def env(tmp_path, monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    monkeypatch.setattr(orch, "SessionLocal", Session)
    monkeypatch.setattr(daily, "SessionLocal", Session)
    monkeypatch.setattr(cfg, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(daily, "STATE_PATH", str(tmp_path / "wrf_daily.json"))
    monkeypatch.setattr(orch, "_ensure_worker", lambda: None)
    monkeypatch.setenv("WRF_MAX_HOURS", "24")
    monkeypatch.delenv("WRF_DAILY_HOURS", raising=False)
    while not orch._queue.empty():
        orch._queue.get_nowait()
    env_file = tmp_path / ".env"
    env_file.write_text(f"WRF_RUN_PASSWORD={PASSWORD}\n")
    monkeypatch.setattr(security, "ENV_FILE", str(env_file))
    monkeypatch.delenv("WRF_RUN_PASSWORD", raising=False)

    class E:
        pass

    e = E()
    e.Session, e.data = Session, tmp_path
    return e


def client(env):
    from routes import status as status_routes
    from routes import wrf as wrf_routes

    app = FastAPI()
    app.include_router(wrf_routes.router)
    app.include_router(status_routes.router)

    def db():
        with env.Session() as s:
            yield s

    app.dependency_overrides[get_db] = db
    return TestClient(app)


def now_after_cycle():
    today = dt.datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    return today.replace(hour=6) if today.hour >= 6 else today.replace(hour=6) - dt.timedelta(days=1)


def runs(env):
    with env.Session() as db:
        out = db.query(WrfRuns).all()
        for r in out:
            db.expunge(r)
        return out


def submit_body(**over):
    start = (now_after_cycle() - dt.timedelta(days=1)).replace(hour=0)
    b = {"center_lat": 28.61, "center_lon": 77.21, "start_time": start.isoformat(),
         "end_time": (start + dt.timedelta(hours=6)).isoformat()}
    b.update(over)
    return b


def test_submit_stores_name_and_projection(env):
    c = client(env)
    h = {"X-WRF-Password": PASSWORD}
    r = c.post("/wrf/submit", json=submit_body(name="  Delhi test  ", projection="lambert"), headers=h)
    assert r.status_code == 200, r.text
    (run,) = runs(env)
    assert run.name == "Delhi test" and run.config["projection"] == "lambert"
    job = c.get(f"/wrf/jobs/{run.id}").json()
    assert job["name"] == "Delhi test" and job["projection"] == "lambert" and job["projection_used"] == "lambert"
    assert c.get("/wrf/jobs").json()[0]["name"] == "Delhi test"
    # Unnamed, auto
    c.post("/wrf/submit", json=submit_body(), headers=h)
    other = [j for j in c.get("/wrf/jobs").json() if j["id"] != run.id][0]
    assert other["name"] is None and other["projection"] == "auto" and other["projection_used"] == "lambert"


def test_submit_refuses_long_name_and_bad_projection(env):
    c = client(env)
    h = {"X-WRF-Password": PASSWORD}
    assert c.post("/wrf/submit", json=submit_body(name="x" * 81), headers=h).status_code == 422
    r = c.post("/wrf/submit", json=submit_body(projection="mercator", center_lat=65), headers=h)
    assert r.status_code == 400 and "Mercator" in r.json()["detail"]


def test_run_header_line():
    cfgd = {**base(), "name": "Delhi test", "projection": "auto"}
    assert orch.run_header("abc", cfgd) == "Run Delhi test: gfs lambert 9 km, 6 h from 2026-11-15 00z"
    assert orch.run_header("abc", base(center_lat=5)).startswith("Run abc: gfs mercator 9 km")


def test_run_header_is_the_first_log_line(env, monkeypatch):
    job = {**base(), "id": "job-0001-aaaa", "domain_id": "dom1", "label": None, "name": "N1",
           "init_time": "2026111500", "duration_h": 6}
    orch.submit_job(job)
    monkeypatch.setattr(orch, "stage_inputs", lambda *a, **k: (_ for _ in ()).throw(StagingError("stop")))
    orch._run_job("job-0001-aaaa")
    first = open(os.path.join(cfg.run_dir("job-0001-aaaa"), "run.log")).readline()
    assert "Run N1: gfs lambert 9 km, 6 h from 2026-11-15 00z" in first


def test_daily_run_gets_an_automatic_name(env):
    daily.save_location(23.69, 76.76)
    t = now_after_cycle()
    daily.ensure_daily_run(t)
    (run,) = runs(env)
    cyc = daily.latest_cycle(t)
    assert run.name == f"Daily · 23.69°N 76.76°E · {cyc.day} {cyc:%b}"
    assert daily.run_name({"center_lat": -33.9, "center_lon": -70.6}, cyc).startswith("Daily · 33.90°S 70.60°W")


def test_old_location_file_without_options_still_works(env):
    import json

    (env.data / "wrf_daily.json").write_text(json.dumps(
        {"center_lat": 28.61, "center_lon": 77.21, "set_at": "2026-11-01T00:00:00Z"}))
    loc = daily.load_location()
    assert daily.with_defaults(loc) == {**loc, "hours": 24, "projection": "auto", "seed_model": "gfs",
                                        "name_prefix": "Daily", "target_dx_m": 2000, "target_size_km": 120.0}
    assert daily.ensure_daily_run(now_after_cycle()) is not None


def test_daily_location_options_route_and_requeue(env):
    c = client(env)
    h = {"X-WRF-Password": PASSWORD}
    t = now_after_cycle()
    daily.save_location(28.61, 77.21)
    first = daily.ensure_daily_run(t)
    body = {"center_lat": 28.61, "center_lon": 77.21, "hours": 12, "projection": "mercator"}
    r = c.post("/wrf/daily/location", json=body, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["location"]["hours"] == 12 and out["location"]["projection"] == "mercator"
    assert out["location"]["seed_model"] == "gfs"
    assert out["job_id"] not in (None, first)  # a new configuration queues a new run
    by_id = {x.id: x for x in runs(env)}
    assert by_id[first].status == "CANCELLED"
    new = by_id[out["job_id"]]
    assert new.duration_h == 12 and new.config["projection"] == "mercator"
    # Same options again: no further run.
    assert c.post("/wrf/daily/location", json=body, headers=h).json()["job_id"] == out["job_id"]
    got = c.get("/wrf/daily").json()
    assert got["location"]["hours"] == 12 and got["hours"] == 12 and got["location"]["projection"] == "mercator"


@pytest.mark.parametrize("over,fragment", [
    ({"hours": 7}, "multiple of 3"),
    ({"hours": 48}, "limited to 24"),
    ({"seed_model": "era5"}, "seed_model"),
    ({"projection": "polar"}, "polar"),
    ({"projection": "bogus"}, "projection must be"),
])
def test_daily_location_refuses_bad_options(env, over, fragment):
    c = client(env)
    r = c.post("/wrf/daily/location", json={"center_lat": 28.61, "center_lon": 77.21, **over},
               headers={"X-WRF-Password": PASSWORD})
    assert r.status_code == 400 and fragment in r.json()["detail"], r.text
    assert daily.load_location() is None


# ── /status ─────────────────────────────────────────────────────────────────

def test_status_reports_everything_without_paths_or_secrets(env, monkeypatch):
    from scripts import download_gfs
    from utils import forecast_files
    from wrf import geog

    gfs = env.data / "GFS"
    gfs.mkdir()
    monkeypatch.setattr(forecast_files, "DATA_DIR", str(env.data))
    monkeypatch.setattr(download_gfs, "target_cycle", lambda now=None: ("20261117", "00"))
    for h in range(5):
        (gfs / f"gfs_20261117_t00z_f{h:03d}.grib2").write_bytes(b"x")
    for h in range(49):
        (gfs / f"gfs_20261116_t00z_f{h:03d}.grib2").write_bytes(b"x")
    (gfs / ".complete_2026111600").write_text("")
    ifs = env.data / "IFS"
    ifs.mkdir()
    (ifs / "20261117000000-0h-oper-fc.grib2").write_bytes(b"x")
    monkeypatch.setattr(download_gfs, "last_check", dt.datetime(2026, 11, 17, 5, 0, tzinfo=UTC))
    monkeypatch.setattr(geog, "low_res_ready", lambda: False)
    monkeypatch.setattr(geog, "missing", lambda: ["geog_low_res_mandatory.tar.gz"])
    nxt = dt.datetime(2026, 11, 17, 5, 5, tzinfo=UTC)

    class Job:
        next_run_time = nxt

    from utils import scheduler as sched

    monkeypatch.setattr(sched.scheduler, "get_job", lambda jid: Job() if jid == "gfs_download_job" else None)

    with env.Session() as db:
        db.add_all([
            WrfRuns(id="r1", domain_id="d", init_time="2026111700", duration_h=6, status="RUNNING", progress=0.4,
                    started_at=dt.datetime(2026, 11, 17, 5, 0), name="Active one", config={}),
            WrfRuns(id="r2", domain_id="d", init_time="2026111700", duration_h=6, status="QUEUED", progress=0.0,
                    created_ts=dt.datetime(2026, 11, 17, 5, 1), config={"name": "Waiting"}),
            WrfRuns(id="r3", domain_id="d", init_time="2026111600", duration_h=6, status="COMPLETED", progress=1.0,
                    finished_at=dt.datetime(2026, 11, 16, 9, 0), error_msg="/secret/path", config={}),
        ])
        db.commit()
    body = client(env).get("/status").json()
    assert body["gfs"] == {
        "target_cycle": "2026-11-17T00:00:00Z", "hours_on_disk": 5, "hours_total": 49, "complete": False,
        "serving_cycle": "2026-11-16T00:00:00Z", "last_check": "2026-11-17T05:00:00Z",
        "next_check": "2026-11-17T05:05:00Z"}
    assert body["ifs"] == {"latest_cycle": "2026-11-17T00:00:00Z", "files": 1, "complete": False}
    assert body["geog"] == {"ready": False, "missing": ["geog_low_res_mandatory.tar.gz"]}
    assert body["wrf"]["active"] == [{"id": "r1", "name": "Active one", "status": "RUNNING", "progress": 0.4,
                                      "started": "2026-11-17T05:00:00Z"}]
    assert body["wrf"]["queued"][0]["name"] == "Waiting"
    assert body["wrf"]["last_finished"]["id"] == "r3" and body["wrf"]["last_finished"]["finished"] == "2026-11-16T09:00:00Z"
    assert body["server_time"].endswith("Z")
    assert "/secret" not in str(body) and str(env.data) not in str(body) and PASSWORD not in str(body)


def test_status_with_nothing_on_disk(env, monkeypatch):
    from utils import forecast_files

    monkeypatch.setattr(forecast_files, "DATA_DIR", str(env.data))
    body = client(env).get("/status").json()
    assert body["gfs"]["hours_on_disk"] == 0 and body["gfs"]["serving_cycle"] is None
    assert body["ifs"]["latest_cycle"] is None
    assert body["wrf"] == {"active": [], "queued": [], "last_finished": None}


def test_poll_gfs_records_the_last_check(monkeypatch):
    from scripts import download_gfs

    monkeypatch.setattr(download_gfs, "last_check", None)
    monkeypatch.setattr(download_gfs, "setup", lambda: None)
    monkeypatch.setattr(download_gfs, "cycle_complete", lambda d, c: True)
    monkeypatch.setattr(download_gfs, "delete_cycles_before", lambda s: None)
    download_gfs.poll_gfs()
    assert download_gfs.last_check is not None
