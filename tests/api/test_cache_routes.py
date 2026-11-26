"""Guard for every route wrapped by ``@cache``: its parameters must be something
the cache key can represent, and its dependencies must be ones whose value is
safe to leave out of the key. A route that breaks this fails here, in CI,
rather than silently bypassing the cache (or sharing a key) in production."""

import inspect
import types
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import Annotated, Literal, Union, get_args, get_origin

from fastapi.routing import APIRoute
from pydantic import BaseModel

from api.cache.keys import KEY_EXEMPT_PROVIDERS, depends_marker, is_injected_type
from api.main import app

SUPPORTED_SCALARS = (str, int, float, bool, datetime, date, Decimal)


def supported(annotation) -> bool:
    if annotation is inspect.Parameter.empty or annotation is type(None):
        return True
    origin = get_origin(annotation)
    if origin is Annotated:
        return supported(get_args(annotation)[0])
    if origin is Literal:
        return all(
            a is None or isinstance(a, (str, int, bool)) for a in get_args(annotation)
        )
    if origin in (Union, types.UnionType):
        return all(supported(a) for a in get_args(annotation))
    if origin in (list, tuple):
        return all(supported(a) for a in get_args(annotation) if a is not Ellipsis)
    if isinstance(annotation, type):
        return issubclass(annotation, SUPPORTED_SCALARS + (Enum, BaseModel))
    return False


def cached_routes() -> list[APIRoute]:
    return [
        route
        for route in app.routes
        if isinstance(route, APIRoute)
        and getattr(route.endpoint, "__cache_ttl__", None) is not None
    ]


def test_the_guard_actually_finds_the_cached_routes():
    assert len(cached_routes()) >= 70


def test_every_cached_route_has_key_safe_parameters_and_dependencies():
    problems = []
    for route in cached_routes():
        for name, param in inspect.signature(route.endpoint).parameters.items():
            if name.startswith("__cache"):
                continue
            marker = depends_marker(param)
            if marker is not None:
                if marker.dependency not in KEY_EXEMPT_PROVIDERS:
                    problems.append(
                        f"{route.path}: dependency {name!r} "
                        f"({getattr(marker.dependency, '__name__', marker.dependency)}) "
                        "is not exempt from the cache key; confirm its value is "
                        "part of the request's identity and encodable"
                    )
                continue
            if is_injected_type(param.annotation):
                continue
            if not supported(param.annotation):
                problems.append(
                    f"{route.path}: parameter {name!r} has an annotation "
                    f"the cache key cannot represent: {param.annotation!r}"
                )
    assert not problems, "\n".join(problems)


def test_supported_recognises_the_shapes_routes_use():
    from typing import Optional

    assert supported(int)
    assert supported(Optional[datetime])
    assert supported(Annotated[Literal["asc", "desc"], "meta"])
    assert supported(list[str])
    assert not supported(object)
    assert not supported(dict[str, int])
    assert not supported(set)
