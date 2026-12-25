from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager

from dotenv import load_dotenv

# Load environment variables from .env file
load_dotenv()

# Import logging utilities
from utils.logger import setup_logging, get_module_logger
from database.database import Base, engine
import routes.forecasts as forecasts
import routes.wrf as wrf
import routes.volume as volume_routes
import routes.point as point_routes
import routes.status as status_routes
import routes.alerts as alert_routes

# Initialize logging before anything else
setup_logging()
module_logger = get_module_logger(__name__)

# Create tables based on SKILL.md flat layout (no Alembic)
Base.metadata.create_all(bind=engine)
from database.migrate import ensure_columns
ensure_columns(engine)

from utils.scheduler import start_scheduler, stop_scheduler
from utils.security import allowed_origins, require_wrf_password

@asynccontextmanager
async def lifespan(app: FastAPI):
    require_wrf_password()  # refuse to start with no (or a known-leaked) password
    try:
        from wrf.orchestrator import recover_jobs

        recover_jobs()  # re-attach to running containers, re-queue waiting jobs
    except Exception:  # noqa: BLE001 - WRF trouble must not take the forecast API down
        module_logger.exception("WRF job recovery failed")
    module_logger.info("=" * 80)
    module_logger.info("Nimbus Backend Starting Up")
    module_logger.info("=" * 80)
    
    start_scheduler()
    
    yield
    
    stop_scheduler()
    
    module_logger.info("Nimbus Backend Shutting Down")

app = FastAPI(lifespan=lifespan)

# Routes
app.include_router(point_routes.router)  # /forecasts/point, before the /forecasts/{model} routes
app.include_router(forecasts.router)
app.include_router(wrf.router)
app.include_router(volume_routes.router)
app.include_router(status_routes.router)
app.include_router(alert_routes.router)

from utils.rate_limiter import IPRateLimitMiddleware

# Middleware
# Note: Middlewares are executed in reverse order of how they are added.
# We add CORSMiddleware last so it runs first, before the rate limiter.
app.add_middleware(IPRateLimitMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins(),
    allow_credentials=False,  # the API uses no cookies; the WRF password is a header
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "X-WRF-Password"],
)

@app.get("/")
async def health_check():
    return {"status": "alive"}
