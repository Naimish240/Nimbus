"""WRF request limits, input staging, progress parsing, the schema migration and the HTTP routes."""
import datetime as dt
import os

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database.migrate import ensure_columns
from wrf import progress, settings as cfg, staging, validation
from wrf.staging import StagingError

UTC = dt.timezone.utc
NOW = dt.datetime(2026, 11, 15, 12, tzinfo=UTC)


def base(**over):
    c = {"seed_model": "gfs", "physics_suite": "CONUS", "center_lat": 28.61, "center_lon": 77.21,
         "grid_dx_m": 9000, "e_we": 100, "e_sn": 100,
         "start_time": dt.datetime(2026, 11, 15, 0, tzinfo=UTC), "end_time": dt.datetime(2026, 11, 15, 6, tzinfo=UTC)}
    c.update(over)
    return c


S = cfg.load()


def test_default_delhi_run_is_valid():
    assert validation.validate(base(), S, NOW) == []


@pytest.mark.parametrize("over, fragment", [
    ({"start_time": dt.datetime(2026, 11, 15, 1, tzinfo=UTC), "end_time": dt.datetime(2026, 11, 15, 7, tzinfo=UTC)}, "GFS cycle"),
    ({"start_time": dt.datetime(2026, 11, 15, 0, 30, tzinfo=UTC)}, "GFS cycle"),
    ({"start_time": dt.datetime(2026, 10, 1, 0, tzinfo=UTC), "end_time": dt.datetime(2026, 10, 1, 6, tzinfo=UTC)}, "older than"),
    ({"end_time": dt.datetime(2026, 11, 15, 0, tzinfo=UTC)}, "after start_time"),
    ({"end_time": dt.datetime(2026, 11, 15, 5, tzinfo=UTC)}, "multiple of 3"),
    ({"end_time": dt.datetime(2026, 11, 17, 0, tzinfo=UTC)}, "limited to 24 hours"),
    ({"grid_dx_m": 1000}, "grid_dx_m"),
    ({"e_we": 400}, "e_we"),
    ({"e_we": 200, "e_sn": 200}, "points"),
    ({"seed_model": "era5"}, "seed_model"),
    ({"physics_suite": "magic"}, "physics_suite"),
    ({"center_lat": 85}, "center_lat"),
    ({"center_lon": 2.0}, "0 degree meridian"),
])
def test_limits_reject(over, fragment):
    errors = validation.validate(base(**over), S, NOW)
    assert any(fragment in e for e in errors), errors


def test_estimate_matches_the_measured_run():
    # measured: 100 x 100 at 9 km, 6 h -> 14.5 min (the estimate adds a few minutes of overhead)
    assert validation.estimate_minutes(9000, 100, 100, 6, nest=False) == pytest.approx(18.5, abs=0.1)
    assert validation.estimate_minutes(4500, 100, 100, 6, nest=False) > 2 * 14.5
    # Every run gets the ~2 km nest, which roughly triples the cost of a 9 km run.
    assert validation.estimate_minutes(9000, 100, 100, 6) > 2.5 * 18.5


# ── staging ─────────────────────────────────────────────────────────────────

def OK(path, bbox):
    return None


def _cfg():
    return base(grid_dx_m=9000)


def test_input_files_follow_the_interval():
    assert staging.input_files(_cfg()) == [
        "gfs.t00z.pgrb2.0p25.f000", "gfs.t00z.pgrb2.0p25.f003", "gfs.t00z.pgrb2.0p25.f006"]


@pytest.mark.parametrize("lat, lon", [(0.5, 100.0), (28.61, 77.21), (64.8, 212.3), (-55.0, 290.0)])
def test_download_bbox_covers_every_domain_corner(lat, lon):
    """The input area must hold the domain's corners (with margin) at any latitude: a degree of
    longitude shrinks with cos(latitude), so the box is wider in longitude far from the equator
    (a polar run at 64.8 N failed in metgrid when it was a square in degrees)."""
    import math

    cfg_ = {**_cfg(), "center_lat": lat, "center_lon": lon}
    b = staging.download_bbox(cfg_)
    half_km = cfg_["grid_dx_m"] * max(cfg_["e_we"], cfg_["e_sn"]) / 2 / 1000
    for dn, de in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        # Corner by great-circle displacement from the centre.
        d = math.hypot(half_km, half_km) / 6371.0
        brg = math.atan2(de, dn)
        p1, l1 = math.radians(lat), math.radians(lon)
        p2 = math.asin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(brg))
        l2 = l1 + math.atan2(math.sin(brg) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * math.sin(p2))
        clat, clon = math.degrees(p2), math.degrees(l2)
        assert b["bottom"] + 1 < clat < b["top"] - 1, (clat, b)
        assert b["left"] + 1 < clon < b["right"] - 1, (clon, b)


