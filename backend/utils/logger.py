import sys
import logging
from logging.handlers import TimedRotatingFileHandler
import os

class ColorFormatter(logging.Formatter):
    COLORS = {
        'WARNING': '\033[93m',
        'INFO': '\033[92m',
        'DEBUG': '\033[94m',
        'CRITICAL': '\033[91m',
        'ERROR': '\033[91m'
    }
    RESET = '\033[0m'

    def format(self, record):
        log_fmt = f"%(asctime)s - {self.COLORS.get(record.levelname, self.RESET)}%(levelname)s{self.RESET} - %(name)s - %(message)s"
        formatter = logging.Formatter(log_fmt)
        return formatter.format(record)

def setup_logging():
    os.makedirs('logs', exist_ok=True)
    
    logger = logging.getLogger()
    logger.setLevel(logging.INFO)
    
    if not logger.handlers:
        # Console handler
        ch = logging.StreamHandler(sys.stdout)
        ch.setFormatter(ColorFormatter())
        logger.addHandler(ch)
        
        # File handler (all)
        fh = TimedRotatingFileHandler('logs/app.log', when='midnight', backupCount=7)
        fh.setFormatter(logging.Formatter("%(asctime)s - %(levelname)s - %(name)s - %(message)s"))
        logger.addHandler(fh)
        
        # Error file handler
        eh = TimedRotatingFileHandler('logs/app-error.log', when='midnight', backupCount=7)
        eh.setLevel(logging.ERROR)
        eh.setFormatter(logging.Formatter("%(asctime)s - %(levelname)s - %(name)s - %(message)s"))
        logger.addHandler(eh)

def get_module_logger(module_name):
    return logging.getLogger(module_name)

def log_action(msg):
    logging.getLogger().info(f"ACTION: {msg}")

logger = logging.getLogger()
