from fastapi import APIRouter, Depends, HTTPException, Query
from geoalchemy2 import Geometry
from sqlalchemy import cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_db, require_role
from app.core.security import hash_password
from app.core.ws_manager import manager
from app.models.ambulance import Ambulance
from app.models.station import Station
from app.models.user import DriverProfile, User
from app.schemas.user import (AmbulanceAssign, MyAmbulanceOut, UserAdminCreate, UserAdminOut,
                              UserUpdate)

router = APIRouter()


@router.get("/me/ambulance", response_model=MyAmbulanceOut)
async def my_ambulance(db: AsyncSession = Depends(get_db),
                       user: User = Depends(require_role("driver", "admin"))):
    """The ambulance this driver is assigned to.

    The driver app calls this on start-up: without it the app has no `ambulance_id` and
    cannot stream GPS or report status. 409 (not 404) when nobody assigned a vehicle,
    because that is an operational setup problem an admin has to fix.
    """
    profile = (await db.execute(
        select(DriverProfile).where(DriverProfile.user_id == user.id)
    )).scalar_one_or_none()
    if profile is None or profile.ambulance_id is None:
        raise HTTPException(409, "No ambulance assigned to this driver yet")

    geom = cast(Ambulance.current_location, Geometry)
    row = (await db.execute(
        select(Ambulance, func.ST_Y(geom), func.ST_X(geom), Station.name)
        .outerjoin(Station, Ambulance.station_id == Station.id)
        .where(Ambulance.id == profile.ambulance_id)
    )).first()
    if row is None:
        raise HTTPException(404, "Assigned ambulance no longer exists")
    ambulance, lat, lng, station_name = row
    return MyAmbulanceOut(
        ambulance_id=ambulance.id, plate_number=ambulance.plate_number,
        status=ambulance.status, station_id=ambulance.station_id,
        station_name=station_name, latitude=lat, longitude=lng,
        license_no=profile.license_no,
    )


@router.get("", response_model=list[UserAdminOut])
async def list_users(role: str | None = Query(default=None),
                     limit: int = Query(default=200, ge=1, le=500),
                     db: AsyncSession = Depends(get_db),
                     _: User = Depends(require_role("admin", "dispatcher"))):
    stmt = (select(User, DriverProfile.ambulance_id, Ambulance.plate_number)
            .outerjoin(DriverProfile, DriverProfile.user_id == User.id)
            .outerjoin(Ambulance, DriverProfile.ambulance_id == Ambulance.id)
            .order_by(User.id).limit(limit))
    if role:
        stmt = stmt.where(User.role == role)
    rows = await db.execute(stmt)
    out = []
    online = manager.online_user_ids()
    for u, ambulance_id, plate in rows.all():
        item = UserAdminOut.model_validate(u)
        item.ambulance_id = ambulance_id
        item.plate_number = plate
        item.online = u.id in online
        out.append(item)
    return out


@router.post("", response_model=UserAdminOut, status_code=201)
async def create_user(data: UserAdminCreate, db: AsyncSession = Depends(get_db),
                      _: User = Depends(require_role("admin"))):
    exists = (await db.execute(select(User).where(User.email == data.email))).scalar_one_or_none()
    if exists:
        raise HTTPException(409, "Email already registered")
    user = User(email=data.email, hashed_password=hash_password(data.password),
                full_name=data.full_name, phone=data.phone, role=data.role)
    db.add(user)
    await db.flush()
    if data.role == "driver":
        db.add(DriverProfile(user_id=user.id, license_no=data.license_no,
                             ambulance_id=data.ambulance_id))
    await db.commit()
    await db.refresh(user)
    out = UserAdminOut.model_validate(user)
    out.ambulance_id = data.ambulance_id if data.role == "driver" else None
    return out


@router.patch("/{user_id}", response_model=UserAdminOut)
async def update_user(user_id: int, data: UserUpdate, db: AsyncSession = Depends(get_db),
                      actor: User = Depends(require_role("admin"))):
    # Same rule as DELETE: an admin must not lock themselves out or drop their own admin role
    # (the last admin could do this and nobody would be left to undo it).
    if user_id == actor.id and (data.is_active is False
                                or (data.role is not None and data.role != actor.role)):
        raise HTTPException(409, "You cannot deactivate your own account or change your own role")
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found")
    if data.full_name is not None:
        user.full_name = data.full_name
    if data.phone is not None:
        user.phone = data.phone
    if data.is_active is not None:
        user.is_active = data.is_active
    if data.password:
        user.hashed_password = hash_password(data.password)
    if data.role is not None and data.role != user.role:
        user.role = data.role
        if data.role == "driver":
            profile = (await db.execute(
                select(DriverProfile).where(DriverProfile.user_id == user_id)
            )).scalar_one_or_none()
            if profile is None:
                db.add(DriverProfile(user_id=user_id))
    await db.commit()
    await db.refresh(user)
    return UserAdminOut.model_validate(user)


@router.put("/{user_id}/ambulance", response_model=UserAdminOut)
async def assign_ambulance(user_id: int, data: AmbulanceAssign,
                           db: AsyncSession = Depends(get_db),
                           _: User = Depends(require_role("admin"))):
    """Bind a driver to an ambulance. This is what makes `ensure_driver_assigned` pass."""
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found")
    if user.role != "driver":
        raise HTTPException(409, f"User is {user.role}, only drivers get an ambulance")
    if data.ambulance_id is not None:
        ambulance = await db.get(Ambulance, data.ambulance_id)
        if ambulance is None:
            raise HTTPException(404, "Ambulance not found")
        taken = (await db.execute(
            select(DriverProfile).where(DriverProfile.ambulance_id == data.ambulance_id,
                                        DriverProfile.user_id != user_id)
        )).scalars().first()
        if taken is not None:
            raise HTTPException(409, f"Ambulance already assigned to user {taken.user_id}")

    profile = (await db.execute(
        select(DriverProfile).where(DriverProfile.user_id == user_id)
    )).scalar_one_or_none()
    if profile is None:
        profile = DriverProfile(user_id=user_id)
        db.add(profile)
    profile.ambulance_id = data.ambulance_id
    if data.license_no is not None:
        profile.license_no = data.license_no
    await db.commit()
    await db.refresh(user)
    out = UserAdminOut.model_validate(user)
    out.ambulance_id = data.ambulance_id
    return out


@router.delete("/{user_id}")
async def deactivate_user(user_id: int, db: AsyncSession = Depends(get_db),
                          actor: User = Depends(require_role("admin"))):
    """Soft delete: keeps the audit trail intact and avoids orphaned foreign keys."""
    if user_id == actor.id:
        raise HTTPException(409, "You cannot deactivate your own account")
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found")
    user.is_active = False
    await db.commit()
    return {"id": user.id, "is_active": user.is_active}
