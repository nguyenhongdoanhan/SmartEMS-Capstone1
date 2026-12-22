"""Live ambulance positions.

This is the hottest path in the system: one write per ambulance per second during a trip,
and the PMP commits to an average end-to-end latency below 1.5 s (PMP 1.2 / 7.1). So the
order of work matters:

  1. UPDATE ambulances.current_location  (one row, indexed by PK)
  2. commit
  3. broadcast over WebSocket           <- the number the NFR measures
  4. Redis GEOADD                        (best effort, never blocks the broadcast)
  5. append to gps_locations             (history, batched - NOT one commit per ping)

Step 5 is the reason `gps_locations` exists as a separate table: inserting a row per ping
inside the request would double the write cost of the hot path for data nobody reads in
real time.
"""
import asyncio
import logging

from geoalchemy2 import WKTElement
from sqlalchemy import func, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import redis_client
from app.models.ambulance import Ambulance
from app.models.gps_location import GPSLocation
from app.services import notification_service

logger = logging.getLogger(__name__)

GEO_KEY = "smartems:ambulances"

# History buffer: flushed when it reaches BATCH_SIZE rows. Module-level because the
# modular monolith runs in one process; with several uvicorn workers each keeps its own
# buffer, which is fine - the rows are append-only history.
_history_buffer: list[dict] = []
BATCH_SIZE = 20
_flush_lock = asyncio.Lock()


async def update_location(db: AsyncSession, ambulance_id: int, lat: float, lng: float,
                          speed: float | None = None, heading: float | None = None,
                          client_sent_at: str | None = None) -> None:
    point = WKTElement(f"POINT({lng} {lat})", srid=4326)
    await db.execute(update(Ambulance).where(Ambulance.id == ambulance_id)
                     .values(current_location=point, last_seen_at=func.now(),
                             position_at=func.now()))
    await db.commit()

    # Broadcast first: dispatchers and the caller of the running trip.
    await notification_service.publish_ambulance_position(
        db, ambulance_id, lat, lng, speed, heading, client_sent_at=client_sent_at
    )

    # Redis GEO index for fast "ambulances near X" lookups. A dead Redis must not break
    # tracking, so failures are logged and swallowed.
    try:
        await redis_client.geoadd(GEO_KEY, (lng, lat, str(ambulance_id)))
    except Exception as exc:  # noqa: BLE001 - best effort cache
        logger.debug("Redis GEOADD failed for ambulance %s: %s", ambulance_id, exc)

    await _buffer_history(db, ambulance_id, lat, lng, speed, heading)


def _take_buffer() -> list[dict]:
    """Atomically drain the buffer (slice assignment mutates the module-level list)."""
    rows = list(_history_buffer)
    _history_buffer.clear()
    return rows


async def _write_history(db: AsyncSession, rows: list[dict]) -> int:
    if not rows:
        return 0
    try:
        db.add_all([
            GPSLocation(
                ambulance_id=r["ambulance_id"],
                location=WKTElement(f"POINT({r['lng']} {r['lat']})", srid=4326),
                speed=r["speed"], heading=r["heading"],
            )
            for r in rows
        ])
        await db.commit()
        return len(rows)
    except Exception as exc:  # noqa: BLE001 - history must never break live tracking
        await db.rollback()
        logger.warning("Failed to flush %s GPS history rows: %s", len(rows), exc)
        return 0


async def _buffer_history(db: AsyncSession, ambulance_id: int, lat: float, lng: float,
                          speed: float | None, heading: float | None) -> None:
    _history_buffer.append({"ambulance_id": ambulance_id, "lat": lat, "lng": lng,
                            "speed": speed, "heading": heading})
    if len(_history_buffer) < BATCH_SIZE:
        return
    async with _flush_lock:
        rows = _take_buffer()
    await _write_history(db, rows)


async def flush_history(db: AsyncSession) -> int:
    """Force-write the buffer. Called on shutdown and by tests."""
    async with _flush_lock:
        rows = _take_buffer()
    return await _write_history(db, rows)


async def nearby_from_redis(lat: float, lng: float, radius_km: float = 10.0) -> list[dict]:
    """Ambulance ids within `radius_km`, straight from the Redis GEO index.

    Used for a quick count on the dashboard; dispatch decisions go through PostGIS so the
    authoritative status filter is applied in the same query.
    """
    try:
        results = await redis_client.geosearch(
            GEO_KEY, longitude=lng, latitude=lat, radius=radius_km, unit="km",
            withdist=True, sort="ASC",
        )
    except Exception as exc:  # noqa: BLE001
        logger.debug("Redis geosearch failed: %s", exc)
        return []
    out = []
    for item in results:
        try:
            member, dist = item
            out.append({"ambulance_id": int(member), "distance_km": round(float(dist), 2)})
        except (TypeError, ValueError):
            continue
    return out
