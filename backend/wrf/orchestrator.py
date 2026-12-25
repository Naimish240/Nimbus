"""Runs WRF jobs in sibling i-WRF containers, one at a time.

Flow: submit_job -> DB row (QUEUED, full config stored) -> worker thread -> prepare run dir ->
stage GFS input -> launch the container running run_wrf.sh -> follow progress -> post-process the
wrfout files into volumes -> COMPLETED. Restarts are handled by `recover_jobs`.

Only this module touches Docker. Tests replace `get_docker_client`.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import queue
import shutil
import threading
import time
import traceback
import uuid
from typing import Any, Dict, Optional

try:
    import docker
except ImportError:  # pragma: no cover - requirements pin it
    docker = None

from database.database import SessionLocal
from database.models import WrfDomains, WrfRuns, get_utc_now
from wrf import progress as prog
from wrf import settings as cfg
from wrf.prepare_run import prepare_run_dir
from wrf.staging import StagingError, stage_inputs

logger = logging.getLogger(__name__)

ACTIVE = ("QUEUED", "RUNNING")
POLL_S = 5.0

_queue: "queue.Queue[str]" = queue.Queue()
_worker: Optional[threading.Thread] = None
_worker_lock = threading.Lock()
# Only one WRF container runs at a time, including one re-attached after a restart.
_exec_lock = threading.Lock()


# ── Docker ─────────────────────────────────────────────────────────────────

def get_docker_client():
    if docker is None:
        raise RuntimeError("the docker package is not installed")
    return docker.from_env()


def _ensure_image(client, image: str) -> None:
    try:
        client.images.get(image)
    except Exception:  # noqa: BLE001 - docker.errors.ImageNotFound, or any lookup failure
        repo, _, tag = image.partition(":")
        logger.info("Pulling %s", image)
        client.images.pull(repo, tag=tag or "latest")


def _container_name(job_id: str) -> str:
    return f"nimbus-wrf-{job_id[:8]}"


SEED_RUN_ENV = {
    "gfs": {"VTABLE": "Vtable.GFS", "GRIB_GLOB": "gfs.*"},
    # Shipped in the run directory by prepare_run (wrf/vtables/).
    "ifs": {"VTABLE": "Vtable.IFS_OPEN", "GRIB_GLOB": "ifs.t*z.f*.grib2"},
}


def _launch(client, job_id: str, s: cfg.WrfSettings, seed: str = "gfs"):
    """Start the container. `/data` is the shared data directory, so every path inside is the
    same as under backend/data."""
    run = f"{cfg.CONTAINER_DATA}/wrf_runs/{job_id}"
    env = {
        "RUN_DIR": run,
        "INPUT_DIR": f"{run}/input",
        "TABLE_CACHE": f"{cfg.CONTAINER_DATA}/wrf_cache",
        "NPROCS": str(s.nprocs),
        **SEED_RUN_ENV.get(seed, SEED_RUN_ENV["gfs"]),
    }
    # tee keeps a log on the shared volume that the API can read while the job runs.
    command = ["/bin/bash", "-c", f"set -o pipefail; /bin/bash {run}/run_wrf.sh 2>&1 | tee -a {run}/run.log"]
    _ensure_image(client, s.image)
    run_kwargs: Dict[str, Any] = {
        "image": s.image,
        "command": command,
        "name": _container_name(job_id),
        "environment": env,
        "volumes": {s.host_data: {"bind": cfg.CONTAINER_DATA, "mode": "rw"}},
        "user": f"{os.getuid()}:{os.getgid()}",
        "shm_size": s.shm_size,
        "labels": {"nimbus.wrf.job": job_id},
        "detach": True,
        "remove": False,
    }
    limits: Dict[str, Any] = {}
    if s.cpus:
        limits["nano_cpus"] = int(s.cpus * 1e9)
    if s.mem_limit:
        limits["mem_limit"] = s.mem_limit
    try:
        return client.containers.run(**run_kwargs, **limits)
    except Exception as e:  # noqa: BLE001 - only cgroup-limit failures are retried
        if not limits or not _is_cgroup_limit_error(e):
            raise
        # Docker created the container but the host cannot apply the limits: Docker's cgroup has
        # no memory/cpu controller (seen with Docker inside an LXC container). Run without them.
        _log(cfg.run_dir(job_id), "This server cannot apply CPU/memory limits to containers (its cgroups "
             "lack the controller); running WRF without them. Set WRF_MEM_LIMIT=0 and WRF_CPUS=0 to skip "
             "this retry, or enable the memory controller on the host.")
        logger.warning("Job %s: the host cannot apply container limits (%s); retrying without", job_id, e)
        _remove_by_name(client, _container_name(job_id))
        return client.containers.run(**run_kwargs)


def _is_cgroup_limit_error(e: Exception) -> bool:
    """Docker's start failed because a cgroup limit file is missing, e.g.
    'openat2 /sys/fs/cgroup/docker/<id>/memory.max: no such file or directory'."""
    msg = str(e)
    return "cgroup" in msg and any(k in msg for k in ("memory.", "cpu.", "cpuset.", "pids."))


def _remove_by_name(client, name: str) -> None:
    try:
        client.containers.get(name).remove(force=True)
    except Exception:  # noqa: BLE001 - already gone
        pass


# ── Database helpers ───────────────────────────────────────────────────────

def _jsonable(config: Dict[str, Any]) -> Dict[str, Any]:
    return {k: (v.isoformat() if isinstance(v, dt.datetime) else v) for k, v in config.items()}


def _revive(stored: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(stored)
    for k in ("start_time", "end_time"):
        v = out.get(k)
        if isinstance(v, str):
            t = dt.datetime.fromisoformat(v)
            out[k] = t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)
    return out


def _status(job_id: str) -> Optional[str]:
    with SessionLocal() as db:
        run = db.get(WrfRuns, job_id)
        return run.status if run else None


def _update(job_id: str, only_if: tuple = (), **fields) -> bool:
    """Update a run; with `only_if`, only while its status is one of those (so a finished or
    cancelled job is never overwritten)."""
    with SessionLocal() as db:
        run = db.get(WrfRuns, job_id)
        if run is None or (only_if and run.status not in only_if):
            return False
        for k, v in fields.items():
            setattr(run, k, v)
        db.commit()
        return True


def active_count() -> int:
    with SessionLocal() as db:
        return db.query(WrfRuns).filter(WrfRuns.status.in_(ACTIVE)).count()


# ── Public API ─────────────────────────────────────────────────────────────

def submit_job(job_config: Dict[str, Any]) -> str:
    """Store a job and queue it. `job_config` holds the validated request plus a domain id."""
    job_id = job_config["id"]
    with SessionLocal() as db:
        if db.get(WrfDomains, job_config["domain_id"]) is None:
            db.add(WrfDomains(
                id=job_config["domain_id"],
                label=job_config.get("label") or job_config["domain_id"],
                center_lat=job_config["center_lat"], center_lon=job_config["center_lon"],
                grid_dx_m=job_config["grid_dx_m"], nx=job_config["e_we"], ny=job_config["e_sn"],
            ))
        db.add(WrfRuns(
            id=job_id,
            domain_id=job_config["domain_id"],
            init_time=job_config["init_time"],
            duration_h=job_config["duration_h"],
            seed_model=job_config["seed_model"],
            physics_suite=job_config["physics_suite"],
            start_time=job_config["start_time"].isoformat(),
            end_time=job_config["end_time"].isoformat(),
            name=job_config.get("name"),
            config=_jsonable(job_config),
            status="QUEUED",
            progress=0.0,
        ))
        db.commit()
    _queue.put(job_id)
    _ensure_worker()
    return job_id


def cancel_job(job_id: str) -> bool:
    """Cancel a queued or running job. The worker re-reads the status before it writes a result, so
    the CANCELLED state set here is never overwritten by the container's non-zero exit."""
    with SessionLocal() as db:
        run = db.get(WrfRuns, job_id)
        if run is None or run.status not in ACTIVE:
            return False
        container_id = run.container_id if run.status == "RUNNING" else None
        run.status = "CANCELLED"
        run.finished_at = get_utc_now()
        db.commit()
    if container_id:
        try:
            get_docker_client().containers.get(container_id).kill()
        except Exception as e:  # noqa: BLE001 - already exited or gone; the status is what matters
            logger.warning("Kill of %s for job %s: %s", container_id, job_id, e)
    return True


