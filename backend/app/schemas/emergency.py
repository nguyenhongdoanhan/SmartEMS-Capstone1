from datetime import datetime

from pydantic import BaseModel, Field


class EmergencyCreate(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    description: str | None = Field(default=None, max_length=2000)
    address: str | None = Field(default=None, max_length=255)
    priority: int | None = Field(default=None, ge=1, le=3)  # 1 critical ... 3 low


class EmergencyOut(BaseModel):
    id: int
    status: str
    priority: int
    description: str | None = None
    address: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    created_at: datetime | None = None
    caller_name: str | None = None
    caller_phone: str | None = None
    rating: int | None = None
    # Caller asked to cancel after a driver accepted: {"state": "PENDING"|"REJECTED", ...}
    cancel_request: dict | None = None


class CancelRequestIn(BaseModel):
    reason: str | None = Field(default=None, max_length=500)


class CancelResolveIn(BaseModel):
    approve: bool
    note: str | None = Field(default=None, max_length=500)


class RatingIn(BaseModel):
    stars: int = Field(ge=1, le=5)
    note: str | None = Field(default=None, max_length=1000)
