"""Orchestrates matching: PostGIS candidates -> OSRM ETAs -> algorithms.ambulance_matching.

This is the orchestration layer only. The scoring rules live in
`algorithms/ambulance_matching.py` and the returning-trip rules in
`algorithms/returning_trip.py`, both pure and unit tested.

Design note: `recommend()` is READ-ONLY. It does not persist Dispatch(RECOMMENDED) rows -
a recommendation nobody confirms would leave dangling rows, and the driver-facing
`accept()` demands a CONFIRMED dispatch anyway. The chosen score is stored on the
Dispatch row that `dispatch_service.confirm_dispatch()` creates.
"""
import logging
from datetime import datetime, timezone

from geoalchemy2 import Geometry, WKTElement
from sqlalchemy import cast, func, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.algorithms.ambulance_matching import Candidate, Weights, rank_candidates
from app.algorithms.liveness import freshness_cutoff, is_position_stale, position_age_s
from app.algorithms.returning_trip import ReturningCandidate, is_eligible, reallocation_gain
from app.core.config import settings
from app.domain.enums import AmbulanceStatus as S
from app.models.ambulance import Ambulance
from app.models.emergency import Emergency
from app.models.user import DriverProfile
from app.services import routing_service

logger = logging.getLogger(__name__)

# Upper bound on how many dispatchable ambulances are priced. This is NOT a "nearest few" cut:
# it only guards the single OSRM `table` request (the demo fleet is far below it), so the
# ambulance that is quickest BY ROAD is never dropped just because another looks closer on the map.
MAX_CANDIDATES = 50

# An ambulance that has not been heard from for a while is not trustworthy for dispatch. By default
# the prototype does not filter on that, because seeded vehicles have no pings at all (NULL
# last_seen_at); set REQUIRE_FRESH_SIGNAL=true to drop ambulances silent for > SIGNAL_FRESH_S.
DISPATCHABLE = (S.AVAILABLE.value, S.RETURNING.value)


async def emergency_coords(db: AsyncSession, emergency_id: int) -> tuple[Emergency, float, float] | None:
    geom = cast(Emergency.location, Geometry)
    row = (await db.execute(
        select(Emergency, func.ST_Y(geom), func.ST_X(geom)).where(Emergency.id == emergency_id)
    )).first()
    if row is None:
        return None
    emergency, lat, lng = row
    if lat is None or lng is None:
        return None
    return emergency, lat, lng


async def nearest_candidates(db: AsyncSession, lat: float, lng: float,
                             limit: int = MAX_CANDIDATES,
                             exclude_ids: tuple[int, ...] = ()) -> list[tuple[Ambulance, float, float]]:
    """The `limit` dispatchable ambulances closest to (lat, lng), by PostGIS great-circle distance.

    Ordering by ST_Distance on a geography column uses metres, so no projection is needed.
    """
    point = WKTElement(f"POINT({lng} {lat})", srid=4326)
    geom = cast(Ambulance.current_location, Geometry)
    # Optional liveness gate (settings.require_fresh_signal): skip an ambulance whose phone has gone
    # quiet, so a dead app is never offered a case. A NULL last_seen_at fails the comparison, which
    # is intended - an ambulance that never reported cannot be shown to be reachable.
    alive = (Ambulance.last_seen_at >= freshness_cutoff(datetime.now(timezone.utc),
                                                        settings.signal_fresh_s)
             if settings.require_fresh_signal else true())
    rows = await db.execute(
        select(Ambulance, func.ST_Y(geom), func.ST_X(geom))
        .where(Ambulance.status.in_(DISPATCHABLE),
               Ambulance.current_location.isnot(None),
               alive,
               # A vehicle nobody drives cannot answer a dispatch: `/dispatch/mine` only
               # shows a dispatch to the driver assigned to that ambulance, so dispatching
               # a driverless one creates an order no account can ever accept and the
               # caller waits forever. Leave it out of the ranking entirely.
               Ambulance.id.in_(select(DriverProfile.ambulance_id)
                                .where(DriverProfile.ambulance_id.isnot(None))))
        .where(Ambulance.id.not_in(exclude_ids) if exclude_ids else true())
        .order_by(func.ST_Distance(Ambulance.current_location, point))
        .limit(limit)
    )
    return [(a, lat_, lng_) for a, lat_, lng_ in rows.all()]


async def declined_ambulance_ids(db: AsyncSession, emergency_id: int) -> tuple[int, ...]:
    """Ambulances that already turned this emergency down (driver said no, or never answered).

    Auto-dispatch skips them, otherwise a declined case would bounce straight back to the same
    ambulance forever instead of moving on to the next-nearest one.
    """
    from app.domain.enums import DispatchStatus as D
    from app.models.dispatch import Dispatch
    rows = await db.execute(
        select(Dispatch.ambulance_id).where(Dispatch.emergency_id == emergency_id,
                                            Dispatch.status == D.REJECTED.value).distinct()
    )
    return tuple(rows.scalars().all())


