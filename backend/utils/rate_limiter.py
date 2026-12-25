from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from utils.security import AttemptLimiter, request_ip


# The limiter lives at module level so tests can reset it (the app is built once per process).
# Playing a WRF run in 3D takes up to about 170 a minute: 33 steps, each with three WRF levels, and a
# GFS volume and profile.
REQUESTS_PER_MINUTE = 240
limiter = AttemptLimiter(limit=REQUESTS_PER_MINUTE, window_s=60.0)


class IPRateLimitMiddleware(BaseHTTPMiddleware):
    """Per-client request limit. The client address comes from `request_ip`, which only trusts
    X-Forwarded-For when the connection is from a proxy listed in TRUSTED_PROXIES."""

    def __init__(self, app, requests_per_minute=REQUESTS_PER_MINUTE):
        super().__init__(app)
        self.limiter = limiter if requests_per_minute == REQUESTS_PER_MINUTE else AttemptLimiter(
            limit=requests_per_minute, window_s=60.0
        )

    async def dispatch(self, request: Request, call_next):
        if not self.limiter.allow(request_ip(request)):
            return JSONResponse(
                status_code=429,
                content={"detail": "Too Many Requests. Rate limit exceeded."},
                headers={"Retry-After": "60"},
            )
        return await call_next(request)
