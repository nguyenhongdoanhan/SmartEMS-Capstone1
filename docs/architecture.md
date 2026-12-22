# SmartEMS architecture notes

## Trip state machine (backend/app/domain/trip_fsm.py)
```mermaid
stateDiagram-v2
    [*] --> AVAILABLE
    AVAILABLE --> DISPATCHED: driver accepts the dispatch
    DISPATCHED --> EN_ROUTE: driver starts driving
    DISPATCHED --> ON_SCENE: arrived without pressing "start"
    DISPATCHED --> AVAILABLE: rejected / cancelled
    EN_ROUTE --> ON_SCENE
    EN_ROUTE --> AVAILABLE: dispatch cancelled en route
    ON_SCENE --> TRANSPORTING
    TRANSPORTING --> AT_HOSPITAL
    AT_HOSPITAL --> RETURNING
    RETURNING --> AVAILABLE
    RETURNING --> DISPATCHED: returning-trip reallocation
```

`OFFLINE` (driver off duty) is deliberately **outside** this machine: it is set only by
`PATCH /ambulances/{id}/status` and no trip transition can reach or leave it.

## The 9 states of the project plan

The PMP describes nine states. They are not one enum in the code: an emergency, a dispatch
decision and a trip each own part of the lifecycle. The mapping:

| PMP state | `AmbulanceStatus` / `Trip.status` | `EmergencyStatus` | `DispatchStatus` | `EventType` |
|---|---|---|---|---|
| REQUESTED | — | CREATED | — | SOS_CREATED |
| ASSIGNED | AVAILABLE | ASSIGNED | CONFIRMED | AMBULANCE_ASSIGNED |
| DRIVER_ACCEPTED | DISPATCHED | IN_PROGRESS | ACCEPTED | DRIVER_ACCEPTED |
| EN_ROUTE | EN_ROUTE | IN_PROGRESS | ACCEPTED | DRIVER_EN_ROUTE |
| ARRIVED | ON_SCENE | IN_PROGRESS | ACCEPTED | ARRIVED_ON_SCENE |
| TRANSPORTING | TRANSPORTING | IN_PROGRESS | ACCEPTED | TRANSPORTING |
| AT_HOSPITAL | AT_HOSPITAL | IN_PROGRESS | ACCEPTED | AT_HOSPITAL |
| RETURNING | RETURNING | COMPLETED | ACCEPTED | RETURNING |
| AVAILABLE | AVAILABLE | COMPLETED | ACCEPTED | TRIP_COMPLETED |

Every WebSocket `trip_status` message carries **both** `status` (the FSM value, the source
of truth) and `event` (the EventType, what the UI labels), so neither side has to
translate. See `tong_hop.md` §3 for the full message contract.

## Main flow

```
Caller POST /emergencies
  -> SOS_CREATED              -> WS new_emergency            -> dispatchers
  -> matching_service.recommend() in the background
                              -> WS dispatch_recommendation  -> dispatchers
Dispatcher POST /dispatch     (creates the Dispatch row)
  -> WS dispatch_assigned     -> the assigned driver
  -> WS trip_status/ASSIGNED  -> the caller
Driver POST /dispatch/{id}/accept   (creates the Trip)
  -> WS trip_status           -> dispatchers + caller + driver
Driver PATCH /dispatch/trips/{id}/status   (EN_ROUTE ... AVAILABLE)
  -> WS trip_status on every step
Driver POST /ambulances/{id}/location  (1 Hz)
  -> WS ambulance_position    -> dispatchers + the caller of the running trip
```

## Layering rules
- `api/` only parses requests and calls `services/`.
- `services/` does DB / OSRM / event publishing. `notification_service` is the single
  place that decides who gets told what over WebSocket.
- `algorithms/` and `domain/` are pure (no I/O) and are unit tested.
- `alembic/` is the single source of truth for the DB schema.

### Why `recommend()` is read-only
`matching_service.recommend()` does not persist `Dispatch(RECOMMENDED)` rows. A
recommendation nobody confirms would leave dangling rows, and the driver-facing
`accept()` requires a CONFIRMED dispatch anyway. The chosen candidate's score is stored
on the Dispatch row that `dispatch_service.confirm_dispatch()` creates.

### Why the GPS hot path is ordered the way it is
`tracking_service.update_location()` commits the single-row position update, **broadcasts**,
and only then does Redis GEOADD and the batched history insert. The broadcast is what the
"< 1.5 s average" target measures, so nothing optional runs before it. History goes into
`gps_locations` in batches of 20, flushed also when a trip reaches AVAILABLE.

## Alembic and PostGIS
`alembic/env.py` filters autogenerate twice, and both filters are load-bearing:
- `include_object` drops tables we do not model, or autogenerate emits `DROP TABLE` for
  every PostGIS / Tiger geocoder table the `postgis/postgis` image ships.
- it also drops indexes on geography columns, because GeoAlchemy2 creates those itself
  when the table is created; emitting them again fails with "relation already exists".

## Docs to fill in (deliverables)
SRS, SAD, test report (the automated suites in `tools/` produce the numbers), user guide,
deployment guide. Test instructions live in `tong_hop.md` §5.
