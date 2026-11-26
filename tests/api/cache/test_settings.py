"""Configuration: TTL and entry-size validation, documented statuses."""

import pytest

from api.cache import settings
from api.cache import (
    InMemoryCacheBackend,
    cache,
    init_cache,
)


@pytest.mark.parametrize("ttl", [0, -1, True, 1.5, "60", settings.MAX_TTL_SECONDS + 1])
def test_ttl_is_validated_at_decoration(ttl):
    with pytest.raises(ValueError):
        cache(expire=ttl)


@pytest.mark.parametrize(
    "value,expected",
    [(None, 1_000_000), ("", 1_000_000), ("  ", 1_000_000), ("2000000", 2_000_000)],
)
def test_max_entry_bytes_from_env(monkeypatch, value, expected):
    if value is None:
        monkeypatch.delenv(settings.MAX_ENTRY_BYTES_ENV, raising=False)
    else:
        monkeypatch.setenv(settings.MAX_ENTRY_BYTES_ENV, value)
    assert settings.max_entry_bytes_from_env() == expected


@pytest.mark.parametrize("value", ["abc", "0", "-5", "1.5"])
def test_an_invalid_max_entry_bytes_fails_at_startup(monkeypatch, value):
    monkeypatch.setenv(settings.MAX_ENTRY_BYTES_ENV, value)
    with pytest.raises(ValueError, match=settings.MAX_ENTRY_BYTES_ENV):
        settings.max_entry_bytes_from_env()


def test_init_cache_rejects_a_non_positive_cap():
    with pytest.raises(ValueError):
        init_cache(InMemoryCacheBackend(), max_entry_bytes=0)


def test_the_four_cache_statuses_are_the_documented_ones():
    assert settings.CACHE_STATUSES == ("HIT", "MISS", "BYPASS", "TOO_LARGE")
