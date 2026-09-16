import dotenv

CONFIG = dotenv.dotenv_values('.env')

DB_PATH = CONFIG.get('DB_PATH', 'forecasts.db')
