import logging
import glob
import os
import threading
import time
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from utils.logger import get_module_logger
import scripts.download_gfs as download_gfs
import scripts.download_ifs as download_ifs

logger = get_module_logger(__name__)

scheduler = BackgroundScheduler(timezone="UTC")


def run_gfs_download():
    logger.info("Starting scheduled GFS forecast download...")
    try:
        download_gfs.setup()
        download_gfs.cleanup_old_files()
        download_gfs.process_gfs()
        logger.info("Scheduled GFS forecast download completed.")
    except Exception as e:
        logger.error(f"Error during scheduled GFS download: {e}", exc_info=True)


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


def _is_data_dir_empty(path: str) -> bool:
    """Return True if *path* has no .grib2 files, or only ones older than STALE_AFTER_S."""
    if not os.path.isdir(path):
        return True
    files = glob.glob(os.path.join(path, "*.grib2"))
    if not files:
        return True
    return time.time() - max(os.path.getmtime(f) for f in files) > STALE_AFTER_S


def _bootstrap_downloads():
    """Trigger an immediate download for any model whose data dir is empty."""
    gfs_dir = os.path.join(download_gfs.DATA_DIR, "GFS")
    ifs_dir = download_ifs.IFS_DIR

    need_gfs = _is_data_dir_empty(gfs_dir)
    need_ifs = _is_data_dir_empty(ifs_dir)

    if not need_gfs and not need_ifs:
        logger.info("Bootstrap check: data directories are populated, skipping initial download.")
        return

    if need_gfs:
        logger.info("Bootstrap: GFS data is missing or stale — triggering a download in background.")
        threading.Thread(target=run_gfs_download, name="gfs-bootstrap", daemon=True).start()

    if need_ifs:
        logger.info("Bootstrap: IFS data is missing or stale — triggering a download in background.")
        threading.Thread(target=run_ifs_download, name="ifs-bootstrap", daemon=True).start()


def start_scheduler():
    """Configure and start the background download scheduler."""
    # GFS: 1 time/day at 05:30 UTC (2 hours post-dissemination)
    scheduler.add_job(
        run_gfs_download,
        trigger=CronTrigger(hour="5", minute=30, timezone="UTC"),
        id="gfs_download_job",
        name="Download GFS Forecasts (2h post-release)",
        replace_existing=True,
        misfire_grace_time=MISFIRE_GRACE_S,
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
        cycle = ff.latest_cycle("gfs")
        if cycle is not None:
            point_cube.ensure_cubes_in_background([cycle.files[h] for h in cycle.hours])
    except Exception:  # noqa: BLE001
        logger.exception("Point cube bootstrap failed")
    # And today's WRF run, if it was missed (the job is skipped when it already exists).
    threading.Thread(target=run_daily_wrf, name="daily-wrf-bootstrap", daemon=True).start()


def stop_scheduler():
    """Stop the background scheduler."""
    if scheduler.running:
        scheduler.shutdown(wait=False)
        logger.info("Forecast Download Scheduler shut down.")

