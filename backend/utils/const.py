import os
import dotenv

dotenv.load_dotenv('.env')

CONFIG = os.environ
DB_PATH = os.getenv('DB_PATH', 'forecasts.db')
