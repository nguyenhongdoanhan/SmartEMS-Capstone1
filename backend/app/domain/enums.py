from enum import Enum


class Role(str, Enum):
    CALLER = "caller"
    DRIVER = "driver"
    DISPATCHER = "dispatcher"
    ADMIN = "admin"


class AmbulanceStatus(str, Enum):
    """Medical trip lifecycle (7 stages). Also used as the ambulance's current status.

    Maps onto the 9 states of the project plan (PMP 3.3) together with EmergencyStatus
    and DispatchStatus - see tong_hop.md 3.1 for the full table.
    """
    AVAILABLE = "AVAILABLE"
    DISPATCHED = "DISPATCHED"
    EN_ROUTE = "EN_ROUTE"
    ON_SCENE = "ON_SCENE"
    TRANSPORTING = "TRANSPORTING"
    AT_HOSPITAL = "AT_HOSPITAL"
    RETURNING = "RETURNING"
    # Not part of the trip lifecycle: the driver went off duty. Deliberately absent from
    # trip_fsm.ALLOWED so no trip transition can reach or leave it.
    OFFLINE = "OFFLINE"


class EmergencyStatus(str, Enum):
    CREATED = "CREATED"
    DISPATCHING = "DISPATCHING"
    ASSIGNED = "ASSIGNED"
    IN_PROGRESS = "IN_PROGRESS"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"


class DispatchStatus(str, Enum):
    RECOMMENDED = "RECOMMENDED"
    CONFIRMED = "CONFIRMED"   # dispatcher confirmed
    ACCEPTED = "ACCEPTED"     # driver accepted
    REJECTED = "REJECTED"
