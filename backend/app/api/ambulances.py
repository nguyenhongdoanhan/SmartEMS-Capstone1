from fastapi import APIRouter, Depends, HTTPException, Query
from geoalchemy2 import Geometry, WKTElement
from sqlalchemy import cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_db, require_role
from app.domain.enums import AmbulanceStatus as S
from app.models.ambulance import Ambulance
from app.models.dispatch import Dispatch
from app.models.gps_location import GPSLocation
from app.models.station import Station
from app.models.trip import Trip
from app.models.user import DriverProfile, User
from app.schemas.ambulance import AmbulanceOut, LocationUpdate, StatusUpdate, TrackPoint
from app.schemas.place import AmbulanceCreate, AmbulanceUpdate
from app.services import tracking_service

router = APIRouter()

# Statuses that mean "this vehicle is in the middle of a job"
IN_TRIP = (S.DISPATCHED.value, S.EN_ROUTE.value, S.ON_SCENE.value,
           S.TRANSPORTING.value, S.AT_HOSPITAL.value, S.RETURNING.value)


async def ensure_driver_assigned(db: AsyncSession, user: User, ambulance_id: int) -> None:
    """Admin được phép mọi xe; driver chỉ được thao tác với xe mình được giao."""
    if user.role == "admin":
        return
    result = await db.execute(
        select(DriverProfile).where(DriverProfile.user_id == user.id)
    )
    profile = result.scalar_one_or_none()
    if profile is None or profile.ambulance_id != ambulance_id:
        raise HTTPException(status_code=403, detail="Driver is not assigned to this ambulance")


@router.get("", response_model=list[AmbulanceOut])
async def list_ambulances(status: str | None = Query(default=None),
                          db: AsyncSession = Depends(get_db),
                          _: User = Depends(require_role("dispatcher", "admin"))):
    geom = cast(Ambulance.current_location, Geometry)
    stmt = (select(Ambulance, func.ST_Y(geom), func.ST_X(geom), Station.name, User.full_name)
            .outerjoin(Station, Ambulance.station_id == Station.id)
            .outerjoin(DriverProfile, DriverProfile.ambulance_id == Ambulance.id)
            .outerjoin(User, DriverProfile.user_id == User.id)
            .order_by(Ambulance.id))
    if status:
        stmt = stmt.where(Ambulance.status == status)
    rows = await db.execute(stmt)
    return [AmbulanceOut(id=a.id, plate_number=a.plate_number, status=a.status,
                         station_id=a.station_id, station_name=station,
                         driver_name=driver, latitude=lat, longitude=lng,
                         last_seen_at=a.last_seen_at)
            for a, lat, lng, station, driver in rows.all()]


@router.post("/{ambulance_id}/location", status_code=204)
async def post_location(ambulance_id: int, data: LocationUpdate, db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_role("driver", "admin"))):
    await ensure_driver_assigned(db, user, ambulance_id)
    await tracking_service.update_location(db, ambulance_id, data.latitude, data.longitude,
                                           data.speed, data.heading,
                                           client_sent_at=data.client_sent_at)


@router.patch("/{ambulance_id}/status", response_model=AmbulanceOut)
async def update_status(ambulance_id: int, data: StatusUpdate,
                        db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_role("driver", "admin"))):
    """Go on duty (AVAILABLE) or off duty (OFFLINE).

    Refuses while a trip is running: a driver cannot abandon a patient by flipping a
    switch - the trip has to be finished or the dispatch cancelled first.
    """
    await ensure_driver_assigned(db, user, ambulance_id)
    ambulance = await db.get(Ambulance, ambulance_id)
    if ambulance is None:
        raise HTTPException(status_code=404, detail="Ambulance not found")
    if ambulance.status in IN_TRIP:
        raise HTTPException(status_code=409,
                            detail=f"Ambulance is {ambulance.status}, finish the trip first")
    ambulance.status = data.status
    await db.commit()
    geom = cast(Ambulance.current_location, Geometry)
    row = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(Ambulance.id == ambulance_id)
    )).one()
    return AmbulanceOut(id=ambulance.id, plate_number=ambulance.plate_number,
                        status=ambulance.status, station_id=ambulance.station_id,
                        latitude=row[0], longitude=row[1],
                        last_seen_at=ambulance.last_seen_at)


