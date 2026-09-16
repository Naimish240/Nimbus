import logging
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


def start_scheduler():
    """Configure and start the background download scheduler."""
    # GFS: 4 times/day at 05:30, 11:30, 17:30, 23:30 UTC (2 hours post-dissemination)
    scheduler.add_job(
        run_gfs_download,
        trigger=CronTrigger(hour="5,11,17,23", minute=30, timezone="UTC"),
        id="gfs_download_job",
        name="Download GFS Forecasts (2h post-release)",
        replace_existing=True,
    )

    # IFS: 2 times/day at 09:35, 21:35 UTC (2 hours post-dissemination)
    scheduler.add_job(
        run_ifs_download,
        trigger=CronTrigger(hour="9,21", minute=35, timezone="UTC"),
        id="ifs_download_job",
        name="Download IFS Forecasts (2h post-release)",
        replace_existing=True,
    )

    scheduler.start()
    logger.info("Forecast Download Scheduler started successfully.")
    for job in scheduler.get_jobs():
        logger.info(f"  Job: '{job.name}' | Next run at: {job.next_run_time}")


def stop_scheduler():
    """Stop the background scheduler."""
    if scheduler.running:
        scheduler.shutdown(wait=False)
        logger.info("Forecast Download Scheduler shut down.")
