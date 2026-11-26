"""Address watches (RFC §8, §14). An address is SS58 here and a 32-byte
public key in the database."""

from __future__ import annotations

import asyncpg
from fastapi import APIRouter, Depends, Request

from notifications import ss58
from notifications.api.deps import (
    Installation,
    get_pool,
    get_settings,
    installation_auth,
    require_network,
)
from notifications.api.errors import ApiError
from notifications.api.models import (
    AddressWatchesResponse,
    AddressWatchResponse,
    PutAddressWatchesRequest,
)

router = APIRouter(prefix="/api/mobile")

WATCH_COLUMNS = (
    "id, address, kind, signatory, is_enabled, copied_from, created_at, updated_at"
)


def parse_address(value: str) -> bytes:
    try:
        return ss58.to_bytes(value)
    except ss58.InvalidAddress:
        raise ApiError(
            422, "invalid_address", f"not an SS58 address: {value[:64]}"
        ) from None


def _watch(row: asyncpg.Record) -> AddressWatchResponse:
    return AddressWatchResponse(
        id=row["id"],
        address=ss58.to_ss58(row["address"]),
        kind=row["kind"],
        signatory=ss58.to_ss58(row["signatory"]) if row["signatory"] else None,
        is_enabled=row["is_enabled"],
        copied_from=ss58.to_ss58(row["copied_from"]) if row["copied_from"] else None,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


async def _list(
    conn: asyncpg.Connection, installation_id, network_id: str
) -> AddressWatchesResponse:
    rows = await conn.fetch(
        f"SELECT {WATCH_COLUMNS} FROM address_watches "
        "WHERE installation_id = $1 AND network_id = $2 "
        "ORDER BY created_at, address, kind",
        installation_id,
        network_id,
    )
    return AddressWatchesResponse(watches=[_watch(r) for r in rows])


@router.get("/address-watches", response_model=AddressWatchesResponse)
async def list_address_watches(
    request: Request, installation: Installation = Depends(installation_auth)
) -> AddressWatchesResponse:
    async with get_pool(request).acquire() as conn:
        network_id = await require_network(conn)
        return await _list(conn, installation.id, network_id)


@router.put("/address-watches", response_model=AddressWatchesResponse)
async def put_address_watches(
    body: PutAddressWatchesRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> AddressWatchesResponse:
    """Replace the installation's set. The phone sends its full set on every
    launch, so the server's copy is put right whatever happened to it.

    A watch that is in both the old and the new set keeps its row and its id
    (a notice refers to the watch by id). A watch the service made itself
    when a coldkey was swapped (``copied_from`` set) is not part of what the
    phone owns: it is kept until the phone sends that address and kind
    itself, which makes it the phone's, or names the address in
    ``drop_copied``."""
    settings = get_settings(request)
    if len(body.watches) > settings.address_watch_limit:
        raise ApiError(
            422,
            "limit_exceeded",
            f"at most {settings.address_watch_limit} address watches",
        )
    addresses: list[bytes] = []
    kinds: list[str] = []
    signatories: list[bytes | None] = []
    enabled: list[bool] = []
    seen: set[tuple[bytes, str]] = set()
    for watch in body.watches:
        address = parse_address(watch.address)
        if (address, watch.kind) in seen:
            raise ApiError(
                422,
                "validation_error",
                f"{watch.address} is listed twice for {watch.kind}",
            )
        seen.add((address, watch.kind))
        if watch.signatory is not None and watch.kind != "multisig":
            raise ApiError(
                422, "validation_error", "signatory is only for a multisig watch"
            )
        addresses.append(address)
        kinds.append(watch.kind)
        signatories.append(
            parse_address(watch.signatory) if watch.signatory is not None else None
        )
        enabled.append(watch.is_enabled)
    drop_copied = [parse_address(a) for a in body.drop_copied]

    async with get_pool(request).acquire() as conn, conn.transaction():
        network_id = await require_network(conn, body.network_id)
        # Two launches of one installation at once: one set wins as a whole.
        alive = await conn.fetchval(
            "SELECT 1 FROM installations WHERE id = $1 FOR NO KEY UPDATE",
            installation.id,
        )
        if alive is None:
            # Deleted (DELETE /devices) between the credential check and here.
            raise ApiError(401, "invalid_credentials")
        await conn.execute(
            "INSERT INTO address_watches "
            "(installation_id, network_id, address, kind, signatory, is_enabled) "
            "SELECT $1, $2, t.address, t.kind, t.signatory, t.is_enabled "
            "FROM unnest($3::bytea[], $4::text[], $5::bytea[], $6::boolean[]) "
            "AS t(address, kind, signatory, is_enabled) "
            "ON CONFLICT (installation_id, network_id, address, kind) DO UPDATE SET "
            "signatory = EXCLUDED.signatory, is_enabled = EXCLUDED.is_enabled, "
            "copied_from = NULL, updated_at = now() "
            "WHERE address_watches.signatory IS DISTINCT FROM EXCLUDED.signatory "
            "OR address_watches.is_enabled IS DISTINCT FROM EXCLUDED.is_enabled "
            "OR address_watches.copied_from IS NOT NULL",
            installation.id,
            network_id,
            addresses,
            kinds,
            signatories,
            enabled,
        )
        await conn.execute(
            "DELETE FROM address_watches WHERE installation_id = $1 AND network_id = $2 "
            "AND copied_from IS NULL AND (address, kind) NOT IN ("
            "SELECT * FROM unnest($3::bytea[], $4::text[]))",
            installation.id,
            network_id,
            addresses,
            kinds,
        )
        if drop_copied:
            await conn.execute(
                "DELETE FROM address_watches WHERE installation_id = $1 "
                "AND network_id = $2 AND copied_from IS NOT NULL "
                "AND address = ANY($3::bytea[])",
                installation.id,
                network_id,
                drop_copied,
            )
        # The limit is per installation (RFC §15.2), so it is on what is
        # saved: the set that was sent and the copies that stay. Raising
        # here undoes the whole PUT.
        saved = await conn.fetchval(
            "SELECT count(*) FROM address_watches WHERE installation_id = $1",
            installation.id,
        )
        if saved > settings.address_watch_limit:
            kept = saved - len(body.watches)
            raise ApiError(
                422,
                "limit_exceeded",
                f"at most {settings.address_watch_limit} address watches; {kept} "
                "copied by the service are kept (see drop_copied)",
            )
        return await _list(conn, installation.id, network_id)
