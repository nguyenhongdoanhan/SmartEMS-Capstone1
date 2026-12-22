"""Event handlers. Keep them thin: call a service or push a WebSocket message.
If this file grows, split per module (emergency_handlers.py, trip_handlers.py, ...).

WebSocket fan-out itself lives in services/notification_service.py - these handlers only
react to events with extra work (like running the matching engine).
"""
import asyncio
import logging

from app.events.event_bus import event_bus
from app.events.event_types import EventType

logger = logging.getLogger(__name__)

# Keeps a reference to background tasks so they are not garbage-collected mid-flight.
_background: set[asyncio.Task] = set()


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)


async def _recommend_for(emergency_id: int) -> None:
    """Run matching in its own session and push the result to the dispatchers.

    Deliberately a background task: matching calls OSRM once per candidate, and the
    caller's POST /emergencies must not wait for that. The dispatcher gets the
    recommendation a moment after the SOS card appears.
    """
    from fastapi import HTTPException

    from app.core.config import settings
    from app.database.database import SessionLocal
    from app.services import dispatch_service, matching_service, notification_service
    try:
        async with SessionLocal() as db:
            # exclude_declined: an ambulance that already refused (or never answered) this
            # case is not offered it again - the next-nearest one is.
            result = await matching_service.recommend(db, emergency_id, exclude_declined=True)
            candidates = result.get("candidates", [])
            await notification_service.publish_recommendations(emergency_id, candidates)

            if settings.auto_dispatch:
                eligible = [c for c in candidates if c.get("eligible")]
                if not eligible:
                    logger.info("Auto-dispatch: no dispatchable ambulance for %s", emergency_id)
                # Best-ranked first. If that ambulance turns out to be tied up (for example it
                # still holds an offer nobody answered), try the NEXT one instead of giving up -
                # otherwise the caller waits for a dispatcher while a free ambulance sits idle.
                for cand in eligible:
                    try:
                        # dispatcher_id=None marks a system dispatch in the audit trail
                        await dispatch_service.confirm_dispatch(
                            db, None, emergency_id, cand["ambulance_id"], score=cand["score"])
                        break
                    except HTTPException as exc:
                        logger.info("Auto-dispatch: ambulance %s skipped for %s: %s",
                                    cand["ambulance_id"], emergency_id, exc.detail)
                        await db.rollback()
                        # Only an ambulance problem is worth another candidate. A cancelled
                        # emergency or one that already has a dispatch will not get better.
                        if not str(exc.detail).startswith("Ambulance"):
                            break
    except Exception:  # noqa: BLE001 - a failed suggestion must not break the SOS
        logger.exception("Auto-recommendation failed for emergency %s", emergency_id)


def redispatch(emergency_id: int) -> None:
    """Offer an emergency to the next-ranked ambulance (after a refusal or a timeout)."""
    _spawn(_recommend_for(emergency_id))


async def on_sos_created(payload: dict) -> None:
    logger.info("SOS created: %s", payload)
    emergency_id = payload.get("emergency_id")
    if emergency_id is not None:
        _spawn(_recommend_for(emergency_id))


async def on_trip_completed(payload: dict) -> None:
    """A vehicle just became free - if anything is still waiting, suggest it immediately."""
    from app.database.database import SessionLocal
    from app.domain.enums import EmergencyStatus as E
    from app.models.emergency import Emergency
    from sqlalchemy import select
    try:
        async with SessionLocal() as db:
            waiting = (await db.execute(
                select(Emergency.id)
                .where(Emergency.status.in_([E.CREATED.value, E.DISPATCHING.value]))
                .order_by(Emergency.priority, Emergency.id).limit(1)
            )).scalars().first()
        if waiting is not None:
            _spawn(_recommend_for(waiting))
    except Exception:  # noqa: BLE001
        logger.exception("Re-recommendation after trip completion failed")


def register_handlers() -> None:
    event_bus.subscribe(EventType.SOS_CREATED, on_sos_created)
    event_bus.subscribe(EventType.RETURNING, on_trip_completed)
    event_bus.subscribe(EventType.TRIP_COMPLETED, on_trip_completed)
