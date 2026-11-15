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

# Initialize logging before anything else
setup_logging()
module_logger = get_module_logger(__name__)

# Create tables based on SKILL.md flat layout (no Alembic)
Base.metadata.create_all(bind=engine)

from utils.scheduler import start_scheduler, stop_scheduler

@asynccontextmanager
async def lifespan(app: FastAPI):
    module_logger.info("=" * 80)
    module_logger.info("Nimbus Backend Starting Up")
    module_logger.info("=" * 80)
    
    start_scheduler()
    
    yield
    
    stop_scheduler()
    
    module_logger.info("Nimbus Backend Shutting Down")

app = FastAPI(lifespan=lifespan)

# Routes
app.include_router(forecasts.router)
app.include_router(wrf.router)
app.include_router(volume_routes.router)

import os

# Default origins for local development and Capacitor mobile apps
origins = [
    'http://localhost:5173',
    'http://localhost',
    'capacitor://localhost',
    'http://192.168.1.4:5173',
    'http://192.168.1.4:8000',
    'https://nimbus-server.wayhike.com',
    'null',  # Android WebView may send Origin: null for local/capacitor assets
]

# Add any additional origins from environment variables (comma-separated)
env_origins = os.getenv("ALLOWED_ORIGINS")
if env_origins:
    origins.extend([origin.strip() for origin in env_origins.split(",")])

from utils.rate_limiter import IPRateLimitMiddleware

# Middleware
# Note: Middlewares are executed in reverse order of how they are added.
# We add CORSMiddleware last so it runs first, before the rate limiter.
app.add_middleware(IPRateLimitMiddleware, requests_per_minute=100)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
async def health_check():
    return {"status": "alive"}
