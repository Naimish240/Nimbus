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

# Middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=['http://localhost:5173', 'http://localhost', 'http://192.168.1.4:5173'],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
async def health_check():
    return {"status": "alive"}
