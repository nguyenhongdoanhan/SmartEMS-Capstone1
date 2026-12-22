from datetime import datetime

from pydantic import BaseModel, Field


class DispatchCreate(BaseModel):
    """Dispatcher confirms an ambulance for an emergency."""
    emergency_id: int
    ambulance_id: int
    score: float | None = None  # carried over from the recommendation, for the audit trail


class DispatchOut(BaseModel):
    id: int
    emergency_id: int
    ambulance_id: int
    plate_number: str | None = None
    status: str
    score: float | None = None
    dispatcher_id: int | None = None
    created_at: datetime | None = None
    responded_at: datetime | None = None
    trip_id: int | None = None
    trip_status: str | None = None


class CandidateOut(BaseModel):
    ambulance_id: int
    plate_number: str
    status: str
    station_id: int | None = None
    latitude: float | None = None
    longitude: float | None = None
    eta_s: float
    eta_minutes: int
    distance_m: float
    distance_km: float
    score: float
    routing_source: str
    eligible: bool
    reason: str
    gain_s: float | None = None
    # Age of the stored GPS position (None = never reported). `position_stale` means it is older
    # than settings.position_stale_s: the dispatcher sees a warning, the ranking is unchanged.
    position_age_s: int | None = None
    position_stale: bool = False


class RecommendationOut(BaseModel):
    emergency_id: int
    priority: int | None = None
    latitude: float | None = None
    longitude: float | None = None
    candidates: list[CandidateOut] = []
    routing_source: str | None = None
    error: str | None = None


class HospitalPick(BaseModel):
    hospital_id: int


class PatientNote(BaseModel):
    patient_note: str | None = Field(default=None, max_length=2000)
    triage_level: str | None = Field(default=None, max_length=20)