@router.get("/{ambulance_id}/track", response_model=list[TrackPoint])
async def ambulance_track(ambulance_id: int, limit: int = Query(default=200, ge=1, le=2000),
                          db: AsyncSession = Depends(get_db),
                          _: User = Depends(require_role("dispatcher", "admin"))):
    """GPS history, newest first - replays the route an ambulance actually drove."""
    geom = cast(GPSLocation.location, Geometry)
    rows = await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom), GPSLocation.speed,
               GPSLocation.heading, GPSLocation.recorded_at)
        .where(GPSLocation.ambulance_id == ambulance_id)
        .order_by(GPSLocation.recorded_at.desc()).limit(limit)
    )
    return [TrackPoint(latitude=lat, longitude=lng, speed=speed,
                       heading=heading, recorded_at=at)
            for lat, lng, speed, heading, at in rows.all()]


@router.post("", response_model=AmbulanceOut, status_code=201)
async def create_ambulance(data: AmbulanceCreate, db: AsyncSession = Depends(get_db),
                           _: User = Depends(require_role("admin"))):
    exists = (await db.execute(
        select(Ambulance).where(Ambulance.plate_number == data.plate_number)
    )).scalar_one_or_none()
    if exists:
        raise HTTPException(409, "Plate number already registered")
    location = None
    if data.latitude is not None and data.longitude is not None:
        location = WKTElement(f"POINT({data.longitude} {data.latitude})", srid=4326)
    ambulance = Ambulance(plate_number=data.plate_number, station_id=data.station_id,
                          status=S.AVAILABLE.value, current_location=location)
    db.add(ambulance)
    await db.commit()
    await db.refresh(ambulance)
    return AmbulanceOut(id=ambulance.id, plate_number=ambulance.plate_number,
                        status=ambulance.status, station_id=ambulance.station_id,
                        latitude=data.latitude, longitude=data.longitude)


@router.patch("/{ambulance_id}", response_model=AmbulanceOut)
async def update_ambulance(ambulance_id: int, data: AmbulanceUpdate,
                           db: AsyncSession = Depends(get_db),
                           _: User = Depends(require_role("admin"))):
    ambulance = await db.get(Ambulance, ambulance_id)
    if ambulance is None:
        raise HTTPException(404, "Ambulance not found")
    if data.plate_number is not None:
        ambulance.plate_number = data.plate_number
    if data.station_id is not None:
        ambulance.station_id = data.station_id
    if data.status is not None:
        try:
            ambulance.status = S(data.status).value
        except ValueError:
            raise HTTPException(422, f"Unknown status {data.status}")
    await db.commit()
    geom = cast(Ambulance.current_location, Geometry)
    row = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(Ambulance.id == ambulance_id)
    )).first()
    return AmbulanceOut(id=ambulance.id, plate_number=ambulance.plate_number,
                        status=ambulance.status, station_id=ambulance.station_id,
                        latitude=row[0] if row else None,
                        longitude=row[1] if row else None,
                        last_seen_at=ambulance.last_seen_at)


@router.delete("/{ambulance_id}")
async def delete_ambulance(ambulance_id: int, db: AsyncSession = Depends(get_db),
                           _: User = Depends(require_role("admin"))):
    ambulance = await db.get(Ambulance, ambulance_id)
    if ambulance is None:
        raise HTTPException(404, "Ambulance not found")
    active = (await db.execute(
        select(Trip).join(Dispatch, Trip.dispatch_id == Dispatch.id)
        .where(Dispatch.ambulance_id == ambulance_id,
               Trip.status.not_in([S.AVAILABLE.value]))
    )).scalars().first()
    if active is not None:
        raise HTTPException(409, f"Ambulance is on trip {active.id}")
    await db.execute(
        GPSLocation.__table__.delete().where(GPSLocation.ambulance_id == ambulance_id)
    )
    await db.delete(ambulance)
    await db.commit()
    return {"id": ambulance_id, "deleted": True}
