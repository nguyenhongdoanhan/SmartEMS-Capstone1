"""In-process WebSocket connection registry.

Channels: "dispatchers", "emergency:<id>", "ambulance:<id>", "user:<id>".
NOTE: with more than one uvicorn worker, broadcasts must fan out through Redis pub/sub
(TODO) otherwise clients only see events produced by their own worker.
"""
from collections import defaultdict

from fastapi import WebSocket


class ConnectionManager:
    def __init__(self) -> None:
        self.active: dict[str, set[WebSocket]] = defaultdict(set)
        # socket -> user id, so "who is online" can be answered even for the shared
        # `dispatchers` channel (every dispatcher and admin sits on it together).
        self.owners: dict[WebSocket, int] = {}

    async def connect(self, channel: str, ws: WebSocket, user_id: int | None = None) -> None:
        await ws.accept()
        self.active[channel].add(ws)
        if user_id is not None:
            self.owners[ws] = user_id

    def disconnect(self, channel: str, ws: WebSocket) -> None:
        self.active[channel].discard(ws)
        self.owners.pop(ws, None)

    def online_user_ids(self) -> set[int]:
        """Users with at least one open WebSocket right now."""
        return set(self.owners.values())

    async def broadcast(self, channel: str, message: dict) -> None:
        for ws in list(self.active.get(channel, ())):
            try:
                await ws.send_json(message)
            except Exception:
                self.disconnect(channel, ws)


manager = ConnectionManager()
