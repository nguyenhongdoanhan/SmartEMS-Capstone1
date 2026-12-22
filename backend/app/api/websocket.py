import json
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from sqlalchemy import func, select, update

from app.core.config import settings
from app.core.security import decode_token
from app.core.ws_manager import manager
from app.database.database import SessionLocal
from app.models.ambulance import Ambulance
from app.models.user import DriverProfile, User

router = APIRouter()
logger = logging.getLogger(__name__)


def channel_for(claims: dict) -> str:
    """Dispatchers and admins share one firehose; everyone else gets their own channel."""
    if claims["role"] in ("dispatcher", "admin"):
        return "dispatchers"
    return f"user:{claims['sub']}"


async def _reject(websocket: WebSocket, code: int, reason: str) -> None:
    # The handshake has to be accepted before a custom close code can be sent;
    # closing first makes the client see a generic 1006 instead of 4401, and the
    # mobile app relies on 4401 to tell "token expired" from "network dropped".
    await websocket.accept()
    await websocket.close(code=code, reason=reason)


async def _account_is_active(user_id: int) -> bool:
    """REST checks `is_active` on every request (api/deps.py); the socket must too, otherwise a
    deactivated account keeps receiving live events until its token expires."""
    async with SessionLocal() as db:
        active = (await db.execute(select(User.is_active).where(User.id == user_id))).scalar_one_or_none()
    return bool(active)


async def _touch_driver_ambulance(user_id: int) -> None:
    """Heartbeat: a ping from a driver's phone proves it is reachable even while the ambulance
    stands still and sends no new GPS fix, so refresh `last_seen_at` of the ambulance it drives.
    Best effort - a failed heartbeat write must never break the socket."""
    try:
        async with SessionLocal() as db:
            await db.execute(
                update(Ambulance)
                .where(Ambulance.id.in_(
                    select(DriverProfile.ambulance_id)
                    .where(DriverProfile.user_id == user_id,
                           DriverProfile.ambulance_id.isnot(None))))
                .values(last_seen_at=func.now()))
            await db.commit()
    except Exception as exc:  # noqa: BLE001
        logger.debug("Heartbeat write failed for user %s: %s", user_id, exc)


@router.websocket("/ws")
async def ws_endpoint(websocket: WebSocket, token: str = Query(...)):
    claims = decode_token(token)
    if not claims:
        await _reject(websocket, 4401, "Invalid or expired token")
        return
    try:
        user_id = int(claims["sub"])
    except (KeyError, TypeError, ValueError):
        await _reject(websocket, 4401, "Invalid or expired token")
        return
    try:
        active = await _account_is_active(user_id)
    except Exception:  # noqa: BLE001 - cannot tell: do not let the socket in
        logger.exception("WebSocket account check failed for user %s", user_id)
        await _reject(websocket, 1011, "Server error")
        return
    if not active:
        # Same code as an expired token: the app signs the user out instead of retrying forever.
        await _reject(websocket, 4401, "Account disabled or not found")
        return

    channel = channel_for(claims)
    await manager.connect(channel, websocket, user_id)
    await websocket.send_json({
        "type": "connected", "channel": channel, "role": claims["role"],
        "server_time": datetime.now(timezone.utc).isoformat(),
    })
    try:
        while True:
            raw = await websocket.receive_text()
            await _handle_client_message(websocket, channel, raw,
                                         user_id=user_id, role=claims["role"])
    except WebSocketDisconnect:
        manager.disconnect(channel, websocket)
    except Exception:  # noqa: BLE001 - never let one socket take down the endpoint
        logger.exception("WebSocket error on channel %s", channel)
        manager.disconnect(channel, websocket)


async def _pong(websocket: WebSocket, user_id: int | None, role: str | None) -> None:
    await websocket.send_json({"type": "pong",
                               "server_time": datetime.now(timezone.utc).isoformat()})
    # Only when the liveness gate is on, so the default behaviour stays exactly as before.
    if settings.require_fresh_signal and role == "driver" and user_id is not None:
        await _touch_driver_ambulance(user_id)


async def _handle_client_message(websocket: WebSocket, channel: str, raw: str,
                                 user_id: int | None = None, role: str | None = None) -> None:
    """Heartbeat and subscription messages.

    The heartbeat is what lets a mobile client notice a half-open connection and
    reconnect (risk R2 in the project plan): the client sends `ping` on a timer and
    treats a missing `pong` as a dead socket. For drivers it doubles as the "still reachable"
    signal used by matching (see algorithms/liveness.py).
    """
    text = raw.strip()
    if text in ("ping", '"ping"'):
        await _pong(websocket, user_id, role)
        return
    try:
        msg = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return  # unknown garbage - ignore rather than disconnect
    if not isinstance(msg, dict):
        return
    if msg.get("type") == "ping":
        await _pong(websocket, user_id, role)
    elif msg.get("type") == "subscribe" and msg.get("emergency_id"):
        # Extra read-only channel for a specific emergency, on top of the user's own. Only staff
        # may listen in: any logged-in caller could otherwise name someone else's emergency id.
        if role not in ("dispatcher", "admin"):
            await websocket.send_json({"type": "error", "detail": "subscribe not permitted"})
            return
        extra = f"emergency:{msg['emergency_id']}"
        manager.active[extra].add(websocket)
        await websocket.send_json({"type": "subscribed", "channel": extra})