def test_staging_downloads_only_what_is_missing(tmp_path):
    calls = []

    def fake_fetch(date, hh, hour, bbox, out_dir):
        calls.append((date, hh, hour))
        open(os.path.join(out_dir, f"gfs.t{hh}z.pgrb2.0p25.f{hour:03d}"), "wb").write(b"GRIB")

    os.makedirs(tmp_path / "input")
    open(tmp_path / "input" / "gfs.t00z.pgrb2.0p25.f000", "wb").write(b"GRIB")
    staging.stage_inputs(str(tmp_path), _cfg(), S, fetch=fake_fetch, probe=lambda *a: True, check=OK)
    assert calls == [("20261115", "00", 3), ("20261115", "00", 6)]


def test_staging_failure_names_the_hour_and_the_retention(tmp_path):
    def broken(*a, **k):
        raise RuntimeError("HTTP 404")

    with pytest.raises(StagingError) as e:
        staging.stage_inputs(str(tmp_path), _cfg(), S, fetch=broken, probe=lambda *a: True, check=OK)
    assert "f000" in str(e.value) and "10 days" in str(e.value)


def test_staging_without_auto_download_lists_missing_files(tmp_path, monkeypatch):
    monkeypatch.setenv("WRF_AUTO_STAGE", "0")
    with pytest.raises(StagingError, match="f006"):
        staging.stage_inputs(str(tmp_path), _cfg(), cfg.load())


# ── progress ────────────────────────────────────────────────────────────────

def test_wrf_progress_from_model_time():
    start, end = dt.datetime(2026, 11, 15, 0), dt.datetime(2026, 11, 15, 6)
    log = ("Timing for main: time 2026-11-15_01:00:00 on domain   1:    1.0 elapsed seconds\n"
           "Timing for main: time 2026-11-15_06:00:00 on domain   1:    1.0 elapsed seconds\n")
    assert progress.wrf_progress(log, start, end) == 100.0
    assert progress.wrf_progress("nothing yet", start, end) is None


def test_stage_progress_uses_the_furthest_finished_stage():
    log = "STAGE geogrid start 0\nSTAGE geogrid done 5 (5 s)\nSTAGE ungrib start 5\nSTAGE ungrib done 9 (4 s)\nSTAGE metgrid start 9\n"
    assert progress.stage_progress(log) == 6.0
    assert progress.stage_progress("") is None


# ── migration ───────────────────────────────────────────────────────────────

def test_migration_adds_missing_column_once():
    engine = create_engine("sqlite://", poolclass=StaticPool)
    with engine.begin() as c:
        c.execute(text("CREATE TABLE wrf_runs (id VARCHAR PRIMARY KEY, status VARCHAR)"))
        c.execute(text("INSERT INTO wrf_runs VALUES ('a', 'QUEUED')"))
    assert ensure_columns(engine) == ["wrf_runs.config", "wrf_runs.name"]
    assert ensure_columns(engine) == []
    with engine.connect() as c:
        assert c.execute(text("SELECT id, config FROM wrf_runs")).one() == ("a", None)


# ── HTTP routes ─────────────────────────────────────────────────────────────

GOOD = "a-long-enough-test-secret-1234"


