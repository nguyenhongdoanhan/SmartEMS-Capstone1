"""Road routing via self-hosted OSRM, with a straight-line fallback when OSRM is down."""
import math
from dataclasses import dataclass

import httpx

from app.core.config import settings


@dataclass
class RouteResult:
    distance_m: float
    duration_s: float
    geometry: dict | None  # GeoJSON LineString (None in fallback mode)
    source: str            # "osrm" | "fallback"
    steps: list[dict] | None = None  # chỉ dẫn rẽ từng chặng (None khi fallback)


# OSRM trả maneuver.type + maneuver.modifier bằng tiếng Anh. Bảng này dịch sang câu
# tài xế đọc được trên màn D-03. Thiếu khoá nào thì rơi về "Đi tiếp", không vỡ màn hình.
_MANEUVER_VI = {
    "depart": "Xuất phát",
    "arrive": "Đã tới nơi",
    "merge": "Nhập làn",
    "fork": "Đi theo nhánh",
    "end of road": "Cuối đường",
    "roundabout": "Vào vòng xuyến",
    "rotary": "Vào vòng xuyến",
    "exit roundabout": "Ra khỏi vòng xuyến",
    "exit rotary": "Ra khỏi vòng xuyến",
    "new name": "Đi thẳng",
    "continue": "Đi thẳng",
    "turn": "Rẽ",
}

_MODIFIER_VI = {
    "left": "trái",
    "right": "phải",
    "sharp left": "gấp sang trái",
    "sharp right": "gấp sang phải",
    "slight left": "chếch trái",
    "slight right": "chếch phải",
    "straight": "thẳng",
    "uturn": "quay đầu",
}


def _format_distance(metres: float) -> str:
    """'250 m' dưới 1 km, '1.4 km' trở lên - đọc nhanh khi đang lái."""
    if metres >= 1000:
        return f"{metres / 1000:.1f} km"
    return f"{round(metres / 10) * 10:.0f} m"


def _step_to_vi(step: dict) -> dict:
    """Một bước OSRM -> câu chỉ dẫn tiếng Việt + cự ly, cho màn dẫn đường D-03."""
    maneuver = step.get("maneuver") or {}
    kind = (maneuver.get("type") or "").lower()
    modifier = (maneuver.get("modifier") or "").lower()
    street = (step.get("name") or "").strip()
    distance = float(step.get("distance") or 0)

    base = _MANEUVER_VI.get(kind, "Đi tiếp")
    # "Rẽ" trần nghĩa không rõ: phải kèm hướng. Các lệnh khác đã đủ nghĩa nên chỉ
    # thêm hướng khi nó mang thông tin (không phải "thẳng").
    if kind == "turn" and modifier in _MODIFIER_VI:
        base = f"Rẽ {_MODIFIER_VI[modifier]}"
    elif kind in ("fork", "merge", "end of road") and modifier in _MODIFIER_VI:
        base = f"{base} {_MODIFIER_VI[modifier]}"

    parts = [base]
    if street:
        parts.append(f"vào {street}")
    if distance >= 1 and kind != "arrive":
        parts.append(_format_distance(distance))
    return {
        "text": " · ".join(parts),
        "distance_m": round(distance),
        "type": kind,
        "modifier": modifier or None,
        "name": street or None,
    }


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6_371_000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi, dlmb = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


async def get_route(origin: tuple[float, float], dest: tuple[float, float]) -> RouteResult:
    """origin/dest are (lat, lng)."""
    url = (f"{settings.osrm_url}/route/v1/driving/"
           f"{origin[1]},{origin[0]};{dest[1]},{dest[0]}")
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(url, params={"overview": "full", "geometries": "geojson",
                                                 "steps": "true"})
            resp.raise_for_status()
            route = resp.json()["routes"][0]
            # steps nằm trong legs; chuyến điểm-tới-điểm chỉ có một leg.
            raw_steps = []
            for leg in route.get("legs") or []:
                raw_steps.extend(leg.get("steps") or [])
            steps = [_step_to_vi(s) for s in raw_steps] or None
            return RouteResult(route["distance"], route["duration"], route["geometry"],
                               "osrm", steps)
    except Exception:
        # OSRM chết -> đường chim bay. Không bịa chỉ dẫn rẽ: thà không có còn hơn
        # chỉ sai đường cho xe cấp cứu.
        dist = haversine_m(*origin, *dest)
        speed_ms = settings.fallback_speed_kmh * 1000 / 3600
        return RouteResult(dist, dist / speed_ms, None, "fallback", None)

