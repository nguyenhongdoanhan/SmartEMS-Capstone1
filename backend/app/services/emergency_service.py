from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from geoalchemy2 import Geometry, WKTElement
from sqlalchemy import cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.enums import AmbulanceStatus as S
from app.domain.enums import DispatchStatus as D
from app.domain.enums import EmergencyStatus as E
from app.models.ambulance import Ambulance
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.event_log import EventLog
from app.models.trip import Trip
from app.models.user import DriverProfile, User
from app.schemas.emergency import EmergencyCreate
from app.services import notification_service

# A caller may cancel by themselves only until a DRIVER HAS ACCEPTED. Until then nobody is
# driving anywhere: the ambulance is merely reserved, and cancelling frees it again.
# ASSIGNED is in the list on purpose: with AUTO_DISPATCH on, an emergency leaves CREATED
# about one second after it is filed, so (CREATED, DISPATCHING) alone left a 1-second window.
# After the driver accepts (IN_PROGRESS) the caller can only REQUEST a cancellation (see
# request_cancel) and a dispatcher decides, as in a real dispatch centre.
CANCELLABLE = (E.CREATED.value, E.DISPATCHING.value, E.ASSIGNED.value)

# A real emergency is over within hours. Anything still open after this long was abandoned
# (tester went home, phone changed place): the caller app stops resuming it and the next
# GET /emergencies/mine closes it.
STALE_AFTER = timedelta(hours=6)

# timestamp column -> (EventType the mobile app labels, AmbulanceStatus at that moment).
# The status must be the one the trip had AT that milestone, not trip.status today,
# otherwise every row of a finished trip reads "AVAILABLE".
TRIP_TIMESTAMPS = [
    ("dispatched_at", "DRIVER_ACCEPTED", S.DISPATCHED.value),
    ("en_route_at", "DRIVER_EN_ROUTE", S.EN_ROUTE.value),
    ("on_scene_at", "ARRIVED_ON_SCENE", S.ON_SCENE.value),
    ("transporting_at", "TRANSPORTING", S.TRANSPORTING.value),
    ("at_hospital_at", "AT_HOSPITAL", S.AT_HOSPITAL.value),
    ("returning_at", "RETURNING", S.RETURNING.value),
    ("completed_at", "TRIP_COMPLETED", S.AVAILABLE.value),
]


async def create_emergency(db: AsyncSession, caller_id: int, data: EmergencyCreate) -> Emergency:
    em = Emergency(
        caller_id=caller_id,
        description=data.description,
        address=data.address,
        priority=data.priority or 2,
        location=WKTElement(f"POINT({data.longitude} {data.latitude})", srid=4326),
    )
    db.add(em)
    await db.commit()
    await db.refresh(em)
    await notification_service.publish_new_emergency(db, em, data.latitude, data.longitude)
    return em


async def list_emergencies(db: AsyncSession, status: str | None = None,
                           limit: int = 100) -> list[dict]:
    geom = cast(Emergency.location, Geometry)
    stmt = (select(Emergency, func.ST_Y(geom).label("lat"), func.ST_X(geom).label("lng"),
                   User.full_name, User.phone)
            .outerjoin(User, Emergency.caller_id == User.id)
            .order_by(Emergency.created_at.desc()).limit(limit))
    if status:
        stmt = stmt.where(Emergency.status == status)
    rows = await db.execute(stmt)
    found = rows.all()
    # Pending requests only matter while the case is open; one query for the whole page.
    requests = await cancel_request_state(
        db, [e.id for e, *_ in found
             if e.status not in (E.COMPLETED.value, E.CANCELLED.value)])
    return [
        {"id": e.id, "status": e.status, "priority": e.priority, "description": e.description,
         "address": e.address, "latitude": lat, "longitude": lng, "created_at": e.created_at,
         "caller_name": name, "caller_phone": phone, "rating": e.rating,
         "cancel_request": requests.get(e.id)}
        for e, lat, lng, name, phone in found
    ]


async def _load_owned(db: AsyncSession, emergency_id: int, user: User) -> Emergency:
    """Fetch an emergency the user is allowed to see: their own, or any if staff."""
    em = await db.get(Emergency, emergency_id)
    if em is None:
        raise HTTPException(404, "Emergency not found")
    if user.role == "caller" and em.caller_id != user.id:
        raise HTTPException(403, "Not your emergency")
    return em


