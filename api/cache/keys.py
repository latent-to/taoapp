"""Cache keys, built from the resolved route parameters (never from object reprs)
so every replica shares one key space."""

import hashlib
import inspect
import json
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import Annotated, Any, Callable, Mapping, Optional, get_args, get_origin

from fastapi import BackgroundTasks, Request, Response
from fastapi import params as fastapi_params
from pydantic import BaseModel

from api.database import get_clickhouse_client

# Dependencies whose value is shared infrastructure, not part of a request's
# identity. Any other dependency value must be encodable into the key.
KEY_EXEMPT_PROVIDERS = frozenset({get_clickhouse_client})


def canonical(value: Any) -> Any:
    """JSON-safe, order-stable form of a route parameter.

    Raises TypeError for anything it cannot represent exactly, so a parameter
    that matters is never silently left out of the key.
    """
    if isinstance(value, Enum):
        return canonical(value.value)
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, datetime):
        return {"__t": "dt", "v": value.isoformat()}
    if isinstance(value, date):
        return {"__t": "d", "v": value.isoformat()}
    if isinstance(value, Decimal):
        return {"__t": "dec", "v": str(value)}
    if isinstance(value, BaseModel):
        return canonical(value.model_dump(mode="json"))
    if isinstance(value, (list, tuple)):
        return [canonical(v) for v in value]
    if isinstance(value, dict):
        return {str(k): canonical(v) for k, v in value.items()}
    raise TypeError(f"cannot build a cache key from {type(value).__name__}")


def depends_marker(param: inspect.Parameter) -> Optional[fastapi_params.Depends]:
    if isinstance(param.default, fastapi_params.Depends):
        return param.default
    if get_origin(param.annotation) is Annotated:
        for meta in get_args(param.annotation)[1:]:
            if isinstance(meta, fastapi_params.Depends):
                return meta
    return None


def is_injected_type(annotation: Any) -> bool:
    return annotation in (Request, Response, BackgroundTasks)


def build_key(
    prefix: str,
    func: Callable[..., Any],
    kwargs: dict[str, Any],
    dependencies: Mapping[str, Optional[Callable]],
) -> str:
    """Cache key for one call. ``dependencies`` maps each Depends parameter name
    to its provider. A dependency's value is part of the key unless its provider
    is exempt (the shared ClickHouse client); a value that cannot be encoded
    raises TypeError, so an unknown dependency never silently shares a key.
    """
    params: dict[str, Any] = {}
    for name, value in kwargs.items():
        if name in dependencies and dependencies[name] in KEY_EXEMPT_PROVIDERS:
            continue
        params[name] = canonical(value)
    raw = json.dumps(
        [f"{func.__module__}.{func.__qualname__}", params],
        sort_keys=True,
        separators=(",", ":"),
    )
    return f"{prefix}:{hashlib.sha256(raw.encode()).hexdigest()}"
