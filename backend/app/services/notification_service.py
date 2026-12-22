"""The single place that decides WHO gets told WHAT over WebSocket.

Channels (see api/websocket.py):
  dispatchers      - every dispatcher / admin
  user:{caller_id} - the caller who owns the emergency
  user:{driver_id} - the driver assigned to the ambulance

Message shapes are frozen in tong_hop.md 3.2: fields may be ADDED, never renamed or
removed, because the mobile app and the dispatcher web both parse them.
Every trip_status message carries BOTH:
  status - AmbulanceStatus value, the source of truth for the FSM
  event  - EventType name, what the mobile UI labels (DRIVER_EN_ROUTE, ARRIVED_ON_SCENE, ...)
"""
from datetime import datetime, timezone

from geoalchemy2 import Geometry
from sqlalchemy import cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ws_manager import manager
from app.domain.enums import AmbulanceStatus as S
from app.events.event_bus import event_bus
from app.events.event_types import EventType
from app.models.ambulance import Ambulance
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.hospital import Hospital
from app.models.trip import Trip
from app.models.user import DriverProfile, User


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


async def _ambulance_coords(db: AsyncSession, ambulance_id: int) -> tuple[float, float] | None:
    """(lat, lng) of an ambulance, or None when it has never reported a position."""
    geom = cast(Ambulance.current_location, Geometry)
    row = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(Ambulance.id == ambulance_id)
    )).first()
    if row is None or row[0] is None:
        return None
    return row[0], row[1]


async def driver_ids_for_ambulance(db: AsyncSession, ambulance_id: int) -> list[int]:
    """Drivers currently assigned to this ambulance (usually exactly one)."""
    rows = await db.execute(
        select(DriverProfile.user_id).where(DriverProfile.ambulance_id == ambulance_id)
    )
    return list(rows.scalars().all())


async def _ambulance_info(db: AsyncSession, ambulance_id: int) -> dict:
    ambulance = await db.get(Ambulance, ambulance_id)
    if ambulance is None:
        return {}
    info = {"ambulance_id": ambulance.id, "plate_number": ambulance.plate_number}
    driver_ids = await driver_ids_for_ambulance(db, ambulance_id)
    if driver_ids:
        driver = await db.get(User, driver_ids[0])
        if driver is not None:
            info["driver_name"] = driver.full_name
            info["driver_phone"] = driver.phone
    return info


async def fan_out(channels: list[str], message: dict) -> None:
    """Send one message to several channels, skipping duplicates."""
    for channel in dict.fromkeys(channels):
        await manager.broadcast(channel, message)


async def publish_new_emergency(db: AsyncSession, emergency: Emergency,
                                latitude: float, longitude: float) -> None:
    """A caller just pressed SOS -> every dispatcher must see it immediately."""
    await manager.broadcast("dispatchers", {
        "type": "new_emergency",
        "emergency_id": emergency.id,
        "latitude": latitude,
        "longitude": longitude,
        "priority": emergency.priority,
        "status": emergency.status,
        "description": emergency.description,
        "address": emergency.address,
        "created_at": emergency.created_at.isoformat() if emergency.created_at else _now_iso(),
    })
    # Drives handlers.on_sos_created, which kicks off matching in the background.
    await event_bus.publish(EventType.SOS_CREATED, {
        "emergency_id": emergency.id, "latitude": latitude, "longitude": longitude,
        "priority": emergency.priority,
    })


async def publish_recommendations(emergency_id: int, candidates: list[dict]) -> None:
    await manager.broadcast("dispatchers", {
        "type": "dispatch_recommendation",
        "emergency_id": emergency_id,
        "candidates": candidates,
        "timestamp": _now_iso(),
    })


