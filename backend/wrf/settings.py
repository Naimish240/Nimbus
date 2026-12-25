"""WRF settings that differ between the laptop and the server. All come from the environment, so
no code change is needed to move a deployment.

  WRF_IMAGE        i-WRF image (pinned tag)                      ncar/iwrf:20241203
  HOST_DATA_DIR    what the Docker daemon mounts as /data: an absolute HOST path, or the NAME of a
                   Docker volume that is also mounted at /app/data in the backend container.
                   Required when the backend itself runs in a container.   default: backend/data
  WRF_NPROCS       MPI ranks                                      4
  WRF_CPUS         CPU limit for the container (0 = none)         = WRF_NPROCS
  WRF_MEM_LIMIT    memory limit (0 = none)                        8g
                   Some hosts (Docker inside LXC, kernels without memory accounting) cannot
                   apply limits; a run then retries once without them (see orchestrator._launch).
  WRF_SHM_SIZE     /dev/shm (Intel MPI needs it)                  4G
  WRF_MAX_HOURS    longest run                                    30
  WRF_MAX_POINTS   largest e_we * e_sn                            22500 (150 x 150)
  WRF_MAX_ACTIVE   queued + running jobs accepted                 5
  WRF_KEEP_RUNS    finished runs whose files are kept             5
  WRF_OUTPUT_MINUTES  minutes between output times: 15, 30 or 60  15
                   Disk use and post-processing grow with the number of times; the model's own
                   run time hardly changes.
  WRF_AUTO_STAGE   download missing GFS input when a job starts   1
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import Optional

from wrf.namelist_generator import DEFAULT_OUTPUT_MINUTES, OUTPUT_MINUTES_CHOICES

logger = logging.getLogger(__name__)

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DATA_DIR = os.path.join(BACKEND_DIR, "data")
# Where the data directory appears inside the WRF container.
CONTAINER_DATA = "/data"
GEOG_SUBDIR = "geog/WPS_GEOG_LOW_RES"


# Explicit "no limit". Unset or empty means the default (docker compose passes "" when unset).
_OFF = ("0", "none", "off", "no", "false")


def _limit_cpus(raw: Optional[str], nprocs: int) -> Optional[float]:
    if raw is None or not raw.strip():
        return float(nprocs)
    return None if raw.strip().lower() in _OFF else float(raw)


def _limit_mem(raw: Optional[str]) -> Optional[str]:
    if raw is None or not raw.strip():
        return "8g"
    return None if raw.strip().lower() in _OFF else raw.strip()


def _int(name: str, default: int) -> int:
    raw = os.getenv(name)
    return int(raw) if raw else default


def _output_minutes() -> int:
    """WRF_OUTPUT_MINUTES; a value WRF output cannot use falls back to the default with a warning."""
    raw = (os.getenv("WRF_OUTPUT_MINUTES") or "").strip()
    if not raw:
        return DEFAULT_OUTPUT_MINUTES
    if raw.isdigit() and int(raw) in OUTPUT_MINUTES_CHOICES:
        return int(raw)
    logger.warning("WRF_OUTPUT_MINUTES=%r is not one of %s; using %d", raw, OUTPUT_MINUTES_CHOICES,
                   DEFAULT_OUTPUT_MINUTES)
    return DEFAULT_OUTPUT_MINUTES


@dataclass(frozen=True)
class WrfSettings:
    image: str
    host_data: str
    nprocs: int
    cpus: Optional[float]      # None: no CPU limit
    mem_limit: Optional[str]   # None: no memory limit
    shm_size: str
    max_hours: int
    max_points: int
    max_active: int
    keep_runs: int
    auto_stage: bool
    output_minutes: int = DEFAULT_OUTPUT_MINUTES


def load() -> WrfSettings:
    nprocs = _int("WRF_NPROCS", 4)
    return WrfSettings(
        image=os.getenv("WRF_IMAGE", "ncar/iwrf:20241203"),
        host_data=os.getenv("HOST_DATA_DIR") or DATA_DIR,
        nprocs=nprocs,
        cpus=_limit_cpus(os.getenv("WRF_CPUS"), nprocs),
        mem_limit=_limit_mem(os.getenv("WRF_MEM_LIMIT", "8g")),
        shm_size=os.getenv("WRF_SHM_SIZE", "4G"),
        max_hours=_int("WRF_MAX_HOURS", 30),
        max_points=_int("WRF_MAX_POINTS", 150 * 150),
        max_active=_int("WRF_MAX_ACTIVE", 5),
        keep_runs=_int("WRF_KEEP_RUNS", 5),
        auto_stage=os.getenv("WRF_AUTO_STAGE", "1") != "0",
        output_minutes=_output_minutes(),
    )


def run_dir(job_id: str) -> str:
    return os.path.join(DATA_DIR, "wrf_runs", job_id)


def volume_dir(job_id: str) -> str:
    return os.path.join(DATA_DIR, "wrf_volumes", job_id)
