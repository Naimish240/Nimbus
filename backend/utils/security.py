"""Secrets, CORS origins, client IPs and the rate limiter.

Nothing here has a built-in default for a secret: a missing WRF_RUN_PASSWORD stops the server.
"""
from __future__ import annotations

import hmac
import ipaddress
import os
import time
from collections import OrderedDict, deque
from typing import Deque, Iterable, Optional, Sequence

from fastapi import Header, HTTPException, Request

# The value that used to be the default in the compose file and .env.example. It is in git
# history, so it is refused even if someone sets it on purpose.
LEAKED_PASSWORDS = {"supersecret_wrf_run_123"}
MIN_PASSWORD_LENGTH = 12

DEFAULT_ORIGINS = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://localhost:5175",
    "http://localhost:5176",
    "http://localhost",
    "https://localhost",
    "capacitor://localhost",
    "null",  # Android WebView sends Origin: null for local assets
    "http://10.58.32.175:5173",
    "http://10.58.32.175:5174",
    "http://10.58.32.175:5175",
    "http://10.58.32.175:5176",
    "http://100.64.1.134:5176",
]


# backend/.env (override with NIMBUS_ENV_FILE). The WRF password is read from it on every check,
# so changing it there takes effect without a restart; the environment is the fallback.
ENV_FILE = os.getenv("NIMBUS_ENV_FILE") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env")


def _password_from_env_file() -> str:
    try:
        from dotenv import dotenv_values

        return (dotenv_values(ENV_FILE).get("WRF_RUN_PASSWORD") or "").strip()
    except Exception:  # noqa: BLE001 - unreadable file: fall back to the environment
        return ""


def require_wrf_password() -> str:
    """The configured WRF password (backend/.env first, then the environment), or RuntimeError if
    it is unset, short, or the leaked default."""
    value = _password_from_env_file() or os.getenv("WRF_RUN_PASSWORD", "")
    if not value:
        raise RuntimeError(
            "WRF_RUN_PASSWORD is not set. Set it to a random secret, for example: "
            "python -c \"import secrets; print(secrets.token_urlsafe(32))\""
        )
    if value in LEAKED_PASSWORDS:
        raise RuntimeError("WRF_RUN_PASSWORD is the old default from the repository; choose a new secret")
    if len(value) < MIN_PASSWORD_LENGTH:
        raise RuntimeError(f"WRF_RUN_PASSWORD must be at least {MIN_PASSWORD_LENGTH} characters")
    return value


def allowed_origins() -> list[str]:
    """Default origins plus ALLOWED_ORIGINS (comma separated). A wildcard is refused."""
    origins = list(DEFAULT_ORIGINS)
    for raw in os.getenv("ALLOWED_ORIGINS", "").split(","):
        origin = raw.strip().rstrip("/")
        if not origin:
            continue
        if origin == "*":
            raise RuntimeError("ALLOWED_ORIGINS must list origins explicitly; '*' is not allowed")
        if origin not in origins:
            origins.append(origin)
    return origins


class AttemptLimiter:
    """Sliding-window counter per key, with bounded memory: expired keys are dropped and the
    number of tracked keys is capped (oldest first)."""

    def __init__(self, limit: int, window_s: float = 60.0, max_keys: int = 10_000):
        self.limit = limit
        self.window = window_s
        self.max_keys = max_keys
        self._hits: "OrderedDict[str, Deque[float]]" = OrderedDict()
        self._last_sweep = 0.0

    def _sweep(self, now: float) -> None:
        if now - self._last_sweep < self.window:
            return
        self._last_sweep = now
        for key in [k for k, q in self._hits.items() if not q or now - q[-1] >= self.window]:
            del self._hits[key]

    def count(self, key: str, now: Optional[float] = None) -> int:
        now = time.monotonic() if now is None else now
        q = self._hits.get(key)
        if not q:
            return 0
        while q and now - q[0] >= self.window:
            q.popleft()
        return len(q)

    def blocked(self, key: str, now: Optional[float] = None) -> bool:
        return self.count(key, now) >= self.limit

    def record(self, key: str, now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        self._sweep(now)
        q = self._hits.get(key)
        if q is None:
            q = self._hits[key] = deque()
            while len(self._hits) > self.max_keys:
                self._hits.popitem(last=False)
        else:
            self._hits.move_to_end(key)
        q.append(now)

    def allow(self, key: str, now: Optional[float] = None) -> bool:
        """Record a request and say whether it is within the limit."""
        now = time.monotonic() if now is None else now
        if self.blocked(key, now):
            return False
        self.record(key, now)
        return True


def parse_trusted_proxies(raw: str) -> list:
    nets = []
    for part in raw.split(","):
        part = part.strip()
        if part:
            nets.append(ipaddress.ip_network(part, strict=False))
    return nets


def _in(nets: Sequence, ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(addr in n for n in nets)


def client_ip(peer: str, forwarded_for: Optional[str], trusted: Sequence) -> str:
    """The client's address. X-Forwarded-For is only believed when the direct peer is a trusted
    proxy, and then the right-most entry that is not itself a trusted proxy is used (a client can
    put anything on the left)."""
    if not forwarded_for or not _in(trusted, peer):
        return peer
    for entry in reversed([e.strip() for e in forwarded_for.split(",") if e.strip()]):
        if not _in(trusted, entry):
            return entry
    return peer


# Failed password attempts per client address, for the WRF routes.
_auth_failures = AttemptLimiter(limit=5, window_s=600.0)


def trusted_proxies() -> list:
    return parse_trusted_proxies(os.getenv("TRUSTED_PROXIES", ""))


def request_ip(request: Request) -> str:
    peer = request.client.host if request.client else "unknown"
    return client_ip(peer, request.headers.get("x-forwarded-for"), trusted_proxies())


def require_wrf_auth(request: Request, x_wrf_password: Optional[str] = Header(default=None)) -> None:
    """FastAPI dependency: the WRF password must arrive in the X-WRF-Password header (never in the
    URL, which ends up in access logs). Repeated failures from one address are throttled."""
    ip = request_ip(request)
    if _auth_failures.blocked(ip):
        raise HTTPException(status_code=429, detail="Too many failed attempts. Try again later.")
    try:
        expected = require_wrf_password()
    except RuntimeError:
        raise HTTPException(status_code=503, detail="WRF is not configured on this server")
    supplied = x_wrf_password or ""
    if not hmac.compare_digest(supplied.encode(), expected.encode()):
        _auth_failures.record(ip)
        raise HTTPException(status_code=401, detail="Invalid execution password")
