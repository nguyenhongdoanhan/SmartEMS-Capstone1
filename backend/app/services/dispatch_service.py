r"""Dispatcher-side decisions: confirm an ambulance for an emergency, or cancel a dispatch.

This closes the gap between "an SOS exists" and "a driver has something to accept".
The driver-side half (accept / reject / trip FSM) lives in api/dispatch.py.

Lifecycle of a Dispatch row:
    (none) --confirm_dispatch--> CONFIRMED --driver accept--> ACCEPTED --> Trip FSM runs
                                     |                   \--driver reject--> REJECTED
                                     \--cancel_dispatch--> REJECTED (dispatcher withdrew)
"""
import logging
from datetime import datetime, timezone

from fastapi import HTTPException
from geoalchemy2 import Geometry
from sqlalchemy import cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.enums import AmbulanceStatus as S
from app.domain.enums import DispatchStatus as D
from app.domain.enums import EmergencyStatus as E
from app.models.ambulance import Ambulance
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.trip import Trip
from app.services import matching_service, notification_service, routing_service, trip_service

logger = logging.getLogger(__name__)

ACTIVE_DISPATCH = (D.RECOMMENDED.value, D.CONFIRMED.value, D.ACCEPTED.value)
DISPATCHABLE = (S.AVAILABLE.value, S.RETURNING.value)


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def _active_dispatch_for_emergency(db: AsyncSession, emergency_id: int) -> Dispatch | None:
    return (await db.execute(
        select(Dispatch).where(Dispatch.emergency_id == emergency_id,
                               Dispatch.status.in_(ACTIVE_DISPATCH))
    )).scalars().first()


async def _unfinished_trip_for_ambulance(db: AsyncSession, ambulance_id: int) -> Trip | None:
    """The ambulance's current trip, if it has not reached AVAILABLE yet."""
    return (await db.execute(
        select(Trip).join(Dispatch, Trip.dispatch_id == Dispatch.id)
        .where(Dispatch.ambulance_id == ambulance_id,
               Trip.status.not_in([S.AVAILABLE.value]))
        .order_by(Trip.id.desc()).limit(1)
    )).scalars().first()


async def _ambulance_coords(db: AsyncSession, ambulance_id: int) -> tuple[float, float] | None:
    geom = cast(Ambulance.current_location, Geometry)
    row = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(Ambulance.id == ambulance_id)
    )).first()
    if row is None or row[0] is None:
        return None
    return row[0], row[1]


async def confirm_dispatch(db: AsyncSession, dispatcher_id: int, emergency_id: int,
                           ambulance_id: int, score: float | None = None) -> dict:
    """Assign `ambulance_id` to `emergency_id` and notify the driver.

    Rejects (409) if the emergency already has an active dispatch, if the emergency is
    finished, or if the ambulance is busy on another emergency. A RETURNING ambulance is
    allowed - that is the returning-trip optimisation - and its return trip is closed out
    first so the FSM stays consistent.
    """
    found = await matching_service.emergency_coords(db, emergency_id)
    if found is None:
        raise HTTPException(404, "Emergency not found or has no location")
    emergency, lat, lng = found

    if emergency.status in (E.COMPLETED.value, E.CANCELLED.value):
        raise HTTPException(409, f"Emergency is {emergency.status}")

    existing = await _active_dispatch_for_emergency(db, emergency_id)
    if existing is not None:
        raise HTTPException(409, f"Emergency already has dispatch {existing.id} "
                                 f"({existing.status})")

    ambulance = await db.get(Ambulance, ambulance_id)
    if ambulance is None:
        raise HTTPException(404, "Ambulance not found")
    if ambulance.status not in DISPATCHABLE:
        raise HTTPException(409, f"Ambulance is {ambulance.status}, "
                                 f"expected one of {', '.join(DISPATCHABLE)}")

    # An empty ambulance on its way back is re-assignable - that IS the returning-trip
    # optimisation (WBS 4.5). Anything earlier in the lifecycle still carries a patient
    # or is committed to a scene, so it stays busy.
    reassignable = ambulance.status == S.RETURNING.value
    busy = (await db.execute(
        select(Dispatch).where(Dispatch.ambulance_id == ambulance_id,
                               Dispatch.status.in_([D.CONFIRMED.value, D.ACCEPTED.value]))
    )).scalars().all()
    for other in busy:
        trip = (await db.execute(
            select(Trip).where(Trip.dispatch_id == other.id)
        )).scalars().first()
        if trip is not None and trip.status == S.AVAILABLE.value:
            continue  # finished job, not a conflict
        if reassignable and trip is not None and trip.status == S.RETURNING.value:
            continue  # the return leg is closed out below
        raise HTTPException(409, f"Ambulance is already on dispatch {other.id} "
                                 f"(emergency {other.emergency_id})")

    # Returning-trip reallocation: close the return leg before starting a new assignment,
    # otherwise the old Trip would sit in RETURNING forever.
    reassigned_from = None
    if ambulance.status == S.RETURNING.value:
        old_trip = await _unfinished_trip_for_ambulance(db, ambulance_id)
        if old_trip is not None and old_trip.status == S.RETURNING.value:
            reassigned_from = old_trip.id
            await trip_service.change_status(db, old_trip, S.AVAILABLE)
            ambulance.status = S.AVAILABLE.value

    dispatch = Dispatch(emergency_id=emergency_id, ambulance_id=ambulance_id,
                        dispatcher_id=dispatcher_id, status=D.CONFIRMED.value, score=score)
    db.add(dispatch)
    emergency.status = E.ASSIGNED.value
    await db.flush()  # assign dispatch.id before commit expires the attributes
    result = {
        "id": dispatch.id,
        "emergency_id": emergency_id,
        "ambulance_id": ambulance_id,
        "status": dispatch.status,
        "score": score,
        "reassigned_from_trip": reassigned_from,
    }
    await db.commit()

    # Route for the driver's navigation screen and the dispatcher's polyline.
    eta_s = distance_m = None
    route_coords = None
    coords = await _ambulance_coords(db, ambulance_id)
    if coords is not None:
        route = await routing_service.get_route(coords, (lat, lng))
        eta_s, distance_m = route.duration_s, route.distance_m
        if route.geometry and route.geometry.get("coordinates"):
            route_coords = [[c[1], c[0]] for c in route.geometry["coordinates"]]
    result["eta_s"] = round(eta_s) if eta_s else None
    result["distance_m"] = round(distance_m) if distance_m else None

    await notification_service.publish_dispatch_assigned(
        db, dispatch, emergency, lat, lng,
        eta_s=eta_s, distance_m=distance_m, route=route_coords,
    )
    if reassigned_from is not None:
        await notification_service.publish_reassign_offer(
            db, dispatch, emergency, eta_s, gain_s=None
        )
    logger.info("Dispatch %s confirmed: emergency %s -> ambulance %s",
                dispatch.id, emergency_id, ambulance_id)
    return result