async def is_available() -> bool:
    """True when OSRM answers a tiny real route query (not just when the port is open)."""
    url = f"{settings.osrm_url}/route/v1/driving/108.2022,16.0544;108.2100,16.0600"
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(url, params={"overview": "false"})
            return resp.status_code == 200 and bool(resp.json().get("routes"))
    except Exception:
        return False


# --------------------------------------------------------------------------- many-to-one / one-to-many
# OSRM's `table` service prices MANY pairs in ONE request. That is what lets matching and hospital
# choice look at EVERY candidate by real road time, instead of first cutting the list down by
# straight-line distance (which can throw away the true fastest one: across a river or behind a
# one-way system the nearest place on the map is often not the nearest by road).
TABLE_MAX_POINTS = 99  # osrm-routed refuses more than 100 coordinates per table request


def _fallback(a: tuple[float, float], b: tuple[float, float]) -> RouteResult:
    dist = haversine_m(*a, *b)
    speed_ms = settings.fallback_speed_kmh * 1000 / 3600
    return RouteResult(dist, dist / speed_ms, None, "fallback", None)


async def _table(points: list[tuple[float, float]], sources: list[int],
                 destinations: list[int]) -> tuple[list[list], list[list]] | None:
    """(durations, distances) matrices from OSRM, or None when it is unreachable."""
    coords = ";".join(f"{lng},{lat}" for lat, lng in points)
    params = {"sources": ";".join(map(str, sources)),
              "destinations": ";".join(map(str, destinations)),
              "annotations": "duration,distance"}
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(f"{settings.osrm_url}/table/v1/driving/{coords}", params=params)
            resp.raise_for_status()
            data = resp.json()
        if data.get("code") != "Ok" or not data.get("durations") or not data.get("distances"):
            return None
        return data["durations"], data["distances"]
    except Exception:
        return None


async def travel_from(origin: tuple[float, float],
                      dests: list[tuple[float, float]]) -> list[RouteResult]:
    """Road time/distance from ONE origin to each destination (same order as `dests`).

    Any pair OSRM cannot price (no road link) or an OSRM outage yields a straight-line
    `fallback` entry for that place, never an exception.
    """
    dests = dests[:TABLE_MAX_POINTS]
    matrix = await _table([origin, *dests], [0], list(range(1, len(dests) + 1))) if dests else None
    out: list[RouteResult] = []
    for i, d in enumerate(dests):
        if matrix is not None and matrix[0][0][i] is not None and matrix[1][0][i] is not None:
            out.append(RouteResult(matrix[1][0][i], matrix[0][0][i], None, "osrm", None))
        else:
            out.append(_fallback(origin, d))
    return out


async def travel_to(sources: list[tuple[float, float]],
                    dest: tuple[float, float]) -> list[RouteResult]:
    """Road time/distance from EACH source to ONE destination (same order as `sources`)."""
    sources = sources[:TABLE_MAX_POINTS]
    n = len(sources)
    matrix = await _table([dest, *sources], list(range(1, n + 1)), [0]) if n else None
    out: list[RouteResult] = []
    for i, s in enumerate(sources):
        if matrix is not None and matrix[0][i][0] is not None and matrix[1][i][0] is not None:
            out.append(RouteResult(matrix[1][i][0], matrix[0][i][0], None, "osrm", None))
        else:
            out.append(_fallback(s, dest))
    return out