async def recommend(db: AsyncSession, emergency_id: int, exclude_declined: bool = False) -> dict:
    """Rank the ambulances that could take this emergency.

    Returns {"emergency_id", "priority", "candidates": [...], "routing_source"}.
    `candidates` is sorted best-first; each entry carries the numbers the dispatcher
    needs to justify the choice (ETA, distance, score) plus `eligible`/`reason` for
    returning ambulances so the UI can explain why one was or was not offered.
    """
    found = await emergency_coords(db, emergency_id)
    if found is None:
        return {"emergency_id": emergency_id, "candidates": [], "error": "emergency_not_found"}
    emergency, lat, lng = found

    exclude = await declined_ambulance_ids(db, emergency_id) if exclude_declined else ()
    rows = await nearest_candidates(db, lat, lng, exclude_ids=exclude)
    if not rows:
        return {"emergency_id": emergency_id, "priority": emergency.priority,
                "candidates": [], "routing_source": None}

    # ONE OSRM `table` request prices every candidate by real road time. travel_to() never
    # raises: with OSRM down each entry falls back to a straight line, so a dead OSRM degrades
    # the ETA instead of the feature.
    routes = await routing_service.travel_to([(a_lat, a_lng) for _, a_lat, a_lng in rows],
                                             (lat, lng))

    weights = Weights(settings.w_travel_time, settings.w_distance,
                      settings.w_status, settings.w_priority)
    candidates = [
        Candidate(ambulance_id=a.id, status=S(a.status),
                  eta_s=route.duration_s, distance_m=route.distance_m)
        for (a, _, _), route in zip(rows, routes)
    ]
    ranked = rank_candidates(candidates, priority=emergency.priority, weights=weights)

    by_id = {a.id: (a, a_lat, a_lng) for a, a_lat, a_lng in rows}
    route_by_id = {c.ambulance_id: r for c, r in zip(candidates, routes)}

    # Best AVAILABLE ETA is the yardstick the returning-trip rules compare against.
    best_available_eta = next(
        (c.eta_s for c, _ in ranked if c.status == S.AVAILABLE), None
    )

    now = datetime.now(timezone.utc)
    out: list[dict] = []
    for cand, score in ranked:
        ambulance, a_lat, a_lng = by_id[cand.ambulance_id]
        route = route_by_id[cand.ambulance_id]
        # How old the stored position is. Shown to the dispatcher, never used to drop or re-rank:
        # an ambulance parked at its station is still where we think it is, a moving one may not be.
        pos_age = position_age_s(ambulance.position_at, now)
        item = {
            "ambulance_id": ambulance.id,
            "plate_number": ambulance.plate_number,
            "status": ambulance.status,
            "station_id": ambulance.station_id,
            "latitude": a_lat,
            "longitude": a_lng,
            "eta_s": round(route.duration_s),
            "eta_minutes": max(1, round(route.duration_s / 60)),
            "distance_m": round(route.distance_m),
            "distance_km": round(route.distance_m / 1000, 2),
            "score": round(score, 4),
            "routing_source": route.source,
            "position_age_s": None if pos_age is None else round(pos_age),
            "position_stale": is_position_stale(ambulance.position_at, now,
                                                settings.position_stale_s),
            "eligible": True,
            "reason": "available",
        }
        if cand.status == S.RETURNING:
            rc = ReturningCandidate(ambulance_id=ambulance.id,
                                    eta_to_incident_s=cand.eta_s, detour_s=0.0)
            gain = reallocation_gain(rc, best_available_eta)
            eligible = is_eligible(rc, best_available_eta)
            item["eligible"] = eligible
            item["gain_s"] = None if gain == float("inf") else round(gain)
            item["reason"] = (
                "returning, closer than any available ambulance" if eligible
                else "returning, no gain over an available ambulance"
            )
        out.append(item)

    # Keep ineligible returning ambulances in the payload but never above an eligible one,
    # so the dispatcher sees the whole picture and still gets a safe default at the top.
    out.sort(key=lambda i: (not i["eligible"], i["score"]))
    logger.info("Matching emergency %s -> %s candidates (best=%s)", emergency_id, len(out),
                out[0]["plate_number"] if out else None)
    return {
        "emergency_id": emergency_id,
        "priority": emergency.priority,
        "latitude": lat,
        "longitude": lng,
        "candidates": out,
        "routing_source": routes[0].source if routes else None,
    }


async def best_ambulance_id(db: AsyncSession, emergency_id: int) -> int | None:
    """Top eligible recommendation, or None. Used for auto-dispatch in demos/tests."""
    result = await recommend(db, emergency_id)
    for item in result.get("candidates", []):
        if item.get("eligible"):
            return item["ambulance_id"]
    return None
