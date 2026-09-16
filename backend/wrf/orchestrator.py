import os
import time
import threading
import traceback
import datetime as dt
import logging
from typing import Dict, Any, Optional

try:
    import docker
except ImportError:
    docker = None

from database.database import SessionLocal
from database.models import WrfRuns, get_utc_now
from wrf.namelist_generator import generate_namelist_wps, generate_namelist_input

logger = logging.getLogger(__name__)

# Queue for jobs (in-memory for simple implementation)
job_queue = []
_worker_thread = None

def get_docker_client():
    if docker is None:
        raise RuntimeError("docker package is not installed")
    return docker.from_env()


def submit_job(job_config: Dict[str, Any]) -> str:
    """Submit a WRF job to the queue."""
    job_id = job_config['id']
    
    # Save to database
    with SessionLocal() as db:
        run = WrfRuns(
            id=job_id,
            domain_id=job_config['domain_id'],
            init_time=job_config['init_time'],
            duration_h=job_config['duration_h'],
            seed_model=job_config['seed_model'],
            physics_suite=job_config['physics_suite'],
            start_time=job_config['start_time'].isoformat(),
            end_time=job_config['end_time'].isoformat(),
            status="QUEUED"
        )
        db.add(run)
        db.commit()
    
    job_queue.append(job_config)
    
    # Ensure worker thread is running
    global _worker_thread
    if _worker_thread is None or not _worker_thread.is_alive():
        _worker_thread = threading.Thread(target=_job_worker, daemon=True)
        _worker_thread.start()
        
    return job_id


def _job_worker():
    """Background worker to process WRF jobs sequentially."""
    logger.info("WRF job worker thread started.")
    while True:
        if not job_queue:
            time.sleep(5)
            continue
            
        job_config = job_queue.pop(0)
        try:
            _run_wrf_pipeline(job_config)
        except Exception as e:
            logger.error(f"Error running WRF job {job_config['id']}: {str(e)}\n{traceback.format_exc()}")
            with SessionLocal() as db:
                run = db.query(WrfRuns).filter(WrfRuns.id == job_config['id']).first()
                if run:
                    run.status = "FAILED"
                    run.error_msg = str(e)
                    run.finished_at = get_utc_now()
                    db.commit()


