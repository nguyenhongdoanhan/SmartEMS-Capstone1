from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class UserAdminCreate(BaseModel):
    """Admin creates staff accounts. Public /auth/register only ever makes callers."""
    email: str = Field(max_length=255)
    password: str = Field(min_length=6, max_length=128)
    full_name: str = Field(max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    role: Literal["caller", "driver", "dispatcher", "admin"]
    license_no: str | None = Field(default=None, max_length=64)
    ambulance_id: int | None = None


class UserUpdate(BaseModel):
    full_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    role: Literal["caller", "driver", "dispatcher", "admin"] | None = None
    is_active: bool | None = None
    password: str | None = Field(default=None, min_length=6, max_length=128)


class UserAdminOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    email: str
    full_name: str
    phone: str | None = None
    role: str
    is_active: bool
    created_at: datetime | None = None
    ambulance_id: int | None = None
    plate_number: str | None = None
    # True while the user has an open WebSocket (app / console actually open). Computed by
    # the API, not stored: is_active only says the account is not locked.
    online: bool = False


class AmbulanceAssign(BaseModel):
    ambulance_id: int | None = None  # null unassigns the driver
    license_no: str | None = Field(default=None, max_length=64)


class MyAmbulanceOut(BaseModel):
    """What the driver app needs before it can stream GPS."""
    ambulance_id: int
    plate_number: str
    status: str
    station_id: int | None = None
    station_name: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    license_no: str | None = None
