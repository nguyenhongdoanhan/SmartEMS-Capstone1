from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.enums import AmbulanceStatus as S
from app.domain.enums import EmergencyStatus as E
from app.domain.trip_fsm import assert_transition
from app.events.event_types import EventType
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.trip import Trip
from app.services import notification_service

TIMESTAMP_FIELD = {S.DISPATCHED: "dispatched_at", S.EN_ROUTE: "en_route_at",
                   S.ON_SCENE: "on_scene_at",
                   S.TRANSPORTING: "transporting_at", S.AT_HOSPITAL: "at_hospital_at",
                   S.RETURNING: "returning_at", S.AVAILABLE: "completed_at"}
EVENT_FOR = {S.DISPATCHED: EventType.DRIVER_ACCEPTED, S.EN_ROUTE: EventType.DRIVER_EN_ROUTE,
             S.ON_SCENE: EventType.ARRIVED_ON_SCENE,
             S.TRANSPORTING: EventType.TRANSPORTING, S.AT_HOSPITAL: EventType.AT_HOSPITAL,
             S.RETURNING: EventType.RETURNING, S.AVAILABLE: EventType.TRIP_COMPLETED}

# Emergency status driven by the trip status (PMP 9-state mapping, tong_hop.md 3.1)
EMERGENCY_STATUS_FOR = {S.DISPATCHED: E.IN_PROGRESS, S.EN_ROUTE: E.IN_PROGRESS,
                        S.ON_SCENE: E.IN_PROGRESS, S.TRANSPORTING: E.IN_PROGRESS,
                        S.AT_HOSPITAL: E.IN_PROGRESS, S.RETURNING: E.COMPLETED,
                        S.AVAILABLE: E.COMPLETED}


async def change_status(db: AsyncSession, trip: Trip, new_status: S) -> Trip:
    """Validate through the FSM, stamp the time, keep the emergency in sync, publish the event.

    The caller is responsible for keeping ambulances.status in sync (api/dispatch.py does it
    in the same transaction) - this function owns the trip and its emergency only.
    """
    assert_transition(S(trip.status), new_status)
    trip.status = new_status.value
    setattr(trip, TIMESTAMP_FIELD[new_status], datetime.now(timezone.utc))

    dispatch = await db.get(Dispatch, trip.dispatch_id)
    emergency = await db.get(Emergency, dispatch.emergency_id) if dispatch else None
    if emergency is not None:
        emergency.status = EMERGENCY_STATUS_FOR[new_status].value
    await db.commit()

    await notification_service.publish_trip_status(
        db, trip, new_status, EVENT_FOR[new_status], dispatch=dispatch, emergency=emergency
    )

    if new_status is S.AVAILABLE:
        # The trip is over, so this is the moment someone may want to replay its route.
        # Write out whatever GPS points are still sitting in the batch buffer instead of
        # leaving up to BATCH_SIZE-1 of them stuck until the next trip or a restart.
        from app.services import tracking_service
        await tracking_service.flush_history(db)
    return trip
