"""Thin OSRM proxy so the web and mobile clients never need the OSRM URL or a map key.

Falls back to a straight line when OSRM is down (routing_service.get_route), which is the
mitigation the project plan promises for risk R3.
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db
from app.models.user import User
from app.services import routing_service
from app.services.place_service import parse_near

router = APIRouter()


@router.get("/status")
async def status(_: User = Depends(get_current_user)):
    """Is the road-routing engine alive? When it is not, every ETA/route in the system silently
    degrades to a straight-line estimate, so the consoles poll this and warn the operator."""
    ok = await routing_service.is_available()
    return {"osrm": ok, "mode": "road" if ok else "estimate"}


@router.get("/route")
async def route(origin: str = Query(description="latitude,longitude"),
                destination: str = Query(description="latitude,longitude"),
                _: User = Depends(get_current_user)):
    src = parse_near(origin)
    dst = parse_near(destination)
    if src is None or dst is None:
        raise HTTPException(422, "origin and destination are required as 'lat,lng'")
    result = await routing_service.get_route(src, dst)
    coords = []
    if result.geometry and result.geometry.get("coordinates"):
        coords = [[c[1], c[0]] for c in result.geometry["coordinates"]]  # -> [lat, lng]
    return {
        "distance_m": round(result.distance_m),
        "distance_km": round(result.distance_m / 1000, 2),
        "duration_s": round(result.duration_s),
        "eta_minutes": max(1, round(result.duration_s / 60)),
        "source": result.source,
        "route": coords,
        # Chỉ dẫn rẽ thật từ OSRM (tên đường thật). Rỗng khi OSRM không chạy -
        # màn D-03 tự ẩn thẻ chỉ dẫn thay vì hiện câu bịa.
        "steps": result.steps or [],
    }
