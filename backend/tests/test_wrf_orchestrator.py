"""The WRF orchestrator against a fake Docker client: no containers are started."""
import datetime as dt
import os
import shutil
import threading

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database.database import Base
from database.models import WrfRuns
from wrf import orchestrator as orch
from wrf import settings as cfg
from wrf.staging import StagingError

UTC = dt.timezone.utc
FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")
START = dt.datetime(2026, 11, 15, 0, tzinfo=UTC)


class FakeContainer:
    """Behaves like a docker Container. `script` runs once on the first reload, like WRF writing files."""

    def __init__(self, job_id, run_dir, exit_code=0, polls=2, script=None, on_poll=None):
        self.id = f"cid-{job_id[:6]}"
        self.status = "running"
        self.exit_code = exit_code
        self.polls = polls
        self.script = script
        self.on_poll = on_poll
        self.killed = False
        self.removed = False
        self._n = 0

    def reload(self):
        self._n += 1
        if self.on_poll:
            self.on_poll(self)
        if self.script and self._n == 1:
            self.script()
        if self.killed or self._n > self.polls:
            self.status = "exited"

    def wait(self, timeout=None):
        return {"StatusCode": 137 if self.killed else self.exit_code}

    def kill(self):
        self.killed = True
        self.exit_code = 137

    def remove(self, force=False):
        self.removed = True


class FakeDocker:
    def __init__(self, factory):
        self.factory = factory
        self.run_kwargs = None
        self.pulled = []
        self.container = None
        self.fail_run = None
        outer = self

        class Containers:
            def run(self, **kw):
                if outer.fail_run:
                    raise outer.fail_run
                outer.run_kwargs = kw
                outer.container = outer.factory(kw)
                return outer.container

            def get(self, cid):
                if outer.container is not None and outer.container.id == cid:
                    return outer.container
                raise KeyError(cid)

        class Images:
            def get(self, image):
                raise KeyError(image)  # not present: forces a pull

            def pull(self, repo, tag=None):
                outer.pulled.append((repo, tag))

        self.containers = Containers()
        self.images = Images()