async def get_detail(db: AsyncSession, emergency_id: int, user: User) -> dict:
    """Emergency + assigned ambulance + trip timeline. Drives the caller's tracking screen."""
    em = await _load_owned(db, emergency_id, user)
    geom = cast(Emergency.location, Geometry)
    coords = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(Emergency.id == emergency_id)
    )).first()

    out = {
        "id": em.id, "status": em.status, "priority": em.priority,
        "description": em.description, "address": em.address,
        "latitude": coords[0] if coords else None,
        "longitude": coords[1] if coords else None,
        "created_at": em.created_at, "rating": em.rating,
        "dispatch": None, "trip": None, "ambulance": None, "timeline": [],
        "cancel_request": (await cancel_request_state(db, [em.id])).get(em.id),
    }

    row = (await db.execute(
        select(Dispatch, Trip, Ambulance)
        .outerjoin(Trip, Trip.dispatch_id == Dispatch.id)
        .outerjoin(Ambulance, Dispatch.ambulance_id == Ambulance.id)
        .where(Dispatch.emergency_id == emergency_id,
               Dispatch.status.in_([D.CONFIRMED.value, D.ACCEPTED.value]))
        .order_by(Dispatch.id.desc()).limit(1)
    )).first()

    timeline = [{"status": "CREATED", "event": "SOS_CREATED", "at": em.created_at}]
    if row is not None:
        dispatch, trip, ambulance = row
        out["dispatch"] = {"id": dispatch.id, "status": dispatch.status,
                           "score": dispatch.score, "created_at": dispatch.created_at}
        timeline.append({"status": "ASSIGNED", "event": "AMBULANCE_ASSIGNED",
                         "at": dispatch.created_at})
        if ambulance is not None:
            amb_geom = cast(Ambulance.current_location, Geometry)
            pos = (await db.execute(
                select(func.ST_Y(amb_geom), func.ST_X(amb_geom))
                .where(Ambulance.id == ambulance.id)
            )).first()
            out["ambulance"] = {
                "id": ambulance.id, "plate_number": ambulance.plate_number,
                "status": ambulance.status,
                "latitude": pos[0] if pos else None,
                "longitude": pos[1] if pos else None,
            }
            # Who is driving it. The caller's tracking screen offers a call/SMS button,
            # and without this it had no number to dial. Only the name and phone are
            # exposed - never the driver's email or account id.
            driver = (await db.execute(
                select(User.full_name, User.phone)
                .join(DriverProfile, DriverProfile.user_id == User.id)
                .where(DriverProfile.ambulance_id == ambulance.id)
                .limit(1)
            )).first()
            if driver is not None:
                out["ambulance"]["driver_name"] = driver[0]
                out["ambulance"]["driver_phone"] = driver[1]
        if trip is not None:
            out["trip"] = {"id": trip.id, "status": trip.status,
                           "hospital_id": trip.hospital_id,
                           "patient_note": trip.patient_note}
            for field, event, status_at in TRIP_TIMESTAMPS:
                at = getattr(trip, field, None)
                if at is not None:
                    timeline.append({"status": status_at, "event": event, "at": at})
    out["timeline"] = timeline
    return out


async def my_active(db: AsyncSession, caller_id: int) -> dict | None:
    """The caller's emergency that is still running - lets the app resume after a restart."""
    em = (await db.execute(
        select(Emergency).where(Emergency.caller_id == caller_id,
                                Emergency.status.not_in([E.COMPLETED.value,
                                                         E.CANCELLED.value]))
        .order_by(Emergency.id.desc()).limit(1)
    )).scalars().first()
    if em is None:
        return None
    user = await db.get(User, caller_id)
    if _is_stale(em):
        # Left over from an earlier session (e.g. a test at another place yesterday):
        # close it so the app starts clean and the next SOS uses the CURRENT GPS position.
        await cancel_emergency(db, em.id, user, force=True)
        return None
    return await get_detail(db, em.id, user)


