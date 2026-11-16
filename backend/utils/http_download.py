"""Downloads that cannot hang.

`urllib.request.urlretrieve` has no timeout: one stalled connection to NOMADS or ECMWF blocked
the whole forecast download indefinitely (seen on 2026-11-16, stuck for 30+ minutes on one
file). This streams with a per-read timeout and retries with back-off.
"""
from __future__ import annotations

import os
import shutil
import time
import urllib.error
import urllib.request

DEFAULT_TIMEOUT_S = 120     # longest wait for the next chunk of data
DEFAULT_ATTEMPTS = 3


def download(url: str, dest: str, timeout: float = DEFAULT_TIMEOUT_S,
             attempts: int = DEFAULT_ATTEMPTS, backoff_s: float = 10.0) -> None:
    """Fetch url into dest. Raises the last error after `attempts` tries; HTTP 4xx (other than
    429) is not retried, since the file does not exist (yet). A partial file is removed."""
    last: Exception | None = None
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r, open(dest, "wb") as f:
                shutil.copyfileobj(r, f, length=1 << 20)
            return
        except urllib.error.HTTPError as e:
            last = e
            if 400 <= e.code < 500 and e.code != 429:
                break
        except Exception as e:  # noqa: BLE001 - timeouts, resets, DNS hiccups: retry
            last = e
        if os.path.exists(dest):
            os.remove(dest)
        if attempt + 1 < attempts:
            time.sleep(backoff_s * (attempt + 1))
    if os.path.exists(dest):
        os.remove(dest)
    assert last is not None
    raise last
