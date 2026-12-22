from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db, require_role
from app.models.hospital import Hospital
from app.models.user import User
from app.schemas.place import PlaceCreate, PlaceOut, PlaceUpdate
from app.services import place_service

router = APIRouter()


@router.get("", response_model=list[PlaceOut])
async def list_hospitals(near: str | None = Query(default=None,
                                                 description="latitude,longitude - nearest first"),
                         rank: Literal["distance", "eta"] = Query(
                             default="distance",
                             description="`eta` (needs `near`): re-rank by real driving time"),
                         limit: int = Query(default=100, ge=1, le=200),
                         db: AsyncSession = Depends(get_db),
                         _: User = Depends(get_current_user)):
    """Any signed-in role may read hospitals: the driver app needs them to pick a destination.

    `rank=eta` answers "where can I get this patient the FASTEST": the few hospitals closest
    in a straight line are routed with OSRM and sorted by driving time (a hospital across a
    river can be near on the map and far by road).
    """
    if rank == "eta" and near:
        return await place_service.list_places_by_eta(db, Hospital, near=near, limit=limit)
    return await place_service.list_places(db, Hospital, near=near, limit=limit)


@router.post("", response_model=PlaceOut, status_code=201)
async def create_hospital(data: PlaceCreate, db: AsyncSession = Depends(get_db),
                          _: User = Depends(require_role("admin"))):
    return await place_service.create_place(db, Hospital, data)


@router.patch("/{hospital_id}", response_model=PlaceOut)
async def update_hospital(hospital_id: int, data: PlaceUpdate,
                          db: AsyncSession = Depends(get_db),
                          _: User = Depends(require_role("admin"))):
    return await place_service.update_place(db, Hospital, hospital_id, data)


@router.delete("/{hospital_id}")
async def delete_hospital(hospital_id: int, db: AsyncSession = Depends(get_db),
                          _: User = Depends(require_role("admin"))):
    return await place_service.delete_place(db, Hospital, hospital_id)
