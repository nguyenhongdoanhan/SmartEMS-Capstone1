"""Is an ambulance still "alive"? PURE functions: no DB, no clock of their own -> easy to unit test.

An ambulance is alive when we heard from it recently: a GPS fix (`POST /ambulances/{id}/location`) or a
WebSocket heartbeat from its driver both refresh `ambulances.last_seen_at`. The driver's declared shift
status (AVAILABLE / OFFLINE) says what the driver *wants*; this says whether the phone is *reachable*.
"""
from datetime import datetime, timedelta, timezone


def _aware(moment: datetime) -> datetime:
    """Treat a naive datetime as UTC (the database stores timezone-aware values)."""
    return moment if moment.tzinfo is not None else moment.replace(tzinfo=timezone.utc)


def freshness_cutoff(now: datetime, max_age_s: float) -> datetime:
    """Oldest `last_seen_at` that still counts as alive at `now`."""
    return _aware(now) - timedelta(seconds=max_age_s)


def position_age_s(position_at: datetime | None, now: datetime) -> float | None:
    """Seconds since the stored position was refreshed by a GPS fix; None when it never was.

    Never negative: a device clock slightly ahead of ours must not show "-3 seconds".
    """
    if position_at is None:
        return None
    return max(0.0, (_aware(now) - _aware(position_at)).total_seconds())


def is_position_stale(position_at: datetime | None, now: datetime, max_age_s: float) -> bool:
    """True when we KNOW the position is older than `max_age_s`.

    Unknown (never reported, e.g. a seeded demo ambulance) is not stale: there is nothing to warn
    about, and flagging every demo vehicle would only be noise.
    """
    age = position_age_s(position_at, now)
    return age is not None and age > max_age_s


def is_signal_fresh(last_seen_at: datetime | None, now: datetime, max_age_s: float) -> bool:
    """True when the ambulance was heard from within the last `max_age_s` seconds.

    Never heard from (`None`) is NOT fresh: when the check is switched on, an ambulance that has
    never reported cannot be shown to be reachable.
    """
    if last_seen_at is None:
        return False
    return _aware(last_seen_at) >= freshness_cutoff(now, max_age_s)
