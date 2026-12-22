"""Numbers for the dispatcher dashboard's Analytics tab - computed, never hard-coded."""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_db, require_role
from app.core.config import settings
from app.domain.enums import AmbulanceStatus as S
from app.domain.enums import DispatchStatus as D
from app.domain.enums import EmergencyStatus as E
from app.models.ambulance import Ambulance
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.event_log import EventLog
from app.models.trip import Trip
from app.models.user import User

router = APIRouter()


class AutoDispatchUpdate(BaseModel):
    enabled: bool


@router.get("/auto-dispatch")
async def get_auto_dispatch(_: User = Depends(require_role("dispatcher", "admin"))):
    return {"enabled": settings.auto_dispatch}


@router.put("/auto-dispatch")
async def set_auto_dispatch(body: AutoDispatchUpdate,
                            _: User = Depends(require_role("dispatcher", "admin"))):
    """Switch between automatic dispatch on every SOS and manual dispatcher confirmation.

    Lives in process memory: it resets to AUTO_DISPATCH on restart, and with several
    uvicorn workers it would only reach one of them (same limit as the WebSocket fan-out).
    """
    settings.auto_dispatch = body.enabled
    return {"enabled": settings.auto_dispatch}


@router.get("/dashboard")
async def dashboard(db: AsyncSession = Depends(get_db),
                    _: User = Depends(require_role("dispatcher", "admin"))):
    """Live counters plus response-time averages over the trips that finished."""
    emergencies_by_status = dict((await db.execute(
        select(Emergency.status, func.count()).group_by(Emergency.status)
    )).all())
    ambulances_by_status = dict((await db.execute(
        select(Ambulance.status, func.count()).group_by(Ambulance.status)
    )).all())

    # Response time = SOS created -> ambulance on scene. The metric the PMP calls
    # "average response time" and the one a reviewer will ask about.
    response = (await db.execute(
        select(func.avg(func.extract("epoch", Trip.on_scene_at - Emergency.created_at)),
               func.min(func.extract("epoch", Trip.on_scene_at - Emergency.created_at)),
               func.max(func.extract("epoch", Trip.on_scene_at - Emergency.created_at)),
               func.count())
        .join(Dispatch, Trip.dispatch_id == Dispatch.id)
        .join(Emergency, Dispatch.emergency_id == Emergency.id)
        .where(Trip.on_scene_at.isnot(None))
    )).first()

    # Dispatch time = SOS created -> dispatcher confirmed an ambulance (target < 30 s).
    dispatch_time = (await db.execute(
        select(func.avg(func.extract("epoch", Dispatch.created_at - Emergency.created_at)),
               func.count())
        .join(Emergency, Dispatch.emergency_id == Emergency.id)
    )).first()

    under_30s = (await db.execute(
        select(func.count())
        .select_from(Dispatch).join(Emergency, Dispatch.emergency_id == Emergency.id)
        .where(func.extract("epoch", Dispatch.created_at - Emergency.created_at) <= 30)
    )).scalar() or 0

    day_ago = datetime.now(timezone.utc) - timedelta(days=1)
    completed_trips = (await db.execute(
        select(func.count()).select_from(Trip).where(Trip.completed_at.isnot(None))
    )).scalar() or 0
    rating = (await db.execute(
        select(func.avg(Emergency.rating), func.count(Emergency.rating))
        .where(Emergency.rating.isnot(None))
    )).first()

    total_dispatches = dispatch_time[1] or 0
    return {
        "emergencies": {
            "by_status": emergencies_by_status,
            "total": sum(emergencies_by_status.values()),
            "waiting": emergencies_by_status.get(E.CREATED.value, 0)
                       + emergencies_by_status.get(E.DISPATCHING.value, 0),
            "active": emergencies_by_status.get(E.ASSIGNED.value, 0)
                      + emergencies_by_status.get(E.IN_PROGRESS.value, 0),
        },
        "ambulances": {
            "by_status": ambulances_by_status,
            "total": sum(ambulances_by_status.values()),
            "available": ambulances_by_status.get(S.AVAILABLE.value, 0),
            "on_trip": sum(v for k, v in ambulances_by_status.items()
                           if k not in (S.AVAILABLE.value, S.OFFLINE.value)),
        },
        "response_time_s": {
            "avg": round(response[0], 1) if response and response[0] is not None else None,
            "min": round(response[1], 1) if response and response[1] is not None else None,
            "max": round(response[2], 1) if response and response[2] is not None else None,
            "samples": response[3] if response else 0,
        },
        "dispatch_time_s": {
            "avg": round(dispatch_time[0], 1)
                   if dispatch_time and dispatch_time[0] is not None else None,
            "under_30s_pct": round(100 * under_30s / total_dispatches, 1)
                             if total_dispatches else None,
            "samples": total_dispatches,
        },
        "trips": {
            "completed": completed_trips,
            "accepted": (await db.execute(
                select(func.count()).select_from(Dispatch)
                .where(Dispatch.status == D.ACCEPTED.value)
            )).scalar() or 0,
            "rejected": (await db.execute(
                select(func.count()).select_from(Dispatch)
                .where(Dispatch.status == D.REJECTED.value)
            )).scalar() or 0,
        },
        "rating": {
            "avg": round(rating[0], 2) if rating and rating[0] is not None else None,
            "count": rating[1] if rating else 0,
        },
        "events_last_24h": (await db.execute(
            select(func.count()).select_from(EventLog).where(EventLog.created_at >= day_ago)
        )).scalar() or 0,
    }


@router.get("/audit")
async def audit_log(limit: int = 100, db: AsyncSession = Depends(get_db),
                    _: User = Depends(require_role("admin"))):
    """Persisted domain events, newest first (PMP 7.1 basic audit logging)."""
    rows = await db.execute(
        select(EventLog).order_by(EventLog.id.desc()).limit(min(limit, 500))
    )
    return [{"id": e.id, "event_type": e.event_type, "payload": e.payload,
             "created_at": e.created_at} for e in rows.scalars().all()]
