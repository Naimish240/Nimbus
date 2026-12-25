import logging
import glob
import os
import threading
import time
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from utils.logger import get_module_logger
import scripts.download_gfs as download_gfs
import scripts.download_ifs as download_ifs

logger = get_module_logger(__name__)

scheduler = BackgroundScheduler(timezone="UTC")


# How often the GFS listener asks NOMADS for new hours of the 00Z cycle.
GFS_POLL_MINUTES = int(os.getenv("GFS_POLL_MINUTES", "10"))


def run_gfs_download():
    """GFS listener tick (every GFS_POLL_MINUTES): fetch the 00Z cycle's hours as NOMADS
    publishes them; once all are in, the previous cycle is deleted (scripts/download_gfs.py)."""
    try:
        download_gfs.poll_gfs()
        download_gfs.cleanup_old_files()
    except Exception as e:
        logger.error(f"Error during the GFS download: {e}", exc_info=True)


def run_ifs_download():
    logger.info("Starting scheduled IFS forecast download...")
    try:
        download_ifs.setup()
        download_ifs.cleanup_old_files()
        download_ifs.download_ifs(max_hours=48)
        logger.info("Scheduled IFS forecast download completed.")
    except Exception as e:
        logger.error(f"Error during scheduled IFS download: {e}", exc_info=True)


# A missed run (laptop asleep, server restarted) still runs if it is at most this late.
MISFIRE_GRACE_S = 6 * 3600
# On startup, data older than this is refreshed even if the directory is not empty.
STALE_AFTER_S = 30 * 3600


def run_daily_wrf():
    """Queue today's WRF run for the standing location (see wrf/daily.py)."""
    try:
        from wrf import daily

        job = daily.ensure_daily_run()
        logger.info("Daily WRF: %s", f"run {job}" if job else "no location set, nothing to do")
    except Exception as e:  # noqa: BLE001
        logger.error(f"Error queuing the daily WRF run: {e}", exc_info=True)


def run_wrf_expiry():
    """Delete the outputs of expired WRF runs and of failed/cancelled ones (wrf/orchestrator.py)."""
    try:
        from wrf import orchestrator

        n = orchestrator.expire_runs()
        if n:
            logger.info("WRF expiry: cleaned up %d run(s)", n)
    except Exception as e:  # noqa: BLE001
        logger.error(f"Error expiring WRF runs: {e}", exc_info=True)


def run_sky_events():
    """Score completed WRF runs that have no scores for /alerts yet (wrf/sky_events.py). A new run is
    scored when it completes; this covers older runs and ones interrupted by a restart."""
    try:
        from wrf import sky_events

        sky_events.ensure_all()
    except Exception as e:  # noqa: BLE001
        logger.error(f"Error scoring sky events: {e}", exc_info=True)


def _is_data_dir_empty(path: str) -> bool:
    """Return True if *path* has no .grib2 files, or only ones older than STALE_AFTER_S."""
    if not os.path.isdir(path):
        return True
    files = glob.glob(os.path.join(path, "*.grib2"))
    if not files:
        return True
    return time.time() - max(os.path.getmtime(f) for f in files) > STALE_AFTER_S


def _bootstrap_downloads():
    """At startup: a GFS listener tick, and an IFS download if its data is missing or stale."""
    ifs_dir = download_ifs.IFS_DIR

    # GFS: one listener tick now (it fetches only what is missing and is quick when up to date).
    threading.Thread(target=run_gfs_download, name="gfs-bootstrap", daemon=True).start()

    need_ifs = _is_data_dir_empty(ifs_dir)
    if not need_ifs:
        return

    if need_ifs:
        logger.info("Bootstrap: IFS data is missing or stale — triggering a download in background.")
        threading.Thread(target=run_ifs_download, name="ifs-bootstrap", daemon=True).start()


def start_scheduler():
    """Configure and start the background download scheduler."""
    # GFS: a listener, not a fixed time. Every few minutes it fetches the new hours of the 00Z
    # cycle as NOMADS publishes them (from about 03:30 UTC) and is a no-op once it is complete.
    scheduler.add_job(
        run_gfs_download,
        trigger=IntervalTrigger(minutes=GFS_POLL_MINUTES, timezone="UTC"),
        id="gfs_download_job",
        name=f"GFS listener (every {GFS_POLL_MINUTES} min)",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )

    # IFS: 1 time/day at 09:35 UTC (2 hours post-dissemination)
    scheduler.add_job(
        run_ifs_download,
        trigger=CronTrigger(hour="9", minute=35, timezone="UTC"),
        id="ifs_download_job",
        name="Download IFS Forecasts (2h post-release)",
        replace_existing=True,
        misfire_grace_time=MISFIRE_GRACE_S,
        coalesce=True,
    )

    # Daily WRF: after the 00Z GFS cycle is on NOMADS (about 04:30 UTC).
    scheduler.add_job(
        run_daily_wrf,
        trigger=CronTrigger(hour="4", minute=45, timezone="UTC"),
        id="daily_wrf_job",
        name="Daily WRF run for the standing location",
        replace_existing=True,
        misfire_grace_time=12 * 3600,
        coalesce=True,
    )

    scheduler.add_job(
        run_wrf_expiry,
        trigger=IntervalTrigger(minutes=15, timezone="UTC"),
        id="wrf_expiry_job",
        name="Delete expired WRF runs (every 15 min)",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )

    scheduler.add_job(
        run_sky_events,
        trigger=IntervalTrigger(minutes=15, timezone="UTC"),
        id="sky_events_job",
        name="Score completed WRF runs for /alerts (every 15 min)",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )

    scheduler.start()
    logger.info("Forecast Download Scheduler started successfully.")
    for job in scheduler.get_jobs():
        logger.info(f"  Job: '{job.name}' | Next run at: {job.next_run_time}")

    # Kick off an immediate download if data dirs are empty (e.g. fresh container)
    _bootstrap_downloads()
    # WRF terrain data on a fresh server (about 365 MB download, 4 GB unpacked).
    try:
        from wrf import geog

        geog.ensure_in_background()
    except Exception:  # noqa: BLE001
        logger.exception("Geog setup failed to start")
    # Point cubes for GFS hours downloaded before cubes existed (forecast screen).
    try:
        from utils import forecast_files as ff, point_cube
        for model in ("gfs", "ifs"):
            cycle = ff.latest_cycle(model)
            if cycle is not None:
                point_cube.ensure_cubes_in_background([cycle.files[h] for h in cycle.hours])
    except Exception:  # noqa: BLE001
        logger.exception("Point cube bootstrap failed")
    threading.Thread(target=run_wrf_expiry, name="wrf-expiry-bootstrap", daemon=True).start()
    threading.Thread(target=run_sky_events, name="sky-events-bootstrap", daemon=True).start()
    # And today's WRF run, if it was missed (the job is skipped when it already exists).
    threading.Thread(target=run_daily_wrf, name="daily-wrf-bootstrap", daemon=True).start()


def stop_scheduler():
    """Stop the background scheduler."""
    if scheduler.running:
        scheduler.shutdown(wait=False)
        logger.info("Forecast Download Scheduler shut down.")