def _run_wrf_pipeline(job_config: Dict[str, Any]):
    """Execute the WRF pipeline in the i-WRF container."""
    job_id = job_config['id']
    logger.info(f"Starting WRF pipeline for job {job_id}")
    
    with SessionLocal() as db:
        run = db.query(WrfRuns).filter(WrfRuns.id == job_id).first()
        if run:
            run.status = "RUNNING"
            run.started_at = get_utc_now()
            db.commit()

    # Create run directory
    # Inside container, /app is backend dir, so /app/data/wrf_runs is available.
    # We will mount this data dir to /data in the i-WRF container.
    base_data_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'data'))
    run_dir = os.path.join(base_data_dir, 'wrf_runs', job_id)
    os.makedirs(run_dir, exist_ok=True)
    
    # Generate namelists
    wps_namelist_content = generate_namelist_wps(job_config)
    input_namelist_content = generate_namelist_input(job_config)
    
    with open(os.path.join(run_dir, 'namelist.wps'), 'w') as f:
        f.write(wps_namelist_content)
        
    with open(os.path.join(run_dir, 'namelist.input'), 'w') as f:
        f.write(input_namelist_content)

    client = get_docker_client()
    
    # Note: we assume the host path for data is the same as the container path here,
    # or we can just mount the named volume/host path if we have it. 
    # But from inside the nimbus-backend container, if we start another container, 
    # we need the *host's* path to mount it.
    # To keep it simple, we might need an env var for HOST_DATA_DIR, or we just 
    # use a docker named volume. For now, let's assume we use /app/data as a path that 
    # might not directly work unless we use volumes-from or similar.
    # A robust way is to just use a named volume 'nimbus_data' in docker-compose.
    
    # For now, we will simulate the actual docker run if we don't have HOST_DATA_DIR
    # because resolving host paths from inside a container is tricky without env vars.
    host_data_dir = os.environ.get('HOST_DATA_DIR', base_data_dir)
    host_run_dir = os.path.join(host_data_dir, 'wrf_runs', job_id)
    
    container_cmd = f"""
    cd /data/wrf_runs/{job_id} && \
    echo "Running WPS and WRF..." && \
    # Link Vtable based on seed_model
    ln -sf /wrf/WPS/ungrib/Variable_Tables/Vtable.{'GFS' if job_config['seed_model'].lower() == 'gfs' else 'ECMWF'} Vtable && \
    # Link geogrid and metgrid tables
    ln -sf /wrf/WPS/geogrid/GEOGRID.TBL GEOGRID.TBL && \
    ln -sf /wrf/WPS/metgrid/METGRID.TBL METGRID.TBL && \
    # In a real scenario we'd link input GRIB files using link_grib.csh
    # And run geogrid.exe, ungrib.exe, metgrid.exe, real.exe, wrf.exe
    # For this prototype we will simulate success after sleeping
    sleep 5 && \
    echo "Simulated WRF success" > rsl.out.0000 && \
    touch wrfout_d01_{job_config['start_time'].strftime('%Y-%m-%d_%H:%M:%S')}
    """

    logger.info(f"Launching i-WRF container for job {job_id}")
    
    # Run the container
    try:
        container = client.containers.run(
            image="ncar/iwrf:latest",
            command=["/bin/bash", "-c", container_cmd],
            volumes={
                host_data_dir: {'bind': '/data', 'mode': 'rw'},
                'wps_geog': {'bind': '/data/WPS_GEOG', 'mode': 'ro'}
            },
            detach=True,
            remove=False
        )
        
        # Save container ID
        with SessionLocal() as db:
            run = db.query(WrfRuns).filter(WrfRuns.id == job_id).first()
            if run:
                run.container_id = container.id
                db.commit()
                
        # Wait for container to finish
        result = container.wait()
        
        # Check exit code
        if result['StatusCode'] == 0:
            status = "COMPLETED"
            error_msg = None
        else:
            status = "FAILED"
            logs = container.logs().decode('utf-8')
            error_msg = f"Container exited with code {result['StatusCode']}. Logs:\n{logs[-500:]}"
            
        container.remove()
        
    except Exception as e:
        status = "FAILED"
        error_msg = str(e)
        logger.error(f"Docker execution failed: {e}")

    # Update database
    with SessionLocal() as db:
        run = db.query(WrfRuns).filter(WrfRuns.id == job_id).first()
        if run:
            run.status = status
            if error_msg:
                run.error_msg = error_msg
            run.finished_at = get_utc_now()
            run.progress = 100.0 if status == "COMPLETED" else run.progress
            run.output_path = os.path.join(run_dir, f"wrfout_d01_{job_config['start_time'].strftime('%Y-%m-%d_%H:%M:%S')}")
            db.commit()
            
    logger.info(f"Job {job_id} finished with status {status}")

def cancel_job(job_id: str) -> bool:
    """Cancel a queued or running job."""
    # Check if in queue
    global job_queue
    for i, job in enumerate(job_queue):
        if job['id'] == job_id:
            job_queue.pop(i)
            with SessionLocal() as db:
                run = db.query(WrfRuns).filter(WrfRuns.id == job_id).first()
                if run:
                    run.status = "CANCELLED"
                    run.finished_at = get_utc_now()
                    db.commit()
            return True
            
    # Check if running in container
    with SessionLocal() as db:
        run = db.query(WrfRuns).filter(WrfRuns.id == job_id).first()
        if run and run.status == "RUNNING" and run.container_id:
            try:
                client = get_docker_client()
                container = client.containers.get(run.container_id)
                container.kill()
                
                run.status = "CANCELLED"
                run.finished_at = get_utc_now()
                db.commit()
                return True
            except Exception as e:
                logger.error(f"Failed to kill container for job {job_id}: {e}")
                return False
                
    return False
