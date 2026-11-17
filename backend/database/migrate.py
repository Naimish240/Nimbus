"""Adds columns to existing SQLite tables. `create_all` creates missing tables but never alters an
existing one, and the project has no Alembic, so new columns are listed here."""
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

# table -> {column: SQL type}
NEW_COLUMNS = {
    "wrf_runs": {
        "config": "JSON",
        "name": "VARCHAR",
    },
}


def ensure_columns(engine: Engine) -> list[str]:
    """Add any missing columns; returns what it added."""
    added = []
    insp = inspect(engine)
    for table, columns in NEW_COLUMNS.items():
        if not insp.has_table(table):
            continue
        have = {c["name"] for c in insp.get_columns(table)}
        with engine.begin() as conn:
            for name, sql_type in columns.items():
                if name not in have:
                    conn.execute(text(f'ALTER TABLE {table} ADD COLUMN "{name}" {sql_type}'))
                    added.append(f"{table}.{name}")
    return added
