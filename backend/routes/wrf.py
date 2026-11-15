import uuid
import datetime as dt
from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel
from typing import Optional, List
from database.database import get_db
from database.models import WrfRuns
from sqlalchemy.orm import Session
from utils.security import require_wrf_auth
from wrf.orchestrator import submit_job, cancel_job

router = APIRouter(prefix="/wrf", tags=["wrf"])

class WRFSubmitRequest(BaseModel):
    domain_id: str
    seed_model: str
    physics_suite: str = "CONUS"
    center_lat: float
    center_lon: float
    grid_dx_m: int = 9000
    e_we: int = 100
    e_sn: int = 100
    start_time: dt.datetime
    end_time: dt.datetime

@router.post("/submit", dependencies=[Depends(require_wrf_auth)])
async def submit_wrf_run(request: WRFSubmitRequest, db: Session = Depends(get_db)):
    """
    Queues a WRF run. The password goes in the X-WRF-Password header.
    """
    duration_h = int((request.end_time - request.start_time).total_seconds() / 3600)
    if duration_h <= 0:
        raise HTTPException(status_code=400, detail="end_time must be after start_time")
        
    job_id = str(uuid.uuid4())
    
    config = {
        "id": job_id,
        "domain_id": request.domain_id,
        "init_time": request.start_time.strftime("%Y%m%d%H"),
        "duration_h": duration_h,
        "seed_model": request.seed_model,
        "physics_suite": request.physics_suite,
        "center_lat": request.center_lat,
        "center_lon": request.center_lon,
        "grid_dx_m": request.grid_dx_m,
        "e_we": request.e_we,
        "e_sn": request.e_sn,
        "start_time": request.start_time,
        "end_time": request.end_time
    }
    
    # Pass to orchestrator which will save to DB and queue it
    submit_job(config)
    
    return {
        "status": "success",
        "message": "WRF run queued successfully.",
        "job_id": job_id
    }

@router.get("/jobs")
async def list_jobs(db: Session = Depends(get_db)):
    """List all WRF jobs."""
    runs = db.query(WrfRuns).order_by(WrfRuns.created_ts.desc()).all()
    return runs

@router.get("/jobs/{job_id}")
async def get_job_status(job_id: str, db: Session = Depends(get_db)):
    """Get status of a specific WRF job."""
    run = db.query(WrfRuns).filter(WrfRuns.id == job_id).first()
    if not run:
        raise HTTPException(status_code=404, detail="Job not found")
    return run

@router.post("/jobs/{job_id}/cancel", dependencies=[Depends(require_wrf_auth)])
async def cancel_wrf_job(job_id: str, db: Session = Depends(get_db)):
    """Cancel a queued or running WRF job. The password goes in the X-WRF-Password header."""
    success = cancel_job(job_id)
    if success:
        return {"status": "success", "message": f"Job {job_id} cancelled"}
    else:
        raise HTTPException(status_code=400, detail="Failed to cancel job. It may have already completed or failed.")
