from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db, require_role
from app.models.user import User
from app.schemas.dispatch import RecommendationOut
from app.schemas.emergency import (CancelRequestIn, CancelResolveIn, EmergencyCreate,
                                   EmergencyOut, RatingIn)
from app.services import emergency_service, matching_service

router = APIRouter()


@router.post("", response_model=EmergencyOut, status_code=201)
async def create_sos(data: EmergencyCreate, db: AsyncSession = Depends(get_db),
                     user: User = Depends(require_role("caller", "admin"))):
    em = await emergency_service.create_emergency(db, user.id, data)
    return EmergencyOut(id=em.id, status=em.status, priority=em.priority,
                        description=em.description, address=em.address,
                        latitude=data.latitude, longitude=data.longitude,
                        created_at=em.created_at)


@router.get("", response_model=list[EmergencyOut])
async def list_emergencies(status: str | None = Query(default=None),
                           limit: int = Query(default=100, ge=1, le=500),
                           db: AsyncSession = Depends(get_db),
                           _: User = Depends(require_role("dispatcher", "admin"))):
    return await emergency_service.list_emergencies(db, status=status, limit=limit)


@router.get("/mine")
async def my_active_emergency(db: AsyncSession = Depends(get_db),
                              user: User = Depends(require_role("caller", "admin"))):
    """The caller's running emergency (null when there is none) - used to resume the app."""
    return await emergency_service.my_active(db, user.id)


@router.get("/mine/history")
async def my_history(limit: int = Query(default=50, ge=1, le=200),
                     db: AsyncSession = Depends(get_db),
                     user: User = Depends(require_role("caller", "admin"))):
    return await emergency_service.my_history(db, user.id, limit=limit)


@router.get("/{emergency_id}")
async def get_emergency(emergency_id: int, db: AsyncSession = Depends(get_db),
                        user: User = Depends(get_current_user)):
    """Full detail: emergency + assigned ambulance + trip timeline.

    A caller may only read their own emergency; dispatchers and admins read any.
    """
    return await emergency_service.get_detail(db, emergency_id, user)


@router.get("/{emergency_id}/recommendations", response_model=RecommendationOut)
async def recommendations(emergency_id: int, db: AsyncSession = Depends(get_db),
                          _: User = Depends(require_role("dispatcher", "admin"))):
    """Rank the ambulances that could take this emergency (PostGIS + OSRM + scoring)."""
    return await matching_service.recommend(db, emergency_id)


@router.delete("/{emergency_id}")
async def cancel_emergency(emergency_id: int, db: AsyncSession = Depends(get_db),
                           user: User = Depends(get_current_user)):
    return await emergency_service.cancel_emergency(db, emergency_id, user)


@router.post("/{emergency_id}/cancel-request")
async def request_cancel(emergency_id: int, data: CancelRequestIn,
                         db: AsyncSession = Depends(get_db),
                         user: User = Depends(require_role("caller", "admin"))):
    """Caller: "I no longer need the ambulance". Cancels at once if nobody accepted yet,
    otherwise files a request the dispatcher has to confirm."""
    return await emergency_service.request_cancel(db, emergency_id, user, data.reason)


@router.post("/{emergency_id}/cancel-request/resolve")
async def resolve_cancel_request(emergency_id: int, data: CancelResolveIn,
                                 db: AsyncSession = Depends(get_db),
                                 user: User = Depends(require_role("dispatcher", "admin"))):
    """Dispatcher: approve (stands the ambulance down) or reject (it keeps going)."""
    return await emergency_service.resolve_cancel_request(
        db, emergency_id, user, data.approve, data.note)


@router.post("/{emergency_id}/rating")
async def rate_emergency(emergency_id: int, data: RatingIn,
                         db: AsyncSession = Depends(get_db),
                         user: User = Depends(require_role("caller", "admin"))):
    return await emergency_service.rate_emergency(db, emergency_id, user, data.stars, data.note)
