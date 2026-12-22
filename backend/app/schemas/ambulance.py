from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class LocationUpdate(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    speed: float | None = Field(default=None, ge=0, le=300)
    heading: float | None = Field(default=None, ge=0, le=360)
    # Echoed back in the WebSocket message so the dashboard can measure end-to-end
    # latency against the < 1.5 s target (PMP 1.2 / 7.1). ISO-8601 from the device.
    client_sent_at: str | None = None


class AmbulanceOut(BaseModel):
    id: int
    plate_number: str
    status: str
    station_id: int | None = None
    station_name: str | None = None
    driver_name: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    last_seen_at: datetime | None = None


class StatusUpdate(BaseModel):
    """Only the statuses an ambulance can be put into directly.

    The in-trip statuses (EN_ROUTE, ON_SCENE, TRANSPORTING, AT_HOSPITAL, RETURNING) are
    driven by the trip FSM through PATCH /dispatch/trips/{id}/status, never set here -
    otherwise an ambulance could jump state without a trip to back it up.
    OFFLINE means the driver went off duty.
    """
    status: Literal["AVAILABLE", "OFFLINE"]


class TrackPoint(BaseModel):
    latitude: float
    longitude: float
    speed: float | None = None
    heading: float | None = None
    recorded_at: datetime
