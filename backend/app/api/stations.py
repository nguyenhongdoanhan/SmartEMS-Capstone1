from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db, require_role
from app.models.station import Station
from app.models.user import User
from app.schemas.place import PlaceCreate, PlaceOut, PlaceUpdate
from app.services import place_service

router = APIRouter()


@router.get("", response_model=list[PlaceOut])
async def list_stations(near: str | None = Query(default=None,
                                                description="latitude,longitude - nearest first"),
                        limit: int = Query(default=100, ge=1, le=200),
                        db: AsyncSession = Depends(get_db),
                        _: User = Depends(get_current_user)):
    return await place_service.list_places(db, Station, near=near, limit=limit)


@router.post("", response_model=PlaceOut, status_code=201)
async def create_station(data: PlaceCreate, db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_role("admin"))):
    return await place_service.create_place(db, Station, data)


@router.patch("/{station_id}", response_model=PlaceOut)
async def update_station(station_id: int, data: PlaceUpdate,
                         db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_role("admin"))):
    return await place_service.update_place(db, Station, station_id, data)


@router.delete("/{station_id}")
async def delete_station(station_id: int, db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_role("admin"))):
    return await place_service.delete_place(db, Station, station_id)
