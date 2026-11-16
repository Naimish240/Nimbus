import pytest


@pytest.fixture(autouse=True)
def _fresh_rate_limits():
    """The app is built once per test run, so its request counters would leak between tests."""
    from utils import rate_limiter, security

    rate_limiter.limiter._hits.clear()
    security._auth_failures._hits.clear()
    yield


@pytest.fixture(autouse=True)
def _no_real_env_file(tmp_path_factory, monkeypatch):
    """The WRF password is read from backend/.env first; tests must not see the developer's real
    one. Tests that want a password in a file point security.ENV_FILE at their own."""
    from utils import security

    monkeypatch.setattr(security, "ENV_FILE", str(tmp_path_factory.mktemp("noenv") / ".env"))
    yield
