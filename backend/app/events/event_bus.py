"""Minimal in-process async event bus (enough for a modular monolith).

Every published event is also appended to `event_logs` for audit / replay (PMP 7.1
"basic audit logging"). Persisting uses its own short-lived session so a handler cannot
poison the request's transaction, and a failure there never propagates: losing an audit
row must not fail the operation the user asked for.
"""
import asyncio
import logging
from collections import defaultdict
from typing import Any, Awaitable, Callable

from app.events.event_types import EventType

logger = logging.getLogger(__name__)
Handler = Callable[[dict[str, Any]], Awaitable[None]]

# Events that fire once per GPS ping would flood the audit table; they are observable in
# gps_locations instead.
NOT_AUDITED = {EventType.LOCATION_UPDATED}


class EventBus:
    def __init__(self) -> None:
        self._handlers: dict[EventType, list[Handler]] = defaultdict(list)

    def subscribe(self, event_type: EventType, handler: Handler) -> None:
        self._handlers[event_type].append(handler)

    async def publish(self, event_type: EventType, payload: dict[str, Any]) -> None:
        handlers = self._handlers.get(event_type, [])
        results = await asyncio.gather(*(h(payload) for h in handlers), return_exceptions=True)
        for r in results:
            if isinstance(r, Exception):
                logger.exception("Handler failed for %s", event_type, exc_info=r)
        if event_type not in NOT_AUDITED:
            await self._persist(event_type, payload)

    @staticmethod
    async def _persist(event_type: EventType, payload: dict[str, Any]) -> None:
        from app.database.database import SessionLocal
        from app.models.event_log import EventLog
        try:
            async with SessionLocal() as session:
                session.add(EventLog(event_type=event_type.value,
                                     payload=_jsonable(payload)))
                await session.commit()
        except Exception as exc:  # noqa: BLE001 - audit must never break the flow
            logger.warning("Could not persist event %s: %s", event_type, exc)


def _jsonable(payload: dict[str, Any]) -> dict[str, Any]:
    """Drop anything the JSON column cannot take (datetimes become ISO strings)."""
    out: dict[str, Any] = {}
    for key, value in payload.items():
        if value is None or isinstance(value, (str, int, float, bool, list, dict)):
            out[key] = value
        else:
            out[key] = str(value)
    return out


event_bus = EventBus()
