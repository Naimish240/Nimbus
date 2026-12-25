"""Secrets, CORS, client IP trust and rate limiting."""
import datetime as dt
import pytest
from fastapi.testclient import TestClient

from utils import security
from utils.security import AttemptLimiter, client_ip, parse_trusted_proxies

GOOD = "a-long-enough-test-secret-1234"


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.setenv("WRF_RUN_PASSWORD", GOOD)
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    monkeypatch.delenv("TRUSTED_PROXIES", raising=False)
    security._auth_failures._hits.clear()


# ── password ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("value", ["", "short", "supersecret_wrf_run_123"])
def test_bad_passwords_refused(monkeypatch, value):
    monkeypatch.setenv("WRF_RUN_PASSWORD", value)
    with pytest.raises(RuntimeError):
        security.require_wrf_password()


def test_unset_password_refused(monkeypatch):
    monkeypatch.delenv("WRF_RUN_PASSWORD")
    with pytest.raises(RuntimeError, match="not set"):
        security.require_wrf_password()


def test_server_will_not_start_without_password(monkeypatch):
    import main

    monkeypatch.delenv("WRF_RUN_PASSWORD")
    monkeypatch.setattr(main, "start_scheduler", lambda: None)
    with pytest.raises(RuntimeError):
        with TestClient(main.app):
            pass


def _client():
    import main

    return TestClient(main.app)


def test_cancel_needs_header_and_ignores_query_password(monkeypatch):
    import routes.wrf as wrf

    monkeypatch.setattr(wrf, "cancel_job", lambda job_id: True)
    c = _client()
    # the old way: password in the URL
    assert c.post(f"/wrf/jobs/abc/cancel?password={GOOD}").status_code == 401
    assert c.post("/wrf/jobs/abc/cancel", headers={"X-WRF-Password": "wrong-password-xx"}).status_code == 401
    ok = c.post("/wrf/jobs/abc/cancel", headers={"X-WRF-Password": GOOD})
    assert ok.status_code == 200


def test_submit_needs_header(monkeypatch):
    import routes.wrf as wrf

    queued = []
    monkeypatch.setattr(wrf, "submit_job", lambda cfg: queued.append(cfg))
    # Yesterday's 00Z: a fixed date would grow too old for the GFS archive.
    start = dt.datetime.now(dt.timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0, tzinfo=None)
    start -= dt.timedelta(days=1)
    body = {
        "domain_id": "d", "seed_model": "gfs", "center_lat": 28.6, "center_lon": 77.2,
        "start_time": start.isoformat(), "end_time": (start + dt.timedelta(hours=6)).isoformat(),
    }
    c = _client()
    assert c.post("/wrf/submit", json=body).status_code == 401
    assert not queued
    assert c.post("/wrf/submit", json=body, headers={"X-WRF-Password": GOOD}).status_code == 200
    assert len(queued) == 1


def test_repeated_wrong_passwords_are_throttled():
    c = _client()
    codes = [c.post("/wrf/jobs/x/cancel", headers={"X-WRF-Password": "nope-nope-nope"}).status_code for _ in range(7)]
    assert codes[:5] == [401] * 5 and codes[5:] == [429, 429]
    # even the right password is refused while throttled
    assert c.post("/wrf/jobs/x/cancel", headers={"X-WRF-Password": GOOD}).status_code == 429


# ── CORS ────────────────────────────────────────────────────────────────────

def test_cors_allows_listed_origin_only():
    c = _client()
    ok = c.get("/", headers={"Origin": "http://localhost:5173"})
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert "access-control-allow-credentials" not in ok.headers
    bad = c.get("/", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in bad.headers


def test_preflight_allows_password_header():
    c = _client()
    r = c.options(
        "/wrf/submit",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-wrf-password,content-type",
        },
    )
    assert r.status_code == 200


def test_allowed_origins_env_and_wildcard(monkeypatch):
    monkeypatch.setenv("ALLOWED_ORIGINS", "https://a.example/, https://b.example ,")
    o = security.allowed_origins()
    assert "https://a.example" in o and "https://b.example" in o and "http://localhost:5173" in o
    monkeypatch.setenv("ALLOWED_ORIGINS", "*")
    with pytest.raises(RuntimeError):
        security.allowed_origins()


# ── client IP and rate limit ────────────────────────────────────────────────

def test_forwarded_for_ignored_unless_peer_is_trusted():
    assert client_ip("203.0.113.9", "1.2.3.4", []) == "203.0.113.9"
    trusted = parse_trusted_proxies("10.0.0.0/8")
    assert client_ip("203.0.113.9", "1.2.3.4", trusted) == "203.0.113.9"  # peer not a proxy
    assert client_ip("10.0.0.2", "1.2.3.4", trusted) == "1.2.3.4"


def test_spoofed_left_entries_do_not_change_the_client():
    trusted = parse_trusted_proxies("10.0.0.0/8")
    # client sent "9.9.9.9"; the proxy appended the real address it saw
    assert client_ip("10.0.0.2", "9.9.9.9, 198.51.100.7", trusted) == "198.51.100.7"
    # a chain of trusted proxies is skipped from the right
    assert client_ip("10.0.0.2", "198.51.100.7, 10.0.0.5", trusted) == "198.51.100.7"


def test_limiter_blocks_then_recovers():
    lim = AttemptLimiter(limit=3, window_s=60)
    assert [lim.allow("a", now=t) for t in (0, 1, 2)] == [True] * 3
    assert lim.allow("a", now=3) is False
    assert lim.allow("b", now=3) is True
    assert lim.allow("a", now=61) is True


def test_limiter_evicts_old_ips_and_caps_memory():
    lim = AttemptLimiter(limit=5, window_s=60, max_keys=100)
    for i in range(500):
        lim.record(f"ip{i}", now=0)
    assert len(lim._hits) <= 100
    lim.record("late", now=1000)  # triggers a sweep: everything older than the window goes
    assert list(lim._hits) == ["late"]


def test_middleware_limits_by_peer_not_spoofed_header():
    from utils.rate_limiter import REQUESTS_PER_MINUTE
    import main

    # starlette's TestClient peer is "testclient"; spoofing X-Forwarded-For must not give a fresh bucket
    c = TestClient(main.app)
    codes = []
    for i in range(REQUESTS_PER_MINUTE + 5):
        codes.append(c.get("/", headers={"X-Forwarded-For": f"203.0.113.{i % 250}"}).status_code)
    assert 429 in codes
