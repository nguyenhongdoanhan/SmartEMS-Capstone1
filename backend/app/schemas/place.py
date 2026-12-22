from pydantic import BaseModel, Field


class PlaceCreate(BaseModel):
    name: str = Field(max_length=255)
    address: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class PlaceUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    address: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)


class PlaceOut(BaseModel):
    id: int
    name: str
    address: str | None = None
    phone: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    distance_km: float | None = None  # only set when queried with ?near=lat,lng (straight line)
    # Only set with ?near=...&rank=eta: real driving time/distance from the `near` point (OSRM),
    # so the caller can pick the FASTEST hospital rather than the nearest as the crow flies.
    eta_minutes: int | None = None
    road_distance_km: float | None = None
    eta_source: str | None = None  # "osrm" | "fallback"


class AmbulanceCreate(BaseModel):
    plate_number: str = Field(max_length=32)
    station_id: int | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)


class AmbulanceUpdate(BaseModel):
    plate_number: str | None = Field(default=None, max_length=32)
    station_id: int | None = None
    status: str | None = None