async def publish_dispatch_assigned(db: AsyncSession, dispatch: Dispatch, emergency: Emergency,
                                    latitude: float | None, longitude: float | None,
                                    eta_s: float | None = None, distance_m: float | None = None,
                                    route: list | None = None) -> None:
    """The dispatcher confirmed an ambulance -> ring the driver's phone, update dispatchers."""
    info = await _ambulance_info(db, dispatch.ambulance_id)
    message = {
        "type": "dispatch_assigned",
        "dispatch_id": dispatch.id,
        "emergency_id": emergency.id,
        "latitude": latitude,
        "longitude": longitude,
        "priority": emergency.priority,
        "description": emergency.description,
        "address": emergency.address,
        "eta_s": eta_s,
        "distance_m": distance_m,
        "eta_minutes": round(eta_s / 60) if eta_s else None,
        "distance_km": round(distance_m / 1000, 1) if distance_m else None,
        "route": route,
        "score": dispatch.score,
        "timestamp": _now_iso(),
        **info,
    }
    driver_ids = await driver_ids_for_ambulance(db, dispatch.ambulance_id)
    await fan_out(["dispatchers"] + [f"user:{d}" for d in driver_ids], message)

    # The caller sees "an ambulance has been assigned" as a trip_status-shaped message so the
    # mobile timeline can append it without a special case.
    await fan_out([f"user:{emergency.caller_id}", "dispatchers"], {
        "type": "trip_status",
        "event": EventType.AMBULANCE_ASSIGNED.value,
        "status": "ASSIGNED",
        "trip_id": None,
        "dispatch_id": dispatch.id,
        "emergency_id": emergency.id,
        "eta_minutes": round(eta_s / 60) if eta_s else None,
        "distance_km": round(distance_m / 1000, 1) if distance_m else None,
        "route": route,
        "timestamp": _now_iso(),
        **info,
    })
    await event_bus.publish(EventType.AMBULANCE_ASSIGNED, {
        "dispatch_id": dispatch.id, "emergency_id": emergency.id,
        "ambulance_id": dispatch.ambulance_id,
    })


async def publish_trip_status(db: AsyncSession, trip: Trip, new_status: S, event: EventType,
                              dispatch: Dispatch | None = None,
                              emergency: Emergency | None = None) -> None:
    """One trip advanced in the FSM -> dispatchers + its caller + its driver."""
    if dispatch is None:
        dispatch = await db.get(Dispatch, trip.dispatch_id)
    if dispatch is None:
        return
    if emergency is None:
        emergency = await db.get(Emergency, dispatch.emergency_id)

    info = await _ambulance_info(db, dispatch.ambulance_id)
    hospital_name = None
    if trip.hospital_id:
        hospital = await db.get(Hospital, trip.hospital_id)
        hospital_name = hospital.name if hospital else None

    message = {
        "type": "trip_status",
        "event": event.value,
        "status": new_status.value,
        "trip_id": trip.id,
        "dispatch_id": dispatch.id,
        "emergency_id": dispatch.emergency_id,
        "hospital": hospital_name,
        "timestamp": _now_iso(),
        **info,
    }

    channels = ["dispatchers"]
    if emergency is not None:
        channels.append(f"user:{emergency.caller_id}")
    channels += [f"user:{d}" for d in await driver_ids_for_ambulance(db, dispatch.ambulance_id)]
    await fan_out(channels, message)
    await event_bus.publish(event, {
        "trip_id": trip.id, "status": new_status.value,
        "emergency_id": dispatch.emergency_id, "ambulance_id": dispatch.ambulance_id,
    })


