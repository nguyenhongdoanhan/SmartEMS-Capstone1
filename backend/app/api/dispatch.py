from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from geoalchemy2 import Geometry
from pydantic import BaseModel
from sqlalchemy import cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.ambulances import ensure_driver_assigned
from app.api.deps import get_db, require_role
from app.domain.enums import AmbulanceStatus as S, DispatchStatus as D, EmergencyStatus
from app.domain.trip_fsm import InvalidTransition, assert_transition
from app.events.event_types import EventType
from app.models.ambulance import Ambulance
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.trip import Trip
from app.models.hospital import Hospital
from app.models.user import DriverProfile, User
from app.schemas.dispatch import DispatchCreate, DispatchOut, HospitalPick, PatientNote
from app.services import dispatch_service, notification_service, trip_service

router = APIRouter()


class TripStatusUpdate(BaseModel):
    status: Literal["EN_ROUTE", "ON_SCENE", "TRANSPORTING", "AT_HOSPITAL",
                    "RETURNING", "AVAILABLE"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def _load_confirmed(db: AsyncSession, user: User, dispatch_id: int):
    dispatch = await db.get(Dispatch, dispatch_id)
    if dispatch is None:
        raise HTTPException(status_code=404, detail="Dispatch not found")
    await ensure_driver_assigned(db, user, dispatch.ambulance_id)
    if dispatch.status != D.CONFIRMED.value:
        raise HTTPException(status_code=409,
                            detail=f"Dispatch is {dispatch.status}, expected CONFIRMED")
    ambulance = await db.get(Ambulance, dispatch.ambulance_id)
    if ambulance is None:
        raise HTTPException(status_code=404, detail="Ambulance not found")
    return dispatch, ambulance


async def accept_dispatch(db: AsyncSession, user: User, dispatch_id: int) -> dict:
    dispatch, ambulance = await _load_confirmed(db, user, dispatch_id)
    if ambulance.status != S.DISPATCHED.value:
        try:
            assert_transition(S(ambulance.status), S.DISPATCHED)
        except (ValueError, InvalidTransition) as exc:
            raise HTTPException(status_code=409, detail=str(exc))
    now = _now()
    dispatch.status = D.ACCEPTED.value
    dispatch.responded_at = now
    ambulance.status = S.DISPATCHED.value
    trip = Trip(dispatch_id=dispatch.id, status=S.DISPATCHED.value, dispatched_at=now)
    db.add(trip)
    emergency = await db.get(Emergency, dispatch.emergency_id)
    if emergency is not None:
        emergency.status = EmergencyStatus.IN_PROGRESS.value
    await db.flush()  # gives the trip its id before commit expires attributes
    result = {"id": dispatch.id, "status": dispatch.status, "trip_id": trip.id,
              "emergency_id": dispatch.emergency_id, "ambulance_id": dispatch.ambulance_id}
    await db.commit()
    # Tell the caller and the dispatchers that a driver is on the case.
    await notification_service.publish_trip_status(
        db, trip, S.DISPATCHED, EventType.DRIVER_ACCEPTED,
        dispatch=dispatch, emergency=emergency,
    )
    return result


async def reject_dispatch(db: AsyncSession, user: User, dispatch_id: int) -> dict:
    dispatch, ambulance = await _load_confirmed(db, user, dispatch_id)
    dispatch.status = D.REJECTED.value
    dispatch.responded_at = _now()
    if ambulance.status in (S.DISPATCHED.value, S.EN_ROUTE.value):
        ambulance.status = S.AVAILABLE.value
    # The emergency goes back on the queue so a dispatcher can send someone else.
    emergency = await db.get(Emergency, dispatch.emergency_id)
    if emergency is not None and emergency.status == EmergencyStatus.ASSIGNED.value:
        emergency.status = EmergencyStatus.CREATED.value
    result = {"id": dispatch.id, "status": dispatch.status,
              "emergency_id": dispatch.emergency_id}
    await db.commit()
    await notification_service.fan_out(["dispatchers"], {
        "type": "dispatch_rejected", "dispatch_id": dispatch.id,
        "emergency_id": dispatch.emergency_id, "ambulance_id": dispatch.ambulance_id,
    })
    # Like a ride-hailing app: a refusal moves the case to the next-nearest ambulance at once
    # instead of leaving it for a dispatcher to notice. The refuser is excluded for this case.
    from app.events import handlers
    handlers.redispatch(dispatch.emergency_id)
    return result


async def update_trip_status(db: AsyncSession, user: User, trip_id: int, new_status: str) -> Trip:
    trip = await db.get(Trip, trip_id)
    if trip is None:
        raise HTTPException(status_code=404, detail="Trip not found")
    dispatch = await db.get(Dispatch, trip.dispatch_id)
    if dispatch is None:
        raise HTTPException(status_code=404, detail="Dispatch not found")
    await ensure_driver_assigned(db, user, dispatch.ambulance_id)
    target = S(new_status)
    try:
        assert_transition(S(trip.status), target)
    except (ValueError, InvalidTransition) as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    ambulance = await db.get(Ambulance, dispatch.ambulance_id)
    if ambulance is None:
        raise HTTPException(status_code=404, detail="Ambulance not found")
    ambulance.status = target.value  # committed together with the trip by change_status
    return await trip_service.change_status(db, trip, target)


async def list_my_dispatches(db: AsyncSession, user: User) -> list[dict]:
    """Dispatches waiting for the driver (CONFIRMED) or in progress (ACCEPTED, trip not finished)."""
    profile = (await db.execute(
        select(DriverProfile).where(DriverProfile.user_id == user.id)
    )).scalar_one_or_none()
    if profile is None or profile.ambulance_id is None:
        return []
    dispatches = (await db.execute(
        select(Dispatch).where(
            Dispatch.ambulance_id == profile.ambulance_id,
            Dispatch.status.in_([D.CONFIRMED.value, D.ACCEPTED.value]),
        ).order_by(Dispatch.id.desc())
    )).scalars().all()
    if not dispatches:
        return []
    trips = (await db.execute(
        select(Trip).where(Trip.dispatch_id.in_([d.id for d in dispatches]))
    )).scalars().all()
    trip_by_dispatch = {t.dispatch_id: t for t in trips}

    # Toạ độ + mô tả hiện trường phải đi kèm, không chỉ id.
    #
    # Màn dẫn đường D-03 vẽ bản đồ từ `caseData.coords`. Khi tài xế mở lại app giữa ca,
    # app dựng lại ca CHỈ từ endpoint này: thiếu toạ độ thì coords = null và D-03 sập
    # ngay lúc render (đọc .latitude của null) - app văng ra ngoài. Trả luôn ở đây để
    # ca khôi phục có cùng hình dạng với message WS `dispatch_assigned`.
    geom = cast(Emergency.location, Geometry)
    rows = (await db.execute(
        select(Emergency.id, func.ST_Y(geom), func.ST_X(geom),
               Emergency.address, Emergency.description, Emergency.priority)
        .where(Emergency.id.in_([d.emergency_id for d in dispatches]))
    )).all()
    emergency_by_id = {r[0]: r for r in rows}

    items = []
    for d in dispatches:
        trip = trip_by_dispatch.get(d.id)
        if trip is not None and trip.status == S.AVAILABLE.value:
            continue  # trip already completed
        em = emergency_by_id.get(d.emergency_id)
        items.append({
            "id": d.id,
            "emergency_id": d.emergency_id,
            "ambulance_id": d.ambulance_id,
            "status": d.status,
            "trip_id": trip.id if trip else None,
            "trip_status": trip.status if trip else None,
            "latitude": em[1] if em else None,
            "longitude": em[2] if em else None,
            "address": em[3] if em else None,
            "description": em[4] if em else None,
            "priority": em[5] if em else None,
        })
    return items


@router.get("", response_model=list[DispatchOut])
async def list_dispatch(limit: int = 100, db: AsyncSession = Depends(get_db),
                        _: User = Depends(require_role("dispatcher", "admin"))):
    """Dispatch board: every decision taken, newest first, with trip context."""
    return await dispatch_service.list_dispatches(db, limit=limit)


@router.post("", status_code=201)
async def create_dispatch(data: DispatchCreate, db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_role("dispatcher", "admin"))):
    """Dispatcher confirms an ambulance for an emergency -> the driver's phone rings.

    This is the step that was missing: it creates the Dispatch row that
    `POST /dispatch/{id}/accept` needs.
    """
    return await dispatch_service.confirm_dispatch(db, user.id, data.emergency_id,
                                                   data.ambulance_id, score=data.score)


