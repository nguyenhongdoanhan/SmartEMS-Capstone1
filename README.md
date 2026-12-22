# SmartEMS - Real-Time Emergency Dispatch & Ambulance Management

Capstone 1 (CMU-SE 450). Modular monolith: FastAPI + PostgreSQL/PostGIS + Redis + WebSocket,
React dispatcher/admin console, one React Native (Expo) app ("1 app 2 vai trò": caller + driver).

**Step-by-step installation guide (Vietnamese): [`readme.txt`](readme.txt)** - requirements,
ports, every step, mobile setup, troubleshooting.
Full plan, API contract and test guide: **[`tong_hop.md`](tong_hop.md)**

## Requirements

Docker Desktop (running), Node.js >= 20 (>= 22 for the WebSocket test), Git, PowerShell 7
(`pwsh`, only for `tools/run_all_tests.ps1`), Expo Go on a phone (or an Android emulator).
No Python or PostgreSQL is needed on the host.

## Quick start

```powershell
# 0. (optional) pick host ports if 8000/5173 are taken on your machine
Copy-Item .env.example .env     # BACKEND_PORT / WEB_PORT

Copy-Item backend\.env.example backend\.env
Copy-Item dispatcher-web\.env.example dispatcher-web\.env
Copy-Item mobile-app\.env.example mobile-app\.env
Copy-Item mobile-app\caller-app\.env.example mobile-app\caller-app\.env
Copy-Item mobile-app\driver-app\.env.example mobile-app\driver-app\.env
# edit backend/.env: set SECRET_KEY to a long random string, e.g.
#   docker run --rm python:3.12-slim python -c "import secrets; print(secrets.token_urlsafe(48))"
# .env files must be UTF-8 WITHOUT BOM (Docker Compose rejects a BOM)

docker compose up -d db redis
docker compose up -d --build backend dispatcher-web

# schema + demo data + accounts for all four roles
docker compose exec backend alembic upgrade head
docker compose exec backend python -m scripts.seed_demo
```

- API docs: http://localhost:8000/docs · Dispatcher console: http://localhost:5173
- Mobile, two role-locked apps (same code, see `tong_hop.md` §4.7):
  `cd mobile-app/caller-app && npm install && npx expo start --port 8082` (callers, phone login) and
  `cd mobile-app/driver-app && npm install && npx expo start --port 8083` (drivers, email login).
  Write mobile code in `mobile-app/src`, then run `tools/sync_mobile_apps.ps1`.
  In each app's `.env` set `EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_WS_URL` to your computer's LAN IP
  (real phone), `10.0.2.2` (Android emulator) or `localhost` (iOS simulator / web), using
  `BACKEND_PORT` as the port. A real phone also needs a firewall rule for that port (see `readme.txt`).
- Routing (OSRM, optional): prepare the map data once with `docker/osrm/README.md` (~2 min),
  then `docker compose up -d osrm`, so ETAs are real driving times. Without the data the
  `osrm` container keeps failing to start, but ETAs fall back to straight-line distance and
  everything else works.

### Demo accounts
Password for all: `Smart@123`

| Role | Login |
|---|---|
| admin | `admin@smartems.local` |
| dispatcher | `dispatcher@smartems.local` |
| dispatcher | `dispatcher2@smartems.local` (second account) |
| driver | `driver1@smartems.local` … `driver3@smartems.local` |
| caller | phone `0905123456` (the app maps it to `0905123456@caller.smartems.app`) |

## Tests

```powershell
pwsh -File tools/run_all_tests.ps1            # everything, one verdict
pwsh -File tools/run_all_tests.ps1 -Port 8001 # if you changed BACKEND_PORT
```

| Suite | What it covers |
|---|---|
| `backend/tests/unit` | FSM, matching, returning-trip, schema validation (pure, no I/O) |
| `tools/e2e_api_test.ps1` | the whole demo scenario over REST, with assertions per step |
| `tools/ws_realtime_test.mjs` | WebSocket channels, heartbeat, and the **< 1.5 s latency target** |
| `backend/tests/load/locustfile.py` | several ambulances streaming GPS at 1 Hz |
| `tools/gps_simulator.py` | drives one ambulance along a real route for demos |

## Layout

| Folder | Purpose |
|---|---|
| `backend/` | FastAPI app (api -> services -> models; pure `algorithms/` and `domain/`) |
| `dispatcher-web/` | React (Vite) dispatcher / admin console, Leaflet GIS map |
| `mobile-app/` | Shared mobile source (`src/`) and the combined "1 app 2 vai trò" build |
| `mobile-app/caller-app/`, `mobile-app/driver-app/` | Role-locked apps generated from `mobile-app/src` by `tools/sync_mobile_apps.ps1` |
| `database/` | PostGIS extension init (schema lives in Alembic, data in `scripts/seed_demo.py`) |
| `docker/` | nginx, OSRM, postgres helpers |
| `tools/` | test suites and the GPS simulator |
| `docs/` | architecture notes |
| `*.docx`, `*.xlsx`, `*.pdf` (repo root) | project deliverables: plan, SRS, architecture, test cases and report |

## Status

**The full dispatch loop works end to end against the real backend**: caller SOS ->
dispatcher sees it live -> matching ranks ambulances (PostGIS + OSRM + scoring) ->
dispatcher confirms -> the assigned driver's phone rings -> 9-state trip FSM -> live GPS
on the map -> returning-trip re-dispatch -> rating.

**Auto-dispatch** (default on, `AUTO_DISPATCH` in `backend/.env`): when the caller presses
SOS the best-ranked ambulance is assigned at once and the driver's phone rings with no
dispatcher click. Switch to manual confirmation with
`PUT /api/v1/stats/auto-dispatch {"enabled": false}` (dispatcher/admin).

Implemented: auth + RBAC for 4 roles, SOS create/detail/cancel/rate, matching engine,
dispatch confirm/cancel/auto, driver accept/reject, trip FSM with `EN_ROUTE`, hospital
and triage capture, GPS tracking with batched history and Redis GEO, WebSocket fan-out to
dispatchers/caller/driver with heartbeat, users/ambulances/hospitals/stations CRUD,
dashboard statistics, audit log, OSRM proxy with fallback, dispatcher console (login,
GIS map, dispatch modal, all CRUD pages, analytics), mobile caller and driver wired to
the real API.

Not done: push notifications (Expo/FCM), multi-worker WebSocket fan-out via Redis pub/sub
(single uvicorn worker only). `EXPO_PUBLIC_MOCK_MODE=true` still runs
the mobile app fully offline as a demo fallback.
