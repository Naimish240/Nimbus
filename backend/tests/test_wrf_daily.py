"""Daily WRF over a standing location: password-gated location, one run per day, seed cleanup."""
import datetime as dt
import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database.database import Base
from database.models import WrfRuns
from utils import security
from wrf import daily
from wrf import orchestrator as orch
from wrf import settings as cfg

PASSWORD = "test-password-for-daily-wrf"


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
    security._auth_failures._hits.clear() if hasattr(security._auth_failures, "_hits") else None

    class E:
        pass

    e = E()
    e.Session, e.data, e.env_file = Session, tmp_path, env_file
    return e


def now_after_cycle():
    """Today's 00Z is published: a time well after 04:30 UTC (and recent enough for validation)."""
    today = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    return today.replace(hour=6) if today.hour >= 6 else today.replace(hour=6) - dt.timedelta(days=1)


def runs(env):
    with env.Session() as db:
        out = db.query(WrfRuns).all()
        for r in out:
            db.expunge(r)
        return out


def test_latest_cycle_waits_until_published():
    day = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)
    assert daily.latest_cycle(day.replace(hour=3)) == day - dt.timedelta(days=1)
    assert daily.latest_cycle(day.replace(hour=5)) == day


def test_daily_hours_capped_and_whole_steps(monkeypatch):
    monkeypatch.setenv("WRF_MAX_HOURS", "24")
    assert daily.daily_hours() == 24
    monkeypatch.setenv("WRF_DAILY_HOURS", "48")
    assert daily.daily_hours() == 24
    monkeypatch.setenv("WRF_DAILY_HOURS", "13")
    assert daily.daily_hours() == 12


def test_nothing_runs_without_a_location(env):
    assert daily.ensure_daily_run(now_after_cycle()) is None
    assert runs(env) == []


def test_one_run_per_day_for_the_stored_location(env):
    daily.save_location(28.61, 77.21)
    t = now_after_cycle()
    first = daily.ensure_daily_run(t)
    assert first is not None
    again = daily.ensure_daily_run(t + dt.timedelta(hours=3))
    assert again == first  # same cycle and place: no second run
    (run,) = runs(env)
    assert run.config["label"] == "daily" and run.config["nest"] is True
    assert run.init_time == daily.latest_cycle(t).strftime("%Y%m%d%H")
    assert run.duration_h == 24
    # The next day the same location gets a new run.
    nxt = daily.ensure_daily_run(t + dt.timedelta(days=1))
    assert nxt not in (None, first)


def test_new_location_replaces_the_old_one(env):
    t = now_after_cycle()
    daily.save_location(28.61, 77.21)
    old = daily.ensure_daily_run(t)
    daily.save_location(19.07, 72.88)
    new = daily.ensure_daily_run(t)
    assert new != old
    by_id = {r.id: r for r in runs(env)}
    assert by_id[old].status == "CANCELLED"  # it was still queued
    assert by_id[new].config["center_lat"] == pytest.approx(19.07)


def test_completed_daily_run_deletes_earlier_seeds(env):
    t = now_after_cycle()
    daily.save_location(28.61, 77.21)
    yesterday = daily.ensure_daily_run(t - dt.timedelta(days=1))
    today = daily.ensure_daily_run(t)
    for rid in (yesterday, today):
        os.makedirs(os.path.join(cfg.run_dir(rid), "input"))
    old_manual = env.data / "wrf_input" / "20200101_00z"
    old_manual.mkdir(parents=True)
    daily.after_success(today)
    assert not os.path.exists(os.path.join(cfg.run_dir(yesterday), "input"))
    assert os.path.exists(os.path.join(cfg.run_dir(today), "input"))
    assert not old_manual.exists()


def client():
    from routes import wrf as wrf_routes

    app = FastAPI()
    app.include_router(wrf_routes.router)
    return TestClient(app)


def test_location_needs_the_password_from_the_env_file(env):
    c = client()
    body = {"center_lat": 28.61, "center_lon": 77.21}
    assert c.post("/wrf/daily/location", json=body).status_code == 401
    assert c.post("/wrf/daily/location", json=body, headers={"X-WRF-Password": "wrong-password-xx"}).status_code == 401
    assert daily.load_location() is None
    r = c.post("/wrf/daily/location", json=body, headers={"X-WRF-Password": PASSWORD})
    assert r.status_code == 200, r.text
    assert daily.load_location()["center_lat"] == pytest.approx(28.61)
    # Changing the password in .env takes effect without a restart.
    env.env_file.write_text("WRF_RUN_PASSWORD=another-password-123\n")
    assert c.post("/wrf/daily/location", json=body, headers={"X-WRF-Password": PASSWORD}).status_code == 401
    assert c.get("/wrf/daily").json()["location"]["center_lon"] == pytest.approx(77.21)


def test_daily_run_can_be_turned_off(env):
    c = client()
    h = {"X-WRF-Password": PASSWORD}
    job = c.post("/wrf/daily/location", json={"center_lat": 28.61, "center_lon": 77.21}, headers=h).json()["job_id"]
    assert c.post("/wrf/daily/stop").status_code == 401
    assert daily.load_location() is not None
    assert c.post("/wrf/daily/stop", headers=h).json() == {"location": None, "cancelled": [job]}
    assert c.get("/wrf/daily").json()["location"] is None
    assert daily.ensure_daily_run() is None  # nothing is queued on later days
    assert c.post("/wrf/daily/stop", headers=h).json()["cancelled"] == []  # harmless twice
