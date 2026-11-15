"""WRF settings that differ between the laptop and the server. All come from the environment, so
no code change is needed to move a deployment.

  WRF_IMAGE        i-WRF image (pinned tag)                      ncar/iwrf:20241203
  HOST_DATA_DIR    what the Docker daemon mounts as /data: an absolute HOST path, or the NAME of a
                   Docker volume that is also mounted at /app/data in the backend container.
                   Required when the backend itself runs in a container.   default: backend/data
  WRF_NPROCS       MPI ranks                                      4
  WRF_CPUS         CPU limit for the container                    = WRF_NPROCS
  WRF_MEM_LIMIT    memory limit                                   8g
  WRF_SHM_SIZE     /dev/shm (Intel MPI needs it)                  4G
  WRF_MAX_HOURS    longest run                                    24
  WRF_MAX_POINTS   largest e_we * e_sn                            22500 (150 x 150)
  WRF_MAX_ACTIVE   queued + running jobs accepted                 5
  WRF_KEEP_RUNS    finished runs whose files are kept             5
  WRF_AUTO_STAGE   download missing GFS input when a job starts   1
"""
from __future__ import annotations

import os
from dataclasses import dataclass

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DATA_DIR = os.path.join(BACKEND_DIR, "data")
# Where the data directory appears inside the WRF container.
CONTAINER_DATA = "/data"
GEOG_SUBDIR = "geog/WPS_GEOG_LOW_RES"


def _int(name: str, default: int) -> int:
    raw = os.getenv(name)
    return int(raw) if raw else default


@dataclass(frozen=True)
class WrfSettings:
    image: str
    host_data: str
    nprocs: int
    cpus: float
    mem_limit: str
    shm_size: str
    max_hours: int
    max_points: int
    max_active: int
    keep_runs: int
    auto_stage: bool


def load() -> WrfSettings:
    nprocs = _int("WRF_NPROCS", 4)
    return WrfSettings(
        image=os.getenv("WRF_IMAGE", "ncar/iwrf:20241203"),
        host_data=os.getenv("HOST_DATA_DIR") or DATA_DIR,
        nprocs=nprocs,
        cpus=float(os.getenv("WRF_CPUS") or nprocs),
        mem_limit=os.getenv("WRF_MEM_LIMIT", "8g"),
        shm_size=os.getenv("WRF_SHM_SIZE", "4G"),
        max_hours=_int("WRF_MAX_HOURS", 24),
        max_points=_int("WRF_MAX_POINTS", 150 * 150),
        max_active=_int("WRF_MAX_ACTIVE", 5),
        keep_runs=_int("WRF_KEEP_RUNS", 5),
        auto_stage=os.getenv("WRF_AUTO_STAGE", "1") != "0",
    )


def run_dir(job_id: str) -> str:
    return os.path.join(DATA_DIR, "wrf_runs", job_id)


def volume_dir(job_id: str) -> str:
    return os.path.join(DATA_DIR, "wrf_volumes", job_id)
