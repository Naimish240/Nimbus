import pytest


@pytest.fixture(autouse=True)
def _fresh_rate_limits():
    """The app is built once per test run, so its request counters would leak between tests."""
    from utils import rate_limiter, security

    rate_limiter.limiter._hits.clear()
    security._auth_failures._hits.clear()
    yield
