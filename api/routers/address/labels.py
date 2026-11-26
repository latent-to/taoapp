"""Published address labels and authenticated suggestions awaiting manual review."""

import unicodedata
from uuid import uuid4

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator

from api.cache import cache
from api.auth import get_authenticated_address, validate_wallet_address
from api.database import get_clickhouse_client
from api.rate_limit import consume_rate_limits, refund_rate_limit

router = APIRouter()


class AddressLabel(BaseModel):
    """One row of serving.account_labels: the best label we have for an address.

    `kind` drives the display (exchange, bridge, system, subnet_owner,
    identity, validator); `source` says where it came from (curated,
    subnet_owner, coldkey_identity, validator_identity). `slug` names a logo
    under frontend/public/other-logos/, `image` is the on-chain identity image
    URL; either may be ''. `netuid` is set for subnet owners, else -1.
    """

    address: str
    label: str
    kind: str = "exchange"
    slug: str = ""
    image: str = ""
    url: str = ""
    source: str = "curated"
    netuid: int = -1


LABEL_COLUMNS = "address, label, kind, slug, image, url, source, netuid"


class LabelSuggestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    address: str
    label: str = Field(min_length=2, max_length=80)
    source_url: HttpUrl = Field(max_length=2048)
    notes: str = Field(default="", max_length=1000)

    @field_validator("address")
    @classmethod
    def valid_address(cls, value: str) -> str:
        if not validate_wallet_address(value):
            raise ValueError("Invalid Bittensor address")
        return value

    @field_validator("label")
    @classmethod
    def single_line_label(cls, value: str) -> str:
        if any(
            unicodedata.category(char) in {"Cc", "Cf", "Zl", "Zp"} for char in value
        ):
            raise ValueError("Label must be a single line of plain text")
        return value


@router.get("/address/labels", response_model=list[AddressLabel])
@cache(expire=300)
async def get_labels(
    addresses: list[str] = Query(..., min_length=1, max_length=100),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    if any(not validate_wallet_address(address) for address in addresses):
        raise HTTPException(422, "Invalid Bittensor address")
    # serving.account_labels is rebuilt whole by its refreshable view, so it
    # holds exactly one row per address and needs no FINAL.
    result = await client.query(
        f"""SELECT {LABEL_COLUMNS} FROM serving.account_labels
        WHERE address IN %(addresses)s AND label != '' ORDER BY address""",
        parameters={"addresses": list(dict.fromkeys(addresses))},
    )
    return list(result.named_results())


@router.get("/address/labels/search", response_model=list[AddressLabel])
@cache(expire=300)
async def search_labels(
    q: str = Query(..., min_length=2, max_length=80),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    q = q.strip()
    if len(q) < 2:
        raise HTTPException(422, "Enter at least two characters")
    # Exact match, then prefix match, then the better-vetted source (curated
    # before subnet owner before self-declared identity).
    result = await client.query(
        f"""SELECT {LABEL_COLUMNS} FROM serving.account_labels
        WHERE label != '' AND (positionCaseInsensitiveUTF8(label, %(q)s) > 0
            OR startsWith(address, %(q)s))
        ORDER BY (positionCaseInsensitiveUTF8(label, %(q)s) = 1
            AND lengthUTF8(label) = lengthUTF8(%(q)s)) DESC,
            positionCaseInsensitiveUTF8(label, %(q)s) = 1 DESC, priority, label, address
        LIMIT 5""",
        parameters={"q": q},
    )
    return list(result.named_results())


@router.post("/address/labels/suggestions", status_code=201)
async def suggest_label(
    data: LabelSuggestion,
    request: Request,
    submitted_by: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    cache = getattr(request.state, "memcached_client", None)
    consumed = await consume_rate_limits(
        cache,
        [("label-suggestions:global", 200), (f"label-suggestions:{submitted_by}", 5)],
        window=3600,
    )
    if consumed is None:
        raise HTTPException(429, "Suggestion limit reached. Please try again later.")
    suggestion_id = uuid4()
    try:
        await client.insert(
            "default.address_label_suggestions",
            [
                [
                    suggestion_id,
                    data.address,
                    data.label,
                    str(data.source_url),
                    data.notes,
                    submitted_by,
                ]
            ],
            column_names=[
                "id",
                "address",
                "label",
                "source_url",
                "notes",
                "submitted_by",
            ],
        )
    except Exception:
        for key, backend in consumed:
            await refund_rate_limit(cache, key, backend)
        raise
    return {"id": str(suggestion_id), "status": "pending"}
