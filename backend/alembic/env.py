"""Alembic owns the DB schema. Run: alembic revision --autogenerate -m "init" && alembic upgrade head"""
import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.ext.asyncio import async_engine_from_config

from app.core.config import settings
from app.database.database import Base
from app import models  # noqa: F401  (register all models on Base.metadata)

config = context.config
config.set_main_option("sqlalchemy.url", settings.database_url.replace("%", "%%"))
if config.config_file_name:
    fileConfig(config.config_file_name)
target_metadata = Base.metadata

# The postgis/postgis image ships the PostGIS, Tiger geocoder and topology extensions,
# which create dozens of tables in the public schema (spatial_ref_sys, geocode_settings,
# edges, addr, zcta5, ...). Autogenerate would see them as "not in my models" and emit
# DROP TABLE for all of them. Only ever manage the tables our own models declare.
_OWN_TABLES = set(target_metadata.tables)
_SKIP_PREFIXES = ("spatial_ref_sys", "geography_columns", "geometry_columns", "raster_",
                  "pg_", "topology", "layer", "tiger")


def _is_spatial_index(obj) -> bool:
    """GeoAlchemy2 creates the GiST index itself when the table is created.

    Emitting it again from the migration fails with "relation idx_..._location already
    exists", so these indexes must be left out of autogenerate entirely.
    """
    try:
        from geoalchemy2.types import Geography, Geometry, Raster
    except ImportError:  # pragma: no cover
        return False
    return any(isinstance(col.type, (Geography, Geometry, Raster))
               for col in getattr(obj, "columns", []))


def include_object(obj, name, type_, reflected, compare_to):
    if type_ == "table":
        if name in _OWN_TABLES:
            return True
        # Anything reflected from the database that we do not model is not ours to drop.
        return False
    if type_ == "index":
        if _is_spatial_index(obj):
            return False
        if obj.table is not None:
            return obj.table.name in _OWN_TABLES
    return True


def include_name(name, type_, parent_names):
    if type_ == "schema":
        return name in (None, "public")  # ignore the tiger / topology schemas entirely
    return True


CONFIGURE_KWARGS = dict(
    target_metadata=target_metadata,
    include_object=include_object,
    include_name=include_name,
    compare_type=True,
)


def run_migrations_offline() -> None:
    context.configure(url=settings.database_url, literal_binds=True, **CONFIGURE_KWARGS)
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection) -> None:
    context.configure(connection=connection, **CONFIGURE_KWARGS)
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_async_migrations())
