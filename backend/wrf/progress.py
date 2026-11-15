"""Progress from run_wrf.sh's STAGE lines and WRF's rsl log."""
from __future__ import annotations

import datetime as dt
import re
from typing import Optional

# Share of the bar per stage; wrf.exe takes the rest and is measured by model time.
STAGE_END_PCT = {"geogrid": 3.0, "ungrib": 6.0, "metgrid": 10.0, "real": 14.0}
WRF_START_PCT = 14.0
_TIMING = re.compile(r"Timing for main: time (\d{4}-\d\d-\d\d_\d\d:\d\d:\d\d) on domain\s+1")
_STAGE = re.compile(r"^STAGE (\w+) (start|done)\b", re.M)


def stage_progress(log_text: str) -> Optional[float]:
    """Percent from the furthest finished stage in run.log (None if no stage line yet)."""
    pct = None
    for name, what in _STAGE.findall(log_text):
        if what == "done" and name in STAGE_END_PCT:
            pct = max(pct or 0.0, STAGE_END_PCT[name])
    return pct


def wrf_progress(rsl_text: str, start: dt.datetime, end: dt.datetime) -> Optional[float]:
    """Percent from the latest 'Timing for main' model time in rsl.out.0000."""
    last = None
    for m in _TIMING.finditer(rsl_text):
        last = m.group(1)
    if last is None:
        return None
    t = dt.datetime.strptime(last, "%Y-%m-%d_%H:%M:%S").replace(tzinfo=dt.timezone.utc)
    s = start if start.tzinfo else start.replace(tzinfo=dt.timezone.utc)
    e = end if end.tzinfo else end.replace(tzinfo=dt.timezone.utc)
    frac = (t - s).total_seconds() / max(1.0, (e - s).total_seconds())
    return round(WRF_START_PCT + (100.0 - WRF_START_PCT) * max(0.0, min(1.0, frac)), 1)


def tail_text(path: str, max_bytes: int = 200_000) -> str:
    """The end of a possibly large log file, '' if it does not exist."""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - max_bytes))
            return f.read().decode("utf-8", errors="replace")
    except OSError:
        return ""