def read_log(job_id: str, tail: int = 200) -> Optional[str]:
    """Last `tail` lines of a run's log, or None if the run does not exist."""
    with SessionLocal() as db:
        if db.get(WrfRuns, job_id) is None:
            return None
    text = prog.tail_text(os.path.join(cfg.run_dir(job_id), "run.log"))
    return "\n".join(text.splitlines()[-max(1, tail):])


# ── Worker ─────────────────────────────────────────────────────────────────

def _ensure_worker() -> None:
    global _worker
    with _worker_lock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_worker_loop, name="wrf-worker", daemon=True)
            _worker.start()


def _worker_loop() -> None:
    logger.info("WRF worker started")
    while True:
        job_id = _queue.get()
        try:
            _process(job_id)
        finally:
            _queue.task_done()


def _process(job_id: str) -> None:
    """Run one queued job; whatever goes wrong becomes a FAILED row, never a dead worker."""
    try:
        if _status(job_id) == "QUEUED":
            _run_job(job_id)
    except Exception as e:  # noqa: BLE001 - one bad job must not stop the worker
        logger.error("WRF job %s crashed: %s\n%s", job_id, e, traceback.format_exc())
        _update(job_id, only_if=ACTIVE, status="FAILED", error_msg=str(e), finished_at=get_utc_now())


