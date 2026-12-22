"""Housekeeping that keeps dispatching honest: unanswered offers expire, dead cases close.

Why this exists. A dispatch stays CONFIRMED until the driver answers. If nobody answers (phone
off, app closed, driver away) the ambulance used to stay locked to that case FOREVER: matching
skipped it, `confirm_dispatch` refused it ("already on dispatch N"), and the next SOS found
fewer and fewer free ambulances until the system seemed to have none. Real dispatch centres
give a unit a few seconds to acknowledge and then move on to the next one. This does the same:

  1. OFFER TIMEOUT   a CONFIRMED dispatch with no trip, older than `offer_timeout_s`, expires:
                     the driver's offer is withdrawn, the ambulance is free again, the case goes
                     back to the queue and auto-dispatch offers it to the NEXT-ranked ambulance
                     (the one that timed out is excluded for this case).
  2. ABANDONED CASES an emergency still open after STALE_AFTER (test leftovers, forgotten cases)
                     is closed, which also releases any ambulance it was holding.

`sweep()` is one pass; `run_forever()` calls it every SWEEP_EVERY_S from the app lifespan.
"""
import asyncio
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.core.config import settings
from app.database.database import SessionLocal
from app.domain.enums import DispatchStatus as D
from app.domain.enums import EmergencyStatus as E
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.trip import Trip
from app.models.user import User
from app.services import emergency_service, notification_service

logger = logging.getLogger(__name__)

SWEEP_EVERY_S = 5


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def close_abandoned_cases() -> int:
    """Close emergencies that have been open longer than STALE_AFTER. Returns how many."""
    closed = 0
    async with SessionLocal() as db:
        cutoff = _now() - emergency_service.STALE_AFTER
        rows = (await db.execute(
            select(Emergency.id, Emergency.caller_id)
            .where(Emergency.status.not_in([E.COMPLETED.value, E.CANCELLED.value]),
                   Emergency.created_at < cutoff)
        )).all()
    for emergency_id, caller_id in rows:
        try:
            async with SessionLocal() as db:
                caller = await db.get(User, caller_id)
                if caller is None:
                    continue
                await emergency_service.cancel_emergency(db, emergency_id, caller, force=True)
                closed += 1
                logger.info("Closed abandoned emergency %s", emergency_id)
        except Exception:  # noqa: BLE001 - one bad row must not stop the sweep
            logger.exception("Could not close abandoned emergency %s", emergency_id)
    return closed


async def expire_unanswered_offers() -> int:
    """Withdraw offers the driver never answered, then re-dispatch. Returns how many expired."""
    from app.events import handlers  # local import: handlers imports services too

    cutoff = _now() - timedelta(seconds=settings.offer_timeout_s)
    expired: list[tuple[int, int, int]] = []  # (dispatch_id, emergency_id, ambulance_id)
    driver_channels: dict[int, list[str]] = {}

    async with SessionLocal() as db:
        offers = (await db.execute(
            select(Dispatch).where(Dispatch.status == D.CONFIRMED.value,
                                   Dispatch.created_at < cutoff)
        )).scalars().all()
        for dispatch in offers:
            has_trip = (await db.execute(
                select(Trip.id).where(Trip.dispatch_id == dispatch.id)
            )).first()
            if has_trip is not None:
                continue  # already accepted into a trip, not an unanswered offer
            dispatch.status = D.REJECTED.value
            dispatch.responded_at = _now()
            emergency = await db.get(Emergency, dispatch.emergency_id)
            if emergency is not None and emergency.status == E.ASSIGNED.value:
                emergency.status = E.CREATED.value  # back in the queue
            driver_channels[dispatch.id] = [
                f"user:{d}" for d in
                await notification_service.driver_ids_for_ambulance(db, dispatch.ambulance_id)
            ]
            expired.append((dispatch.id, dispatch.emergency_id, dispatch.ambulance_id))
        if expired:
            await db.commit()

    for dispatch_id, emergency_id, ambulance_id in expired:
        logger.info("Offer %s (emergency %s, ambulance %s) expired after %ss without an answer",
                    dispatch_id, emergency_id, ambulance_id, settings.offer_timeout_s)
        message = {"type": "dispatch_expired", "dispatch_id": dispatch_id,
                   "emergency_id": emergency_id, "ambulance_id": ambulance_id,
                   "reason": "timeout"}
        await notification_service.fan_out(["dispatchers", *driver_channels[dispatch_id]], message)
        # Offer it to the next-ranked ambulance (the one that timed out is excluded).
        handlers.redispatch(emergency_id)
    return len(expired)


async def sweep() -> None:
    from app.events import handlers

    if await close_abandoned_cases():
        # Closing a case frees its ambulance: offer it to whoever is still waiting.
        await handlers.on_trip_completed({})
    await expire_unanswered_offers()


async def run_forever() -> None:
    """Background loop for the app lifespan. Never raises: a failed pass is just retried."""
    while True:
        try:
            await sweep()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("Offer sweep failed")
        await asyncio.sleep(SWEEP_EVERY_S)
