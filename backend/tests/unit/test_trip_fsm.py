import pytest

from app.domain.enums import AmbulanceStatus as S
from app.domain.trip_fsm import InvalidTransition, assert_transition, can_transition


def test_happy_path():
    """The 9-state lifecycle of the project plan (PMP 3.3 / 7.1)."""
    path = [S.AVAILABLE, S.DISPATCHED, S.EN_ROUTE, S.ON_SCENE, S.TRANSPORTING,
            S.AT_HOSPITAL, S.RETURNING, S.AVAILABLE]
    for a, b in zip(path, path[1:]):
        assert can_transition(a, b), f"{a.value} -> {b.value} should be allowed"


def test_en_route_is_optional():
    """A driver who arrives without pressing "start driving" is still valid."""
    assert can_transition(S.DISPATCHED, S.ON_SCENE)


def test_returning_can_be_redispatched():
    assert can_transition(S.RETURNING, S.DISPATCHED)


def test_dispatch_can_be_cancelled_before_arrival():
    assert can_transition(S.DISPATCHED, S.AVAILABLE)
    assert can_transition(S.EN_ROUTE, S.AVAILABLE)


def test_cannot_skip_states():
    with pytest.raises(InvalidTransition):
        assert_transition(S.AVAILABLE, S.TRANSPORTING)
    assert not can_transition(S.ON_SCENE, S.RETURNING)
    assert not can_transition(S.AVAILABLE, S.EN_ROUTE)
    assert not can_transition(S.EN_ROUTE, S.TRANSPORTING)


def test_cannot_go_backwards():
    assert not can_transition(S.ON_SCENE, S.EN_ROUTE)
    assert not can_transition(S.AT_HOSPITAL, S.TRANSPORTING)
    assert not can_transition(S.TRANSPORTING, S.ON_SCENE)


def test_offline_is_outside_the_trip_fsm():
    """OFFLINE (off duty) must be unreachable from any trip transition."""
    assert not can_transition(S.AVAILABLE, S.OFFLINE)
    assert not can_transition(S.OFFLINE, S.DISPATCHED)