@pytest.fixture
def env(tmp_path, monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    monkeypatch.setattr(orch, "SessionLocal", Session)
    monkeypatch.setattr(cfg, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(orch, "POLL_S", 0)
    monkeypatch.setattr(orch, "_ensure_worker", lambda: None)
    monkeypatch.setenv("WRF_KEEP_RUNS", "10")
    monkeypatch.delenv("HOST_DATA_DIR", raising=False)
    while not orch._queue.empty():
        orch._queue.get_nowait()
    monkeypatch.setattr(orch, "stage_inputs", lambda run_dir, config, s, cancelled=None, log=None: os.path.join(run_dir, "input"))

    class E:
        pass

    e = E()
    e.Session, e.data = Session, str(tmp_path)
    e.docker = None

    def use(factory):
        e.docker = FakeDocker(factory)
        monkeypatch.setattr(orch, "get_docker_client", lambda: e.docker)
        return e.docker

    e.use = use
    return e


def make_config(job_id="job-0001-aaaa", hours=6):
    return {
        "id": job_id, "domain_id": "dom1", "label": "Test", "seed_model": "gfs", "physics_suite": "CONUS",
        "center_lat": 28.61, "center_lon": 77.21, "grid_dx_m": 9000, "e_we": 100, "e_sn": 100,
        "start_time": START, "end_time": START + dt.timedelta(hours=hours),
        "init_time": "2026111500", "duration_h": hours,
    }


def run_of(env, job_id):
    with env.Session() as db:
        r = db.get(WrfRuns, job_id)
        db.expunge(r)
        return r


def write_outputs(env, job_id):
    out = os.path.join(env.data, "wrf_runs", job_id, "output")
    os.makedirs(out, exist_ok=True)
    for hh in ("03", "04"):
        shutil.copy(os.path.join(FIXTURES, f"wrfout_d01_20261115_{hh}z.nc"),
                    os.path.join(out, f"wrfout_d01_2026-11-15_{hh}:00:00"))


# ── launch and the happy path ───────────────────────────────────────────────

def test_successful_run_completes_and_builds_volumes(env):
    job = make_config()
    docker = env.use(lambda kw: FakeContainer(job["id"], None, script=lambda: write_outputs(env, job["id"])))
    orch.submit_job(job)
    assert run_of(env, job["id"]).status == "QUEUED"
    assert orch._queue.get_nowait() == job["id"]

    orch._run_job(job["id"])

    r = run_of(env, job["id"])
    assert r.status == "COMPLETED" and r.progress == 100.0 and r.error_msg is None
    assert r.output_path == os.path.join(env.data, "wrf_runs", job["id"])
    assert r.container_id == docker.container.id
    vols = sorted(os.listdir(os.path.join(env.data, "wrf_volumes", job["id"])))
    # The volumes, and the scores GET /alerts reads, made without anyone asking.
    assert vols == ["20261115T0300Z.nvol.gz", "20261115T0400Z.nvol.gz", "sky_scores.npz"]
    assert docker.container.removed
    # namelists were written with the container's geog path, and the run script was copied
    run_dir = os.path.join(env.data, "wrf_runs", job["id"])
    assert "/data/geog/WPS_GEOG_LOW_RES/" in open(os.path.join(run_dir, "namelist.wps")).read()
    assert os.path.exists(os.path.join(run_dir, "run_wrf.sh"))
    history = next(l for l in open(os.path.join(run_dir, "namelist.input")) if "history_interval" in l)
    assert "15" in history and "60" not in history


def test_container_gets_pinned_image_limits_and_shared_data_mount(env, monkeypatch):
    monkeypatch.setenv("WRF_NPROCS", "2")
    monkeypatch.setenv("WRF_MEM_LIMIT", "6g")
    monkeypatch.setenv("HOST_DATA_DIR", "nimbus_data")
    job = make_config()
    docker = env.use(lambda kw: FakeContainer(job["id"], None, exit_code=1, polls=0))
    orch.submit_job(job)
    orch._run_job(job["id"])
    kw = docker.run_kwargs
    assert kw["image"] == "ncar/iwrf:20241203"
    assert kw["shm_size"] == "4G" and kw["mem_limit"] == "6g" and kw["nano_cpus"] == 2_000_000_000
    assert kw["volumes"] == {"nimbus_data": {"bind": "/data", "mode": "rw"}}  # a volume name works as well as a path
    assert kw["environment"]["RUN_DIR"] == f"/data/wrf_runs/{job['id']}"
    assert kw["environment"]["INPUT_DIR"] == f"/data/wrf_runs/{job['id']}/input"
    assert kw["environment"]["NPROCS"] == "2"
    assert kw["user"] == f"{os.getuid()}:{os.getgid()}"
    assert docker.pulled == [("ncar/iwrf", "20241203")]  # image missing locally -> pulled by tag


def test_failed_container_records_the_log_tail_and_is_removed(env):
    job = make_config()
    run_dir = os.path.join(env.data, "wrf_runs", job["id"])

    def script():
        with open(os.path.join(run_dir, "run.log"), "w") as f:
            f.write("STAGE geogrid start 0\nERROR: ungrib did not finish successfully\n")

    docker = env.use(lambda kw: FakeContainer(job["id"], run_dir, exit_code=1, script=script))
    orch.submit_job(job)
    orch._run_job(job["id"])
    r = run_of(env, job["id"])
    assert r.status == "FAILED"
    assert "exited with code 1" in r.error_msg and "ungrib did not finish" in r.error_msg
    assert docker.container.removed


def test_exit_zero_without_output_is_a_failure(env):
    job = make_config()
    env.use(lambda kw: FakeContainer(job["id"], None, exit_code=0))
    orch.submit_job(job)
    orch._run_job(job["id"])
    r = run_of(env, job["id"])
    assert r.status == "FAILED" and "no wrfout" in r.error_msg


def test_staging_failure_fails_the_job_without_launching(env, monkeypatch):
    job = make_config()
    docker = env.use(lambda kw: FakeContainer(job["id"], None))

    def boom(*a, **k):
        raise StagingError("Could not download GFS 2026-11-15 00z f000 (404)")

    monkeypatch.setattr(orch, "stage_inputs", boom)
    orch.submit_job(job)
    orch._run_job(job["id"])
    r = run_of(env, job["id"])
    assert r.status == "FAILED" and "Could not download GFS" in r.error_msg
    assert docker.run_kwargs is None


def test_docker_error_fails_the_job_and_leaves_nothing_behind(env):
    job = make_config()
    docker = env.use(lambda kw: FakeContainer(job["id"], None))
    docker.fail_run = RuntimeError("docker daemon unreachable")
    orch.submit_job(job)
    orch._process(job["id"])  # what the worker thread calls
    r = run_of(env, job["id"])
    assert r.status == "FAILED" and "docker daemon unreachable" in r.error_msg


# ── cancel ──────────────────────────────────────────────────────────────────

def test_cancel_while_running_stays_cancelled_not_failed(env):
    job = make_config()

    def on_poll(c):
        if c._n == 1:
            assert orch.cancel_job(job["id"]) is True

    docker = env.use(lambda kw: FakeContainer(job["id"], None, polls=50, on_poll=on_poll))
    orch.submit_job(job)
    orch._run_job(job["id"])
    r = run_of(env, job["id"])
    assert r.status == "CANCELLED"  # the killed container's exit code 137 must not turn this into FAILED
    assert docker.container.killed and docker.container.removed


def test_cancel_queued_job_is_skipped_by_the_worker(env):
    job = make_config()
    docker = env.use(lambda kw: FakeContainer(job["id"], None))
    orch.submit_job(job)
    assert orch.cancel_job(job["id"]) is True
    orch._run_job(job["id"])
    assert run_of(env, job["id"]).status == "CANCELLED"
    assert docker.run_kwargs is None


def test_cancel_finished_job_is_refused(env):
    job = make_config()
    env.use(lambda kw: FakeContainer(job["id"], None))
    orch.submit_job(job)
    orch._update(job["id"], status="COMPLETED")
    assert orch.cancel_job(job["id"]) is False
    assert orch.cancel_job("nope") is False


# ── restart recovery ────────────────────────────────────────────────────────

def test_recovery_reattaches_to_a_surviving_container(env):
    job = make_config()
    env.use(lambda kw: FakeContainer(job["id"], None, script=lambda: write_outputs(env, job["id"])))
    orch.submit_job(job)
    # the previous process started it and then died
    container = env.docker.containers.run()  # creates the container the fake will know about
    orch._update(job["id"], status="RUNNING", container_id=container.id)
    threads_before = threading.active_count()
    orch.recover_jobs()
    for t in threading.enumerate():
        if t.name.startswith("wrf-") and t.name != "wrf-worker":
            t.join(timeout=20)
    assert run_of(env, job["id"]).status == "COMPLETED"
    assert container.removed
    assert threading.active_count() <= threads_before


def test_recovery_fails_a_run_whose_container_is_gone(env):
    job = make_config()
    env.use(lambda kw: FakeContainer(job["id"], None))
    orch.submit_job(job)
    orch._update(job["id"], status="RUNNING", container_id="not-there")
    orch.recover_jobs()
    r = run_of(env, job["id"])
    assert r.status == "FAILED" and "restarted" in r.error_msg


def test_recovery_requeues_waiting_jobs_in_order(env):
    first, second = make_config("job-1-aaaaaa"), make_config("job-2-bbbbbb")
    env.use(lambda kw: FakeContainer("x", None))
    orch.submit_job(first)
    orch.submit_job(second)
    while not orch._queue.empty():
        orch._queue.get_nowait()  # simulate the lost in-memory queue
    orch.recover_jobs()
    assert [orch._queue.get_nowait(), orch._queue.get_nowait()] == ["job-1-aaaaaa", "job-2-bbbbbb"]


# ── housekeeping and progress ───────────────────────────────────────────────

def test_old_runs_are_deleted_and_marked_expired(env):
    ids = [f"job-{i}-xxxxxx" for i in range(3)]
    for i, jid in enumerate(ids):
        env.use(lambda kw: FakeContainer("x", None))
        orch.submit_job(make_config(jid))
        os.makedirs(os.path.join(env.data, "wrf_runs", jid))
        os.makedirs(os.path.join(env.data, "wrf_volumes", jid))
        orch._update(jid, status="COMPLETED", finished_at=dt.datetime(2026, 11, 15, i, tzinfo=UTC))
    orch._cleanup_old_runs(keep=1)
    assert run_of(env, ids[2]).status == "COMPLETED" and os.path.isdir(os.path.join(env.data, "wrf_runs", ids[2]))
    for jid in ids[:2]:
        assert run_of(env, jid).status == "EXPIRED"
        assert not os.path.exists(os.path.join(env.data, "wrf_runs", jid))
        assert not os.path.exists(os.path.join(env.data, "wrf_volumes", jid))


def test_progress_is_written_from_the_wrf_log(env):
    job = make_config()
    run_dir = os.path.join(env.data, "wrf_runs", job["id"])
    os.makedirs(os.path.join(run_dir, "wrf"))
    with open(os.path.join(run_dir, "wrf", "rsl.out.0000"), "w") as f:
        f.write("Timing for main: time 2026-11-15_03:00:00 on domain   1:    1.2 elapsed seconds\n")
    env.use(lambda kw: FakeContainer("x", None))
    orch.submit_job(job)
    orch._update(job["id"], status="RUNNING")
    orch._update_progress(job["id"], run_dir, orch._revive(orch._jsonable(job)))
    assert run_of(env, job["id"]).progress == pytest.approx(57.0)  # halfway through 6 h: 14 + 86 / 2


def test_read_log_returns_the_tail(env):
    job = make_config()
    env.use(lambda kw: FakeContainer("x", None))
    orch.submit_job(job)
    run_dir = os.path.join(env.data, "wrf_runs", job["id"])
    os.makedirs(run_dir)
    open(os.path.join(run_dir, "run.log"), "w").write("\n".join(f"line {i}" for i in range(500)))
    assert orch.read_log(job["id"], 3) == "line 497\nline 498\nline 499"
    assert orch.read_log("missing") is None


CGROUP_ERR = ('400 Client Error: Bad Request ("failed to create task for container: ... error setting cgroup '
              'config for procHooks process: openat2 /sys/fs/cgroup/docker/abc/memory.max: no such file or directory")')


def test_host_without_cgroup_limits_retries_once_without_them(env):
    """Docker inside LXC (seen on the server, 2026-11-17): the memory limit cannot be applied, so
    the run starts again without CPU/memory limits instead of failing."""
    job = make_config()
    docker = env.use(lambda kw: FakeContainer(job["id"], None, script=lambda: write_outputs(env, job["id"])))
    calls = []
    real_run = docker.containers.run

    def run(**kw):
        calls.append(kw)
        if "mem_limit" in kw or "nano_cpus" in kw:
            raise RuntimeError(CGROUP_ERR)
        return real_run(**kw)

    docker.containers.run = run
    orch.submit_job(job)
    orch._queue.get_nowait()
    orch._run_job(job["id"])
    assert run_of(env, job["id"]).status == "COMPLETED"
    assert len(calls) == 2 and "mem_limit" in calls[0] and "mem_limit" not in calls[1]
    log = open(os.path.join(env.data, "wrf_runs", job["id"], "run.log")).read()
    assert "cannot apply CPU/memory limits" in log


def test_other_start_errors_are_not_retried(env):
    job = make_config()
    docker = env.use(lambda kw: FakeContainer(job["id"], None))
    docker.fail_run = RuntimeError("no space left on device")
    orch.submit_job(job)
    orch._queue.get_nowait()
    orch._process(job["id"])  # the worker's entry point: a crash becomes a FAILED row
    r = run_of(env, job["id"])
    assert r.status == "FAILED" and "no space left" in (r.error_msg or "")


def test_limits_can_be_switched_off(monkeypatch):
    monkeypatch.setenv("WRF_MEM_LIMIT", "0")
    monkeypatch.setenv("WRF_CPUS", "0")
    s = cfg.load()
    assert s.mem_limit is None and s.cpus is None
    monkeypatch.delenv("WRF_MEM_LIMIT")
    monkeypatch.delenv("WRF_CPUS")
    s = cfg.load()
    assert s.mem_limit == "8g" and s.cpus == float(s.nprocs)
    monkeypatch.setenv("WRF_CPUS", "")      # what docker compose passes when it is unset
    monkeypatch.setenv("WRF_MEM_LIMIT", "")
    s = cfg.load()
    assert s.mem_limit == "8g" and s.cpus == float(s.nprocs)