@router.post("/auto/{emergency_id}", status_code=201)
async def auto_dispatch(emergency_id: int, db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_role("dispatcher", "admin"))):
    """Confirm the top-ranked ambulance without the dispatcher picking one (demo / load test)."""
    return await dispatch_service.auto_dispatch(db, user.id, emergency_id)


@router.post("/{dispatch_id}/cancel")
async def cancel(dispatch_id: int, db: AsyncSession = Depends(get_db),
                 _: User = Depends(require_role("dispatcher", "admin"))):
    return await dispatch_service.cancel_dispatch(db, dispatch_id)


@router.get("/mine")
async def my_dispatches(db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_role("driver", "admin"))):
    return await list_my_dispatches(db, user)


@router.post("/{dispatch_id}/accept")
async def accept(dispatch_id: int, db: AsyncSession = Depends(get_db),
                 user: User = Depends(require_role("driver", "admin"))):
    return await accept_dispatch(db, user, dispatch_id)


@router.post("/{dispatch_id}/reject")
async def reject(dispatch_id: int, db: AsyncSession = Depends(get_db),
                 user: User = Depends(require_role("driver", "admin"))):
    return await reject_dispatch(db, user, dispatch_id)


@router.patch("/trips/{trip_id}/status")
async def trip_status(trip_id: int, data: TripStatusUpdate, db: AsyncSession = Depends(get_db),
                      user: User = Depends(require_role("driver", "admin"))):
    await update_trip_status(db, user, trip_id, data.status)
    return {"id": trip_id, "status": data.status}