def _log(run_dir: str, msg: str) -> None:
    """A line in the run's log (shown in the WRF panel) for the steps before the container starts;
    the container's own output is appended after these."""
    try:
        os.makedirs(run_dir, exist_ok=True)
        with open(os.path.join(run_dir, "run.log"), "a") as f:
            f.write(f"[{get_utc_now():%H:%M:%S}Z] {msg}\n")
    except OSError:
        logger.warning("Could not write to the log of %s", run_dir)


def run_header(job_id: str, config: Dict[str, Any]) -> str:
    """First line of a run's log: what this run is."""
    from wrf.namelist_generator import resolve_projection

    start, end = config["start_time"], config["end_time"]
    hours = int((end - start).total_seconds() // 3600)
    dx = int(config.get("grid_dx_m", 9000)) / 1000
    proj = resolve_projection(float(config["center_lat"]), config.get("projection", "auto"))
    return (f"Run {config.get('name') or job_id}: {config.get('seed_model', 'gfs')} {proj} "
            f"{dx:g} km, {hours} h from {start:%Y-%m-%d %H}z")


def _run_job(job_id: str) -> None:
    with _exec_lock:
        _run_job_locked(job_id)


def _run_job_locked(job_id: str) -> None:
    s = cfg.load()
    with SessionLocal() as db:
        run = db.get(WrfRuns, job_id)
        config = _revive(run.config or {})
    if not _update(job_id, only_if=("QUEUED",), status="RUNNING", started_at=get_utc_now(), progress=0.0):
        return  # cancelled while queued

    run_dir = cfg.run_dir(job_id)
    container = None
    try:
        _log(run_dir, run_header(job_id, config))
        # Terrain data: fetched on first use on a fresh server (see wrf/geog.py).
        from wrf import geog

        if geog.missing():
            _log(run_dir, "Waiting for the WRF terrain data (geog) to finish downloading...")
        if not geog.ensure():
            _update(job_id, only_if=("RUNNING",), status="FAILED", finished_at=get_utc_now(),
                    error_msg="WRF terrain data (geog) is missing and could not be downloaded; see the log")
            return
        prepare_run_dir(run_dir, {**config, "interval_h": 3, "output_minutes": s.output_minutes,
                                  "wps_geog_path": f"{cfg.CONTAINER_DATA}/{cfg.GEOG_SUBDIR}/"})
        try:
            stage_inputs(run_dir, config, s, cancelled=lambda: _status(job_id) != "RUNNING",
                         log=lambda msg: _log(run_dir, msg))
            _log(run_dir, "GFS input ready; starting the WRF container")
        except StagingError as e:
            _log(run_dir, f"FAILED: {e}")
            _update(job_id, only_if=("RUNNING",), status="FAILED", error_msg=str(e), finished_at=get_utc_now())
            return
        if _status(job_id) != "RUNNING":
            return
        client = get_docker_client()
        container = _launch(client, job_id, s, str(config.get("seed_model") or "gfs").lower())
        _update(job_id, container_id=container.id, log_path=os.path.join(run_dir, "run.log"))
        _follow_and_finish(job_id, container, config)
    finally:
        _remove(container)
        _cleanup_old_runs(s.keep_runs)


def _remove(container) -> None:
    if container is None:
        return
    try:
        container.remove(force=True)
    except Exception as e:  # noqa: BLE001
        logger.warning("Could not remove container: %s", e)


def _follow_and_finish(job_id: str, container, config: Dict[str, Any]) -> None:
    """Poll progress until the container stops, then record the result."""
    run_dir = cfg.run_dir(job_id)
    while True:
        try:
            container.reload()
            running = container.status in ("created", "running", "restarting")
        except Exception:  # noqa: BLE001 - container removed (cancel); stop following
            running = False
        _update_progress(job_id, run_dir, config)
        if not running:
            break
        time.sleep(POLL_S)
    try:
        exit_code = container.wait(timeout=30).get("StatusCode", 1)
    except Exception:  # noqa: BLE001
        exit_code = 1
    _finish(job_id, exit_code)


def _update_progress(job_id: str, run_dir: str, config: Dict[str, Any]) -> None:
    pct = prog.wrf_progress(
        prog.tail_text(os.path.join(run_dir, "wrf", "rsl.out.0000")), config["start_time"], config["end_time"]
    )
    if pct is None:
        pct = prog.stage_progress(prog.tail_text(os.path.join(run_dir, "run.log")))
    if pct is not None:
        _update(job_id, only_if=("RUNNING",), progress=pct)


def _finish(job_id: str, exit_code: int) -> None:
    run_dir = cfg.run_dir(job_id)
    out_dir = os.path.join(run_dir, "output")
    if _status(job_id) != "RUNNING":
        return  # cancelled (or already finished): leave the state alone
    if exit_code != 0:
        tail = "\n".join(prog.tail_text(os.path.join(run_dir, "run.log"), 20_000).splitlines()[-25:])
        _update(job_id, only_if=("RUNNING",), status="FAILED", finished_at=get_utc_now(),
                error_msg=f"The WRF container exited with code {exit_code}.\n{tail}")
        _discard_failed_files(job_id)
        return
    try:
        from volume.wrf import list_wrfout, process_run

        if not list_wrfout(out_dir):
            raise RuntimeError("the run finished but wrote no wrfout files")
        process_run(out_dir, cfg.volume_dir(job_id), run_id=job_id)
        for dom in ("d02", "d03"):  # nested domains, finer each (namelist_generator.domains_for)
            if list_wrfout(out_dir, dom):
                process_run(out_dir, os.path.join(cfg.volume_dir(job_id), dom), run_id=job_id, domain=dom)
    except Exception as e:  # noqa: BLE001
        _update(job_id, only_if=("RUNNING",), status="FAILED", finished_at=get_utc_now(),
                error_msg=f"Post-processing failed: {e}")
        _discard_failed_files(job_id)
        return
    _update(job_id, only_if=("RUNNING",), status="COMPLETED", progress=100.0, finished_at=get_utc_now(),
            output_path=run_dir, error_msg=None)
    try:
        from wrf import daily

        daily.after_success(job_id)  # a daily run deletes the earlier days' GFS seeds
    except Exception:  # noqa: BLE001 - housekeeping must not fail a finished run
        logger.exception("Daily-run cleanup failed for %s", job_id)
    try:
        from wrf import sky_events

        sky_events.ensure_run(job_id)  # rainbow, lightning, sunrise and sunset scores for /alerts
    except Exception:  # noqa: BLE001 - the forecast itself is fine; the scheduler tries again
        logger.exception("Sky event scores failed for %s", job_id)


# ── Housekeeping ───────────────────────────────────────────────────────────

def _cleanup_old_runs(keep: int) -> None:
    """Delete the files of all but the newest `keep` finished runs; their rows become EXPIRED."""
    with SessionLocal() as db:
        done = (db.query(WrfRuns).filter(WrfRuns.status.in_(("COMPLETED", "FAILED", "CANCELLED")))
                .order_by(WrfRuns.finished_at.desc()).all())
        for run in done[keep:]:
            for path in (cfg.run_dir(run.id), cfg.volume_dir(run.id)):
                shutil.rmtree(path, ignore_errors=True)
            if run.status == "COMPLETED":
                run.status = "EXPIRED"
                run.output_path = None
        db.commit()


def _run_end(run: WrfRuns) -> Optional[dt.datetime]:
    """When a completed run's forecast ends: its last volume's valid time, else its end_time."""
    import glob
    import re

    pat = re.compile(r"^(\d{8}T\d{4})Z\.nvol\.gz$")
    times = []
    for f in glob.glob(os.path.join(cfg.volume_dir(run.id), "*.nvol.gz")):
        m = pat.match(os.path.basename(f))
        if m:
            times.append(dt.datetime.strptime(m.group(1), "%Y%m%dT%H%M").replace(tzinfo=dt.timezone.utc))
    if times:
        return max(times)
    try:
        t = dt.datetime.fromisoformat(str(run.end_time).replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def _discard_failed_files(job_id: str) -> None:
    """Delete a failed/cancelled run's files; run.log (small, explains the failure) is kept."""
    shutil.rmtree(cfg.volume_dir(job_id), ignore_errors=True)
    run_dir = cfg.run_dir(job_id)
    if not os.path.isdir(run_dir):
        return
    for name in os.listdir(run_dir):
        if name != "run.log":
            path = os.path.join(run_dir, name)
            if os.path.isdir(path) and not os.path.islink(path):
                shutil.rmtree(path, ignore_errors=True)
            else:
                try:
                    os.remove(path)
                except OSError:
                    pass


def expire_runs(now: Optional[dt.datetime] = None) -> int:
    """Delete the outputs of runs that are no longer useful; returns how many runs were touched.

    - COMPLETED and past its end (last valid time < now): run dir and volumes deleted, EXPIRED.
    - FAILED / CANCELLED: files deleted (the row stays, with its error message).
    QUEUED and RUNNING runs are never touched."""
    now = now or dt.datetime.now(dt.timezone.utc)
    touched = 0
    with SessionLocal() as db:
        for run in db.query(WrfRuns).filter(WrfRuns.status.in_(("COMPLETED", "FAILED", "CANCELLED"))).all():
            if run.status == "COMPLETED":
                end = _run_end(run)
                if end is None or end >= now:
                    continue
                for path in (cfg.run_dir(run.id), cfg.volume_dir(run.id)):
                    shutil.rmtree(path, ignore_errors=True)
                run.status = "EXPIRED"
                run.output_path = None
                touched += 1
            else:
                if os.path.isdir(cfg.volume_dir(run.id)) or any(
                        n != "run.log" for n in (os.listdir(cfg.run_dir(run.id))
                                                 if os.path.isdir(cfg.run_dir(run.id)) else [])):
                    _discard_failed_files(run.id)
                    touched += 1
        db.commit()
    return touched


def recover_jobs() -> None:
    """Call once at startup. Re-attaches to containers that survived a restart, fails runs whose
    container is gone, and re-queues jobs that had not started."""
    with SessionLocal() as db:
        running = [(r.id, r.container_id, _revive(r.config or {})) for r in
                   db.query(WrfRuns).filter(WrfRuns.status == "RUNNING").all()]
        queued = [r.id for r in db.query(WrfRuns).filter(WrfRuns.status == "QUEUED")
                  .order_by(WrfRuns.created_ts).all()]
    for job_id, container_id, config in running:
        container = None
        if container_id:
            try:
                container = get_docker_client().containers.get(container_id)
            except Exception:  # noqa: BLE001 - docker unreachable or container gone
                container = None
        if container is None:
            _update(job_id, only_if=("RUNNING",), status="FAILED", finished_at=get_utc_now(),
                    error_msg="The server restarted while this run was in progress and its container is gone.")
            continue
        logger.info("Re-attaching to container %s for job %s", container_id, job_id)
        threading.Thread(target=_reattach, args=(job_id, container, config), name=f"wrf-{job_id[:8]}",
                         daemon=True).start()
    for job_id in queued:
        _queue.put(job_id)
    if queued:
        _ensure_worker()


def _reattach(job_id: str, container, config: Dict[str, Any]) -> None:
    with _exec_lock:
        try:
            _follow_and_finish(job_id, container, config)
        finally:
            _remove(container)


def new_job_id() -> str:
    return str(uuid.uuid4())