async def my_history(db: AsyncSession, caller_id: int, limit: int = 50) -> list[dict]:
    geom = cast(Emergency.location, Geometry)
    rows = await db.execute(
        select(Emergency, func.ST_Y(geom), func.ST_X(geom))
        .where(Emergency.caller_id == caller_id)
        .order_by(Emergency.id.desc()).limit(limit)
    )
    return [
        {"id": e.id, "status": e.status, "priority": e.priority, "address": e.address,
         "description": e.description, "latitude": lat, "longitude": lng,
         "created_at": e.created_at, "rating": e.rating}
        for e, lat, lng in rows.all()
    ]


def _is_stale(em: Emergency) -> bool:
    """A case nobody finished: the app must not keep resuming it forever."""
    if em.created_at is None:
        return False
    created = em.created_at if em.created_at.tzinfo else em.created_at.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - created > STALE_AFTER


async def cancel_emergency(db: AsyncSession, emergency_id: int, user: User,
                           force: bool = False) -> dict:
    """Close an emergency. Who may do it follows real dispatch practice:

    - the CALLER only while nobody has accepted yet (CANCELLABLE) - after that they can
      only *ask* (request_cancel) and a dispatcher decides;
    - STAFF (dispatcher/admin) at any open step, after verifying with the caller;
    - the system itself (force=True) for an abandoned case, see my_active.
    """
    em = await _load_owned(db, emergency_id, user)
    if em.status not in CANCELLABLE and user.role == "caller" and not force:
        raise HTTPException(409, f"Emergency is {em.status}: send a cancellation request "
                                 "and a dispatcher will confirm it")
    if em.status in (E.COMPLETED.value, E.CANCELLED.value):
        raise HTTPException(409, f"Emergency is already {em.status}")

    em.status = E.CANCELLED.value
    # Release anything already assigned so the ambulance does not stay stuck. The case may
    # already be ACCEPTED (driver rolling, trip open): close those too, otherwise the
    # ambulance would stay "busy" on a case that no longer exists.
    open_states = [D.RECOMMENDED.value, D.CONFIRMED.value, D.ACCEPTED.value]
    dispatches = (await db.execute(
        select(Dispatch).where(Dispatch.emergency_id == emergency_id,
                               Dispatch.status.in_(open_states))
    )).scalars().all()
    # Drivers already told to go: their phone is showing a dispatch alert for a case that
    # no longer exists, so they have to be told as well.
    driver_channels: list[str] = []
    for d in dispatches:
        was_accepted = d.status == D.ACCEPTED.value
        d.status = D.REJECTED.value
        d.responded_at = datetime.now(timezone.utc)
        ambulance = await db.get(Ambulance, d.ambulance_id)
        busy = (S.DISPATCHED.value, S.EN_ROUTE.value)
        if was_accepted:
            busy += (S.ON_SCENE.value, S.TRANSPORTING.value, S.AT_HOSPITAL.value, S.RETURNING.value)
            trip = (await db.execute(select(Trip).where(Trip.dispatch_id == d.id))).scalars().first()
            if trip is not None and trip.completed_at is None:
                trip.status = S.AVAILABLE.value
                trip.completed_at = datetime.now(timezone.utc)
        if ambulance is not None and ambulance.status in busy:
            ambulance.status = S.AVAILABLE.value
        for driver_id in await notification_service.driver_ids_for_ambulance(db, d.ambulance_id):
            driver_channels.append(f"user:{driver_id}")
    await db.commit()

    await notification_service.fan_out(
        ["dispatchers", f"user:{em.caller_id}", *driver_channels],
        {"type": "emergency_cancelled", "emergency_id": em.id, "status": em.status},
    )
    return {"id": em.id, "status": em.status}


# --------------------------------------------------------------------------- cancel requests
# Once a driver has accepted, the caller cannot simply switch the ambulance off: a crew
# is already rolling and the "patient is fine" message may come from a bystander. Real
# dispatch centres treat it as a REQUEST that the dispatcher verifies (calls back) before
# the unit is stood down. The request is kept as audit rows in event_logs, so no schema
# change: the latest CANCEL_REQUESTED / CANCEL_REJECTED row of an emergency is its state.
CANCEL_REQUESTED = "CANCEL_REQUESTED"
CANCEL_REJECTED = "CANCEL_REJECTED"
# From the moment the ambulance is on scene a patient exists and the crew owns the case.
TOO_LATE_TRIP = (S.ON_SCENE.value, S.TRANSPORTING.value, S.AT_HOSPITAL.value, S.RETURNING.value)


