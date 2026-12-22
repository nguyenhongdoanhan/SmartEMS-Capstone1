import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import (ambulances, auth, dispatch, emergencies, hospitals, routing, stations,
                     stats, users, websocket)
from app.core.config import settings
from app.core.redis import redis_client
from app.events.handlers import register_handlers
from app.services import offer_service

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    register_handlers()
    # Expires offers nobody answered and closes abandoned cases (see services/offer_service.py).
    sweeper = asyncio.create_task(offer_service.run_forever())
    yield
    sweeper.cancel()
    # Write out any GPS history still sitting in the batch buffer before going down.
    try:
        from app.database.database import SessionLocal
        from app.services import tracking_service
        async with SessionLocal() as db:
            flushed = await tracking_service.flush_history(db)
            if flushed:
                logging.getLogger(__name__).info("Flushed %s GPS history rows", flushed)
    except Exception:  # noqa: BLE001 - shutdown must not raise
        logging.getLogger(__name__).warning("GPS history flush on shutdown failed")
    await redis_client.aclose()


app = FastAPI(
    title=f"{settings.app_name} API",
    description=(
        "Real-time emergency dispatch and ambulance management (Capstone CMU-SE 450).\n\n"
        "Roles: caller, driver, dispatcher, admin. Authenticate at `POST /api/v1/auth/login` "
        "(form-encoded), then send `Authorization: Bearer <token>`.\n"
        "Realtime: `GET /ws?token=<JWT>`."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

# Browsers are restricted to the configured origins; native mobile apps send no Origin
# header and are unaffected. `allow_credentials` stays off because auth is a Bearer
# token, not a cookie - and "*" plus credentials is rejected by browsers anyway.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_origin_regex=settings.cors_origin_regex,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

API = "/api/v1"
app.include_router(auth.router, prefix=f"{API}/auth", tags=["auth"])
app.include_router(users.router, prefix=f"{API}/users", tags=["users"])
app.include_router(emergencies.router, prefix=f"{API}/emergencies", tags=["emergencies"])
app.include_router(ambulances.router, prefix=f"{API}/ambulances", tags=["ambulances"])
app.include_router(dispatch.router, prefix=f"{API}/dispatch", tags=["dispatch"])
app.include_router(hospitals.router, prefix=f"{API}/hospitals", tags=["hospitals"])
app.include_router(stations.router, prefix=f"{API}/stations", tags=["stations"])
app.include_router(routing.router, prefix=f"{API}/routing", tags=["routing"])
app.include_router(stats.router, prefix=f"{API}/stats", tags=["stats"])
app.include_router(websocket.router, tags=["websocket"])


@app.get("/health")
async def health():
    return {"status": "ok"}
