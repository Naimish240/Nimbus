import datetime as dt
from sqlalchemy import Column, Integer, String, Float, JSON, ForeignKey, DateTime
from database.database import Base

def get_utc_now():
    return dt.datetime.now(dt.timezone.utc)

class ForecastGrids(Base):
    __tablename__ = 'forecast_grids'

    id = Column(Integer, primary_key=True, autoincrement=True)
    model = Column(String, index=True)
    region = Column(String, index=True)
    init_time = Column(String, index=True)
    grid_data = Column(JSON)
    created_ts = Column(DateTime, default=get_utc_now)
    edited_ts = Column(DateTime, default=get_utc_now, onupdate=get_utc_now)

class VerticalProfiles(Base):
    __tablename__ = 'vertical_profiles'

    id = Column(Integer, primary_key=True, autoincrement=True)
    model = Column(String, index=True)
    lat = Column(Float)
    lon = Column(Float)
    init_time = Column(String, index=True)
    profile_data = Column(JSON)
    created_ts = Column(DateTime, default=get_utc_now)
    edited_ts = Column(DateTime, default=get_utc_now, onupdate=get_utc_now)

class WrfDomains(Base):
    __tablename__ = 'wrf_domains'

    id = Column(String, primary_key=True)
    label = Column(String, nullable=False)
    center_lat = Column(Float, nullable=False)
    center_lon = Column(Float, nullable=False)
    grid_dx_m = Column(Integer, nullable=False)
    nx = Column(Integer, nullable=False)
    ny = Column(Integer, nullable=False)
    parent_id = Column(String)
    namelist = Column(String)
    created_ts = Column(DateTime, default=get_utc_now)
    edited_ts = Column(DateTime, default=get_utc_now, onupdate=get_utc_now)

class WrfRuns(Base):
    __tablename__ = 'wrf_runs'

    id = Column(String, primary_key=True)
    domain_id = Column(String, ForeignKey("wrf_domains.id"), nullable=False, index=True)
    init_time = Column(String, nullable=False)
    duration_h = Column(Integer, nullable=False)
    seed_model = Column(String, default="gfs")
    physics_suite = Column(String, default="CONUS")
    start_time = Column(String)
    end_time = Column(String)
    name = Column(String)  # optional display name chosen by the user (or the daily run's)
    config = Column(JSON)  # the full run request, so a queued job survives a restart
    container_id = Column(String)
    log_path = Column(String)
    status = Column(String, nullable=False)
    progress = Column(Float, default=0.0)
    error_msg = Column(String)
    output_path = Column(String)
    started_at = Column(DateTime)
    finished_at = Column(DateTime)
    created_ts = Column(DateTime, default=get_utc_now)
    edited_ts = Column(DateTime, default=get_utc_now, onupdate=get_utc_now)