async def auto_dispatch(db: AsyncSession, dispatcher_id: int, emergency_id: int) -> dict:
    """Pick the top recommendation and confirm it. Convenience for demos and load tests."""
    result = await matching_service.recommend(db, emergency_id)
    best = next((c for c in result.get("candidates", []) if c.get("eligible")), None)
    if best is None:
        raise HTTPException(409, "No dispatchable ambulance found for this emergency")
    return await confirm_dispatch(db, dispatcher_id, emergency_id,
                                  best["ambulance_id"], score=best["score"])


async def cancel_dispatch(db: AsyncSession, dispatch_id: int) -> dict:
    """Dispatcher withdraws a dispatch. Allowed until the trip has left DISPATCHED."""
    dispatch = await db.get(Dispatch, dispatch_id)
    if dispatch is None:
        raise HTTPException(404, "Dispatch not found")
    if dispatch.status in (D.REJECTED.value,):
        raise HTTPException(409, f"Dispatch is already {dispatch.status}")

    trip = (await db.execute(
        select(Trip).where(Trip.dispatch_id == dispatch_id)
    )).scalars().first()
    if trip is not None and trip.status not in (S.DISPATCHED.value, S.EN_ROUTE.value):
        raise HTTPException(409, f"Trip is {trip.status}, too late to cancel")

    dispatch.status = D.REJECTED.value
    dispatch.responded_at = _now()
    ambulance = await db.get(Ambulance, dispatch.ambulance_id)
    if ambulance is not None and ambulance.status in (S.DISPATCHED.value, S.EN_ROUTE.value):
        ambulance.status = S.AVAILABLE.value
    emergency = await db.get(Emergency, dispatch.emergency_id)
    if emergency is not None and emergency.status not in (E.COMPLETED.value, E.CANCELLED.value):
        emergency.status = E.CREATED.value  # back into the queue for another ambulance

    if trip is not None:
        trip.status = S.AVAILABLE.value
        trip.completed_at = _now()

    result = {"id": dispatch.id, "status": dispatch.status,
              "emergency_id": dispatch.emergency_id}
    await db.commit()

    # Put the emergency back on the dispatchers' queue so it is not silently lost.
    if emergency is not None:
        found = await matching_service.emergency_coords(db, dispatch.emergency_id)
        if found is not None:
            await notification_service.publish_new_emergency(db, found[0], found[1], found[2])
    logger.info("Dispatch %s cancelled", dispatch_id)
    return result


async def list_dispatches(db: AsyncSession, limit: int = 100) -> list[dict]:
    """Dispatch board for the dispatcher: newest first, with trip + ambulance context."""
    rows = await db.execute(
        select(Dispatch, Ambulance.plate_number, Trip.id, Trip.status)
        .join(Ambulance, Dispatch.ambulance_id == Ambulance.id)
        .outerjoin(Trip, Trip.dispatch_id == Dispatch.id)
        .order_by(Dispatch.id.desc()).limit(limit)
    )
    return [
        {"id": d.id, "emergency_id": d.emergency_id, "ambulance_id": d.ambulance_id,
         "plate_number": plate, "status": d.status, "score": d.score,
         "dispatcher_id": d.dispatcher_id,
         "created_at": d.created_at, "responded_at": d.responded_at,
         "trip_id": trip_id, "trip_status": trip_status}
        for d, plate, trip_id, trip_status in rows.all()
    ]
