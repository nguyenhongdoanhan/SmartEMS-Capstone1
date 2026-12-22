"""Shared CRUD + nearest-first search for the two point-of-interest tables.

Hospital and Station are structurally identical (name/address/location), so one set of
functions serves both instead of two near-copies. `near` ordering uses PostGIS
ST_Distance on a geography column, which returns metres - no projection needed.
"""
from fastapi import HTTPException
from geoalchemy2 import Geometry, WKTElement
from sqlalchemy import cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.place import PlaceCreate, PlaceOut, PlaceUpdate


def parse_near(near: str | None) -> tuple[float, float] | None:
    """`?near=16.047,108.220` -> (lat, lng). Bad input is a client error, not a 500."""
    if not near:
        return None
    try:
        lat_s, lng_s = near.split(",")
        lat, lng = float(lat_s), float(lng_s)
    except (ValueError, AttributeError):
        raise HTTPException(422, "near must be 'latitude,longitude'")
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise HTTPException(422, "near is out of range")
    return lat, lng


async def list_places(db: AsyncSession, model, near: str | None = None,
                      limit: int = 100) -> list[PlaceOut]:
    geom = cast(model.location, Geometry)
    columns = [model, func.ST_Y(geom), func.ST_X(geom)]
    coords = parse_near(near)

    if coords is not None:
        point = WKTElement(f"POINT({coords[1]} {coords[0]})", srid=4326)
        distance = func.ST_Distance(model.location, point)
        stmt = (select(*columns, distance).order_by(distance).limit(limit))
        rows = (await db.execute(stmt)).all()
        return [
            PlaceOut(id=p.id, name=p.name, address=p.address,
                     phone=getattr(p, "phone", None), latitude=lat, longitude=lng,
                     distance_km=round(dist / 1000, 2) if dist is not None else None)
            for p, lat, lng, dist in rows
        ]

    rows = (await db.execute(select(*columns).order_by(model.id).limit(limit))).all()
    return [
        PlaceOut(id=p.id, name=p.name, address=p.address,
                 phone=getattr(p, "phone", None), latitude=lat, longitude=lng)
        for p, lat, lng in rows
    ]


async def list_places_by_eta(db: AsyncSession, model, near: str, limit: int = 100) -> list[PlaceOut]:
    """ALL places re-ranked by REAL driving time from `near` (fastest first).

    Every place is priced in one OSRM `table` request - there is deliberately no straight-line
    shortlist first, because that can discard the true fastest one (a hospital across a river is
    "near" on the map but far by road, and a farther one on the right bank can be quicker).
    If OSRM is down every entry comes back as the straight-line fallback: the order then stays
    nearest-first and `eta_source` says "fallback", so the caller knows these are estimates.
    """
    from app.services import routing_service

    places = await list_places(db, model, near=near, limit=limit)
    origin = parse_near(near)
    located = [p for p in places if p.latitude is not None and p.longitude is not None]
    if origin is None or not located:
        return places
    routes = await routing_service.travel_from(origin, [(p.latitude, p.longitude) for p in located])
    for place, route in zip(located, routes):
        place.eta_minutes = max(1, round(route.duration_s / 60))
        place.road_distance_km = round(route.distance_m / 1000, 2)
        place.eta_source = route.source
    priced = located[:len(routes)]
    if priced and all(p.eta_source == "osrm" for p in priced):
        priced.sort(key=lambda p: (p.eta_minutes, p.road_distance_km))
    return priced + [p for p in places if p not in priced]

async def create_place(db: AsyncSession, model, data: PlaceCreate) -> PlaceOut:
    kwargs = {"name": data.name, "address": data.address,
              "location": WKTElement(f"POINT({data.longitude} {data.latitude})", srid=4326)}
    if hasattr(model, "phone"):
        kwargs["phone"] = data.phone
    place = model(**kwargs)
    db.add(place)
    await db.commit()
    await db.refresh(place)
    return PlaceOut(id=place.id, name=place.name, address=place.address,
                    phone=getattr(place, "phone", None),
                    latitude=data.latitude, longitude=data.longitude)


async def update_place(db: AsyncSession, model, place_id: int, data: PlaceUpdate) -> PlaceOut:
    place = await db.get(model, place_id)
    if place is None:
        raise HTTPException(404, f"{model.__name__} not found")
    if data.name is not None:
        place.name = data.name
    if data.address is not None:
        place.address = data.address
    if data.phone is not None and hasattr(place, "phone"):
        place.phone = data.phone
    if data.latitude is not None and data.longitude is not None:
        place.location = WKTElement(f"POINT({data.longitude} {data.latitude})", srid=4326)
    elif (data.latitude is None) != (data.longitude is None):
        raise HTTPException(422, "latitude and longitude must be updated together")
    await db.commit()

    geom = cast(model.location, Geometry)
    row = (await db.execute(
        select(func.ST_Y(geom), func.ST_X(geom)).where(model.id == place_id)
    )).first()
    return PlaceOut(id=place.id, name=place.name, address=place.address,
                    phone=getattr(place, "phone", None),
                    latitude=row[0] if row else None, longitude=row[1] if row else None)


async def delete_place(db: AsyncSession, model, place_id: int) -> dict:
    place = await db.get(model, place_id)
    if place is None:
        raise HTTPException(404, f"{model.__name__} not found")
    await db.delete(place)
    await db.commit()
    return {"id": place_id, "deleted": True}
