"""Fixtures for the cache tests: a recording backend and a per-test state reset."""

import time

import pytest

from api.cache import decorator, flight, settings, store
from api.cache import (
    init_cache,
)
from tests.api.cache.helpers import (
    RecordingBackend,
)


@pytest.fixture
def backend():
    previous = store.STATE
    recording = RecordingBackend()
    init_cache(recording, prefix="t")
    yield recording
    store.STATE = previous


@pytest.fixture(autouse=True)
def reset_module_state():
    flight.IN_FLIGHT.clear()
    decorator.BYPASS_WARNED.clear()
    decorator.MUTATED_WARNED.clear()
    store.BACKEND_ERRORS.clear()
    decorator.OVERSIZE_WARNED.clear()
    yield
    settings.monotonic = time.monotonic
    settings.now = time.time