@pytest.fixture
def client(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    import main
    import routes.wrf as wrf_routes
    from database.database import Base, get_db
    from wrf import orchestrator

    monkeypatch.setenv("WRF_RUN_PASSWORD", GOOD)
    monkeypatch.setattr(cfg, "DATA_DIR", str(tmp_path))
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    monkeypatch.setattr(orchestrator, "SessionLocal", Session)
    monkeypatch.setattr(orchestrator, "_ensure_worker", lambda: None)

    def override():
        with Session() as db:
            yield db

    main.app.dependency_overrides[get_db] = override
    from utils import security

    security._auth_failures._hits.clear()
    c = TestClient(main.app)
    c.Session, c.tmp = Session, tmp_path
    yield c
    main.app.dependency_overrides.clear()


def body(**over):
    cur = dt.datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    start = cur.replace(hour=(cur.hour // 6) * 6) - dt.timedelta(days=1)
    b = {"center_lat": 28.61, "center_lon": 77.21, "start_time": start.isoformat(),
         "end_time": (start + dt.timedelta(hours=6)).isoformat()}
    b.update(over)
    return b


H = {"X-WRF-Password": GOOD}


def test_limits_and_estimate_routes(client):
    lim = client.get("/wrf/limits").json()
    assert lim["max_hours"] == 24 and lim["cycle_hours"] == [0, 6, 12, 18]
    assert client.get("/wrf/estimate", params=dict(dx_m=9000, e_we=100, e_sn=100, hours=6)).json()["minutes"] > 10


def test_submit_validates_then_queues_and_lists(client):
    bad = client.post("/wrf/submit", json=body(grid_dx_m=500), headers=H)
    assert bad.status_code == 400 and "grid_dx_m" in bad.json()["detail"]

    ok = client.post("/wrf/submit", json=body(label="Delhi"), headers=H)
    assert ok.status_code == 200
    job_id = ok.json()["job_id"]
    jobs = client.get("/wrf/jobs").json()
    assert jobs[0]["id"] == job_id and jobs[0]["status"] == "QUEUED" and jobs[0]["center_lat"] == 28.61
    assert client.get(f"/wrf/jobs/{job_id}").json()["e_we"] == 100
    doms = client.get("/wrf/domains").json()
    assert doms[0]["label"] == "Delhi" and doms[0]["e_we"] == 100
    assert client.get(f"/wrf/jobs/{job_id}/logs").json() == {"job_id": job_id, "lines": []}
    assert client.get("/wrf/jobs/nope/logs").status_code == 404


def test_submit_refuses_when_the_queue_is_full(client, monkeypatch):
    monkeypatch.setenv("WRF_MAX_ACTIVE", "1")
    assert client.post("/wrf/submit", json=body(), headers=H).status_code == 200
    again = client.post("/wrf/submit", json=body(), headers=H)
    assert again.status_code == 429


def test_completed_runs_and_their_volumes_are_served(client):
    import shutil

    from database.models import WrfRuns
    from volume import format as vf

    job_id = client.post("/wrf/submit", json=body(), headers=H).json()["job_id"]
    vol_dir = client.tmp / "wrf_volumes" / job_id
    vol_dir.mkdir(parents=True)
    # build two real volumes from the test fixtures
    from volume.wrf import process_wrfout

    fx = os.path.join(os.path.dirname(__file__), "fixtures")
    out = client.tmp / "out"
    out.mkdir()
    for hh in ("03", "04"):
        shutil.copy(os.path.join(fx, f"wrfout_d01_20261115_{hh}z.nc"), out / f"wrfout_d01_2026-11-15_{hh}:00:00")
    from volume.wrf import process_run

    process_run(str(out), str(vol_dir), run_id=job_id)
    with client.Session() as db:
        run = db.get(WrfRuns, job_id)
        run.status, run.finished_at = "COMPLETED", dt.datetime.now(UTC)
        db.commit()

    import routes.wrf as rw

    rw_now = rw._now
    rw._now = lambda: dt.datetime(2026, 11, 15, 3, 30, tzinfo=UTC)  # the fixtures end at 04z
    try:
        runs = client.get("/wrf/runs").json()
    finally:
        rw._now = rw_now
    assert runs[0]["id"] == job_id and runs[0]["valid_times"] == ["2026-11-15T03:00:00Z", "2026-11-15T04:00:00Z"]
    assert len(runs[0]["bbox"]) == 4
    assert client.get("/wrf/runs").json() == []  # the real clock is past the run's end: not offered

    r = client.get("/volume/wrf", params={"run_id": job_id, "time": "2026-11-15T04:10:00Z"})
    assert r.status_code == 200 and r.headers["content-encoding"] == "gzip"
    assert client.get("/volume/wrf", params={"run_id": job_id, "time": "2026-11-16T04:00:00Z"}).status_code == 404
    assert client.get("/volume/wrf").status_code == 400
    assert client.get("/volume/wrf", params={"run_id": "../etc"}).status_code == 400


def test_wrf_input_download_gives_up_on_a_stall(tmp_path, monkeypatch):
    """A stalled NOMADS connection must fail the run, not leave it RUNNING forever."""
    from scripts import download_gfs_wrf as dgw

    calls = []

    def stalled(url, dest, **kw):
        calls.append(kw.get("timeout"))
        raise TimeoutError("read timed out")

    monkeypatch.setattr(dgw, "download", stalled)
    monkeypatch.setattr(dgw.time, "sleep", lambda s: None)
    bbox = {"left": 70, "right": 80, "top": 30, "bottom": 20}
    with pytest.raises(RuntimeError):
        dgw.fetch("20261117", "00", 3, bbox, str(tmp_path))
    assert calls and all(t is not None and t <= 300 for t in calls)
    assert not list(tmp_path.iterdir())  # no partial file left
