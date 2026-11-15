"""Locate downloaded GFS / IFS files: cycles, valid times, and the file for a requested time.

Downloads are written under a temporary name and renamed when complete (see scripts/), and the
download scripts drop a ``.complete_<YYYYMMDDHH>`` marker once every hour of a cycle is on disk.
A cycle is only preferred over an older one when it is complete, so the API never switches to a
half-published cycle. If no cycle is complete yet (a fresh install), the newest partial one is used.
"""
from __future__ import annotations

import datetime as dt
import os
import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional

from fastapi import HTTPException

DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data"))
UTC = dt.timezone.utc

SOURCES = ("gfs", "ifs")
# How far a requested time may be from an available valid time before the request is refused.
TOLERANCE_H = {"gfs": 1.5, "ifs": 3.0}

_GFS_RE = re.compile(r"^gfs_(\d{8})_t(\d{2})z_f(\d{3})\.grib2$")
_GFSVOL_RE = re.compile(r"^gfsvol_(\d{8})_t(\d{2})z_f(\d{3})\.grib2$")
_IFS_RE = re.compile(r"^(\d{8})(\d{2})0000-(\d+)h-oper-fc\.grib2$")


def validate_source(model: str) -> str:
    m = model.lower()
    if m not in SOURCES:
        raise HTTPException(status_code=404, detail=f"Unknown source {model!r}; expected one of {', '.join(SOURCES)}")
    return m


def source_dir(source: str) -> str:
    return os.path.join(DATA_DIR, source.upper())


@dataclass
class Cycle:
    init: dt.datetime
    files: Dict[int, str] = field(default_factory=dict)  # forecast hour -> path
    complete: bool = False

    @property
    def hours(self) -> List[int]:
        return sorted(self.files)

    def valid_time(self, hour: int) -> dt.datetime:
        return self.init + dt.timedelta(hours=hour)


def _scan(directory: str, pattern: re.Pattern) -> Dict[dt.datetime, Dict[int, str]]:
    out: Dict[dt.datetime, Dict[int, str]] = {}
    if not os.path.isdir(directory):
        return out
    for name in os.listdir(directory):
        m = pattern.match(name)
        if not m:
            continue
        init = dt.datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H").replace(tzinfo=UTC)
        out.setdefault(init, {})[int(m.group(3))] = os.path.join(directory, name)
    return out


def list_cycles(source: str, volume: bool = False) -> List[Cycle]:
    """All cycles on disk, newest first. ``volume=True`` lists the GFS regional volume files."""
    source = validate_source(source)
    d = source_dir(source)
    pattern = _IFS_RE if source == "ifs" else (_GFSVOL_RE if volume else _GFS_RE)
    cycles = []
    for init, files in _scan(d, pattern).items():
        done = os.path.exists(os.path.join(d, f".complete_{init:%Y%m%d%H}"))
        cycles.append(Cycle(init=init, files=files, complete=done))
    return sorted(cycles, key=lambda c: c.init, reverse=True)


def latest_cycle(source: str, volume: bool = False) -> Optional[Cycle]:
    cycles = list_cycles(source, volume)
    if not cycles:
        return None
    # Volume files carry no marker of their own: they follow the main cycle's marker.
    if volume:
        main = {c.init: c.complete for c in list_cycles(source)}
        for c in cycles:
            c.complete = main.get(c.init, False)
    for c in cycles:
        if c.complete:
            return c
    return cycles[0]


def parse_time(value: Optional[str]) -> dt.datetime:
    if not value:
        return dt.datetime.now(UTC)
    try:
        t = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid time {value!r}; use ISO 8601, e.g. 2026-11-15T06:00:00Z")
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


def resolve(source: str, target: dt.datetime, volume: bool = False) -> tuple[Cycle, int, str]:
    """The (cycle, forecast hour, file path) whose valid time is nearest to ``target``.

    Raises 404 when there is no data, or when ``target`` is further from every available valid
    time than the source's tolerance (the old behaviour silently clamped to the last file).
    """
    source = validate_source(source)
    cycle = latest_cycle(source, volume)
    if cycle is None or not cycle.files:
        raise HTTPException(status_code=404, detail="No forecast data available")
    hour = min(cycle.hours, key=lambda h: abs((cycle.valid_time(h) - target).total_seconds()))
    gap_h = abs((cycle.valid_time(hour) - target).total_seconds()) / 3600.0
    if gap_h > TOLERANCE_H[source]:
        first, last = cycle.valid_time(cycle.hours[0]), cycle.valid_time(cycle.hours[-1])
        raise HTTPException(
            status_code=404,
            detail=f"{target:%Y-%m-%dT%H:%MZ} is outside the available {source.upper()} forecast "
                   f"({first:%Y-%m-%dT%H:%MZ} to {last:%Y-%m-%dT%H:%MZ}, cycle {cycle.init:%Y-%m-%dT%HZ})",
        )
    return cycle, hour, cycle.files[hour]


def iso(t: dt.datetime) -> str:
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
