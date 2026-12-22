from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "SmartEMS"
    database_url: str = "postgresql+asyncpg://smartems:smartems@localhost:5432/smartems"
    redis_url: str = "redis://localhost:6379/0"
    osrm_url: str = "http://localhost:5000"
    secret_key: str = "change-me"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 60
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173",
                               "http://localhost:8081", "http://localhost:19006"]
    # Expo web and phones on the LAN get served from a random host IP, so allow the
    # private ranges by pattern instead of listing every address by hand.
    cors_origin_regex: str = r"http://(localhost|127\.0\.0\.1|10\..*|192\.168\..*|172\.\d+\..*):\d+"

    # Ambulance matching weights (tune later, see algorithms/ambulance_matching.py)
    w_travel_time: float = 0.5
    w_distance: float = 0.2
    w_status: float = 0.2
    w_priority: float = 0.1

    # True: a new SOS is dispatched to the best-ranked ambulance immediately, so the
    # driver's phone rings without a dispatcher clicking (the acceptance flow
    # "caller calls -> driver receives instantly"). False: the dispatcher confirms by hand.
    # Can be flipped at runtime via PUT /stats/auto-dispatch (single worker only).
    auto_dispatch: bool = True

    # Seconds a driver has to answer a dispatch. No answer = the offer expires, the ambulance is
    # released and the case goes to the next-ranked ambulance (see services/offer_service.py).
    offer_timeout_s: int = 45

    # Fallback ETA when OSRM is unavailable
    fallback_speed_kmh: float = 30.0

    # "Is this ambulance still alive?" When True, matching only offers ambulances that were heard
    # from (GPS fix or WebSocket heartbeat) within `signal_fresh_s` seconds. A driver who closed the
    # app or lost signal without ending the shift stays AVAILABLE in the database; without this
    # check the case would be offered to that dead phone and wait for the whole offer timeout.
    # OFF by default: seeded demo ambulances have never reported a position (last_seen_at is NULL)
    # and would all be filtered out. Turn it on when real phones are sending GPS.
    require_fresh_signal: bool = False
    signal_fresh_s: int = 90

    # A stored position older than this is flagged to the dispatcher ("position is N minutes old").
    # Display only: it never removes an ambulance from the ranking.
    position_stale_s: int = 120


settings = Settings()

# Test case Sprint 4 / Security_Testing TC_10: the signing key must be a long random string.
# Anyone who knows the placeholder from .env.example (it is public on GitHub) could forge a
# token for any account, so say so loudly at startup instead of running quietly with it.
_WEAK_KEYS = {"change-me", "change-me-to-a-long-random-string", "secret", ""}
if settings.secret_key in _WEAK_KEYS or len(settings.secret_key) < 32:
    import logging

    logging.getLogger("smartems.security").warning(
        "SECRET_KEY is a placeholder or shorter than 32 characters. Tokens can be forged. "
        "Generate one with: python -c \"import secrets; print(secrets.token_urlsafe(48))\" "
        "and put it in backend/.env"
    )