async def cancel_request_state(db: AsyncSession, emergency_ids: list[int]) -> dict[int, dict]:
    """{emergency_id: {"state": PENDING|REJECTED, "reason", "note", "at"}} for those that have one."""
    if not emergency_ids:
        return {}
    rows = (await db.execute(
        select(EventLog)
        .where(EventLog.event_type.in_([CANCEL_REQUESTED, CANCEL_REJECTED]),
               EventLog.payload["emergency_id"].as_integer().in_(emergency_ids))
        .order_by(EventLog.id.asc())
    )).scalars().all()
    out: dict[int, dict] = {}
    for row in rows:  # ascending: the last row of each emergency wins
        p = row.payload or {}
        out[p["emergency_id"]] = {
            "state": "PENDING" if row.event_type == CANCEL_REQUESTED else "REJECTED",
            "reason": p.get("reason"), "note": p.get("note"), "at": row.created_at,
        }
    return out


async def request_cancel(db: AsyncSession, emergency_id: int, user: User,
                         reason: str | None) -> dict:
    """Caller's "I no longer need the ambulance". Returns what actually happened:
    CANCELLED (nobody had accepted - done at once) or REQUESTED (dispatcher must confirm)."""
    em = await _load_owned(db, emergency_id, user)
    if em.status in (E.COMPLETED.value, E.CANCELLED.value):
        raise HTTPException(409, f"Emergency is already {em.status}")
    if em.status in CANCELLABLE:
        await cancel_emergency(db, emergency_id, user)
        return {"result": "CANCELLED", "id": emergency_id, "status": E.CANCELLED.value}

    trip = (await db.execute(
        select(Trip).join(Dispatch, Trip.dispatch_id == Dispatch.id)
        .where(Dispatch.emergency_id == emergency_id, Dispatch.status == D.ACCEPTED.value)
        .order_by(Trip.id.desc()).limit(1)
    )).scalars().first()
    if trip is not None and trip.status in TOO_LATE_TRIP:
        raise HTTPException(409, "The ambulance has already reached the scene - "
                                 "call the dispatch centre instead")

    current = (await cancel_request_state(db, [emergency_id])).get(emergency_id)
    if current and current["state"] == "PENDING":
        return {"result": "REQUESTED", "id": emergency_id, "status": em.status}

    db.add(EventLog(event_type=CANCEL_REQUESTED,
                    payload={"emergency_id": emergency_id, "caller_id": user.id,
                             "reason": (reason or "").strip() or None}))
    await db.commit()
    await notification_service.fan_out(["dispatchers"], {
        "type": "cancel_requested", "emergency_id": emergency_id,
        "reason": (reason or "").strip() or None,
    })
    return {"result": "REQUESTED", "id": emergency_id, "status": em.status}


async def resolve_cancel_request(db: AsyncSession, emergency_id: int, staff: User,
                                 approve: bool, note: str | None) -> dict:
    """Dispatcher's decision after calling the caller back."""
    em = await _load_owned(db, emergency_id, staff)
    current = (await cancel_request_state(db, [emergency_id])).get(emergency_id)
    if current is None or current["state"] != "PENDING":
        raise HTTPException(409, "There is no pending cancellation request for this emergency")
    if approve:
        return await cancel_emergency(db, emergency_id, staff)
    db.add(EventLog(event_type=CANCEL_REJECTED,
                    payload={"emergency_id": emergency_id, "by": staff.id,
                             "note": (note or "").strip() or None}))
    await db.commit()
    # The caller must learn the ambulance is still coming - silence would read as "stopped".
    await notification_service.fan_out(
        ["dispatchers", f"user:{em.caller_id}"],
        {"type": "cancel_rejected", "emergency_id": emergency_id,
         "note": (note or "").strip() or None},
    )
    return {"id": emergency_id, "status": em.status, "result": "REJECTED"}


async def rate_emergency(db: AsyncSession, emergency_id: int, user: User,
                         stars: int, note: str | None = None) -> dict:
    em = await _load_owned(db, emergency_id, user)
    em.rating = stars
    em.rating_note = note
    await db.commit()
    return {"id": em.id, "rating": em.rating, "rating_note": em.rating_note}
