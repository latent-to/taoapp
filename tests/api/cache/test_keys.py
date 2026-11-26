"""Cache keys: built from parameters, never from object reprs."""

from datetime import date, datetime, timezone
from decimal import Decimal
from enum import Enum

import pytest
from pydantic import BaseModel

from api.cache import (
    build_key,
)
from api.database import get_clickhouse_client


def _f():
    pass


def test_key_ignores_the_shared_client_and_param_order():
    deps = {"client": get_clickhouse_client}
    one = build_key("p", _f, {"a": 1, "b": "x", "client": object()}, deps)
    two = build_key("p", _f, {"b": "x", "client": object(), "a": 1}, deps)
    assert one == two
    assert len(one) < 100


def test_key_includes_encodable_dependency_values():
    assert build_key("p", _f, {"who": "alice"}, {"who": None}) != build_key(
        "p", _f, {"who": "bob"}, {"who": None}
    )

    class Page(BaseModel):
        number: int

    assert build_key("p", _f, {"page": Page(number=1)}, {"page": None}) != build_key(
        "p", _f, {"page": Page(number=2)}, {"page": None}
    )
    assert build_key("p", _f, {"ids": [1, 2]}, {"ids": None}) != build_key(
        "p", _f, {"ids": [2, 1]}, {"ids": None}
    )


def test_key_rejects_an_unknown_dependency_object_instead_of_sharing_a_key():
    with pytest.raises(TypeError):
        build_key("p", _f, {"page": object()}, {"page": lambda: None})


def test_key_distinguishes_params_and_list_order():
    assert build_key("p", _f, {"a": 1}, {}) != build_key("p", _f, {"a": 2}, {})
    assert build_key("p", _f, {"a": [1, 2]}, {}) != build_key(
        "p", _f, {"a": [2, 1]}, {}
    )
    naive = datetime(2024, 1, 1)
    aware = datetime(2024, 1, 1, tzinfo=timezone.utc)
    assert build_key("p", _f, {"t": naive}, {}) != build_key("p", _f, {"t": aware}, {})
    assert build_key("p", _f, {"t": "2024-01-01"}, {}) != build_key(
        "p", _f, {"t": date(2024, 1, 1)}, {}
    )


def test_key_supports_enums_decimals_and_models():
    class Color(str, Enum):
        red = "red"

    class M(BaseModel):
        a: int

    build_key("p", _f, {"c": Color.red, "d": Decimal("1.5"), "m": M(a=1)}, {})
    assert build_key("p", _f, {"c": Color.red}, {}) == build_key(
        "p", _f, {"c": "red"}, {}
    )


def test_key_rejects_unsupported_param_instead_of_dropping_it():
    with pytest.raises(TypeError):
        build_key("p", _f, {"client": object()}, {})
