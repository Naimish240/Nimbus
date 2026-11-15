from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from utils.security import AttemptLimiter, request_ip


class IPRateLimitMiddleware(BaseHTTPMiddleware):
    """Per-client request limit. The client address comes from `request_ip`, which only trusts
    X-Forwarded-For when the connection is from a proxy listed in TRUSTED_PROXIES."""

    def __init__(self, app, requests_per_minute=100):
        super().__init__(app)
        self.limiter = AttemptLimiter(limit=requests_per_minute, window_s=60.0)

    async def dispatch(self, request: Request, call_next):
        if not self.limiter.allow(request_ip(request)):
            return JSONResponse(
                status_code=429,
                content={"detail": "Too Many Requests. Rate limit exceeded."},
                headers={"Retry-After": "60"},
            )
        return await call_next(request)