async def _load_own_trip(db: AsyncSession, user: User, trip_id: int) -> Trip:
    trip = await db.get(Trip, trip_id)
    if trip is None:
        raise HTTPException(status_code=404, detail="Trip not found")
    dispatch = await db.get(Dispatch, trip.dispatch_id)
    if dispatch is None:
        raise HTTPException(status_code=404, detail="Dispatch not found")
    await ensure_driver_assigned(db, user, dispatch.ambulance_id)
    return trip


@router.patch("/trips/{trip_id}/hospital")
async def set_hospital(trip_id: int, data: HospitalPick, db: AsyncSession = Depends(get_db),
                       user: User = Depends(require_role("driver", "admin"))):
    """Driver picks the destination hospital (screen D-05/D-06)."""
    trip = await _load_own_trip(db, user, trip_id)
    hospital = await db.get(Hospital, data.hospital_id)
    if hospital is None:
        raise HTTPException(status_code=404, detail="Hospital not found")
    trip.hospital_id = hospital.id
    await db.commit()
    return {"id": trip.id, "hospital_id": hospital.id, "hospital": hospital.name}


@router.patch("/trips/{trip_id}/patient-note")
async def set_patient_note(trip_id: int, data: PatientNote, db: AsyncSession = Depends(get_db),
                           user: User = Depends(require_role("driver", "admin"))):
    """Triage result / AVPU note from screen D-04."""
    trip = await _load_own_trip(db, user, trip_id)
    if data.patient_note is not None:
        trip.patient_note = data.patient_note
    if data.triage_level is not None:
        trip.triage_level = data.triage_level
    await db.commit()
    return {"id": trip.id, "patient_note": trip.patient_note, "triage_level": trip.triage_level}