async def publish_ambulance_position(db: AsyncSession, ambulance_id: int, lat: float, lng: float,
                                     speed: float | None, heading: float | None,
                                     client_sent_at: str | None = None) -> None:
    """GPS ping -> dispatchers always; the caller only while their own trip is running.

    `client_sent_at` is echoed back untouched so the dispatcher web can compute the
    end-to-end latency and prove the < 1.5 s target (PMP 1.2 / 7.1).
    """
    message = {
        "type": "ambulance_position",
        "ambulance_id": ambulance_id,
        "latitude": lat,
        "longitude": lng,
        "speed": speed,
        "heading": heading,
        "client_sent_at": client_sent_at,
        "sent_at": _now_iso(),
    }

    # Is this ambulance on an active trip? If so the caller of that emergency follows it.
    row = (await db.execute(
        select(Trip.id, Dispatch.emergency_id, Emergency.caller_id)
        .join(Dispatch, Trip.dispatch_id == Dispatch.id)
        .join(Emergency, Dispatch.emergency_id == Emergency.id)
        .where(Dispatch.ambulance_id == ambulance_id,
               Trip.status.not_in([S.AVAILABLE.value]))
        .order_by(Trip.id.desc()).limit(1)
    )).first()

    channels = ["dispatchers"]
    if row is not None:
        trip_id, emergency_id, caller_id = row
        message["trip_id"] = trip_id
        message["emergency_id"] = emergency_id
        eta = await _eta_to_target(db, emergency_id, lat, lng)
        message.update(eta)
        channels.append(f"user:{caller_id}")
    await fan_out(channels, message)


async def _eta_to_target(db: AsyncSession, emergency_id: int, lat: float, lng: float) -> dict:
    """Straight-line distance/ETA to the emergency - cheap enough for every GPS ping.

    Deliberately NOT an OSRM call: this runs once per second per ambulance and the
    < 1.5 s latency budget does not allow a network round trip here.
    """
    from app.services.routing_service import haversine_m  # local import avoids a cycle

    geom = cast(Emergency.location, Geometry)
    row = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(Emergency.id == emergency_id)
    )).first()
    if row is None or row[0] is None:
        return {}
    distance_m = haversine_m(lat, lng, row[0], row[1])
    from app.core.config import settings
    speed_ms = settings.fallback_speed_kmh * 1000 / 3600
    return {
        "distance_km": round(distance_m / 1000, 2),
        "eta_minutes": max(1, round(distance_m / speed_ms / 60)),
    }


async def publish_reassign_offer(db: AsyncSession, dispatch: Dispatch, emergency: Emergency,
                                 eta_s: float | None, gain_s: float | None) -> None:
    """Returning-trip optimisation picked an ambulance that is still on its way back.

    The payload mirrors `dispatch_assigned` on purpose: the driver app builds the same
    case object from both, so a field missing here shows up as an empty (or crashing)
    re-dispatch popup. It used to omit the coordinates, the description and the distance.
    """
    geom = cast(Emergency.location, Geometry)
    row = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(Emergency.id == emergency.id)
    )).first()
    lat, lng = (row[0], row[1]) if row else (None, None)

    distance_km = None
    coords = await _ambulance_coords(db, dispatch.ambulance_id)
    if coords is not None and lat is not None:
        from app.services.routing_service import haversine_m
        distance_km = round(haversine_m(coords[0], coords[1], lat, lng) / 1000, 1)

    driver_ids = await driver_ids_for_ambulance(db, dispatch.ambulance_id)
    await fan_out([f"user:{d}" for d in driver_ids] + ["dispatchers"], {
        "type": "reassign_offer",
        "dispatch_id": dispatch.id,
        "emergency_id": emergency.id,
        "ambulance_id": dispatch.ambulance_id,
        "latitude": lat,
        "longitude": lng,
        "description": emergency.description,
        "eta_s": eta_s,
        "eta_minutes": round(eta_s / 60) if eta_s else None,
        "distance_km": distance_km,
        "gain_s": gain_s,
        "priority": emergency.priority,
        "address": emergency.address,
        "timestamp": _now_iso(),
    })
    await event_bus.publish(EventType.RETURNING_TRIP_REASSIGNED, {
        "dispatch_id": dispatch.id, "emergency_id": emergency.id,
        "ambulance_id": dispatch.ambulance_id, "gain_s": gain_s,
    })
