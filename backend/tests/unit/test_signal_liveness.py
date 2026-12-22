from datetime import datetime, timedelta, timezone

from app.algorithms.liveness import (freshness_cutoff, is_position_stale, is_signal_fresh,
                                     position_age_s)

NOW = datetime(2026, 12, 14, 10, 0, 0, tzinfo=timezone.utc)


def test_recent_signal_is_fresh():
    assert is_signal_fresh(NOW - timedelta(seconds=3), NOW, 90)


def test_signal_just_inside_the_limit_is_fresh():
    assert is_signal_fresh(NOW - timedelta(seconds=80), NOW, 90)


def test_signal_exactly_at_the_limit_is_still_fresh():
    assert is_signal_fresh(NOW - timedelta(seconds=90), NOW, 90)


def test_signal_older_than_the_limit_is_not_fresh():
    assert not is_signal_fresh(NOW - timedelta(seconds=91), NOW, 90)
    assert not is_signal_fresh(NOW - timedelta(minutes=4), NOW, 90)


def test_never_heard_from_is_not_fresh():
    # Seeded demo ambulances have last_seen_at = NULL; with the gate on they must be filtered out.
    assert not is_signal_fresh(None, NOW, 90)


def test_naive_timestamp_is_treated_as_utc():
    naive = (NOW - timedelta(seconds=10)).replace(tzinfo=None)
    assert is_signal_fresh(naive, NOW, 90)


def test_cutoff_is_now_minus_the_window():
    assert freshness_cutoff(NOW, 90) == NOW - timedelta(seconds=90)


def test_a_longer_window_keeps_a_quieter_ambulance_alive():
    quiet = NOW - timedelta(seconds=100)
    assert not is_signal_fresh(quiet, NOW, 90)
    assert is_signal_fresh(quiet, NOW, 120)


# ---- position age: "how old is the stored GPS position?" (display only) ----

def test_position_age_in_seconds():
    assert position_age_s(NOW - timedelta(seconds=240), NOW) == 240


def test_position_age_unknown_when_never_reported():
    assert position_age_s(None, NOW) is None


def test_position_age_is_never_negative():
    # A device clock a little ahead of ours must not produce "-3 seconds".
    assert position_age_s(NOW + timedelta(seconds=3), NOW) == 0


def test_old_position_is_stale():
    assert is_position_stale(NOW - timedelta(minutes=4), NOW, 120)


def test_recent_position_is_not_stale():
    assert not is_position_stale(NOW - timedelta(seconds=30), NOW, 120)
    assert not is_position_stale(NOW - timedelta(seconds=120), NOW, 120)  # exactly at the limit


def test_unknown_position_is_not_flagged_stale():
    # Seeded demo ambulances never reported; flagging them all would be pure noise.
    assert not is_position_stale(None, NOW, 120)
