import asyncio
import hashlib
import json
import os
import re
from contextlib import contextmanager
from typing import Annotated

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from scalecodec.utils.ss58 import ss58_decode

from api import logger
from api.constants import EVENTS_TABLE
from api.database import get_clickhouse_client
from api.db_types import (
    Row,
    SubtensorModule,
    convert_account_id,
    get_events_from_results,
)
from api.routers.gamma.models import (
    CapSet,
    Closed,
    Coverage,
    Deposit,
    Deposits,
    EmissionMinted,
    History,
    HistoryEvent,
    Minted,
    Moved,
    Quote,
    QuoteSource,
    Service,
    Services,
    Slot,
    Snapshot,
    SpenderSet,
    Spent,
    Subnet,
)
from api.utils import normalize_datetime_to_utc

router = APIRouter()

PALLET = "SubtensorModule"
RUNTIME_API = "GammaRuntimeApi"
U64_MAX = (1 << 64) - 1
NETUID_MAX = (1 << 16) - 1
HASH_PATTERN = r"^0x[0-9a-fA-F]{64}$"
CURSOR_PATTERN = re.compile(r"([0-9a-f]{64}):([0-9]{1,20}):([0-9]{1,20}):([0-9]{1,20})")

HashQuery = Annotated[str | None, Query(pattern=HASH_PATTERN)]
NetuidQuery = Annotated[int, Query(ge=0, le=NETUID_MAX)]
OptionalNetuidQuery = Annotated[int | None, Query(ge=0, le=NETUID_MAX)]
AddressQuery = Annotated[str, Query(min_length=48, max_length=66)]
OptionalAddressQuery = Annotated[str | None, Query(min_length=48, max_length=66)]

# GammaSpendSkipped deliberately has no owner on chain.
OWNER_EVENT_NAMES = tuple(
    event.event_name
    for event in (
        SubtensorModule.GammaMinted,
        SubtensorModule.GammaMoved,
        SubtensorModule.GammaDepositClosed,
        SubtensorModule.GammaDepositSpenderSet,
        SubtensorModule.GammaDepositDailySpendCapSet,
        SubtensorModule.GammaSpent,
        SubtensorModule.GammaEmissionMinted,
    )
)


@contextmanager
def _available(source: str):
    try:
        yield
    except HTTPException:
        raise
    except Exception:
        logger.exception("Gamma %s read failed", source)
        raise HTTPException(status_code=503, detail=f"Gamma {source} unavailable")


def _hash(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(HASH_PATTERN, value):
        raise ValueError("Expected a 32-byte hash")
    return value.lower()


def _account(value: str) -> str:
    # Normalize hex and validate the checksum and AccountId width of SS58 inputs.
    address = convert_account_id(value)
    if len(ss58_decode(address, valid_ss58_format=42)) != 64:
        raise ValueError("Expected AccountId32")
    return address


def _address_arg(value: str, name: str) -> str:
    try:
        return _account(value)
    except (IndexError, ValueError):
        raise HTTPException(status_code=400, detail=f"Invalid {name} address") from None


def _amount(value: int) -> str:
    if type(value) is not int or not 0 <= value <= U64_MAX:
        raise ValueError("Expected a u64 amount")
    return str(value)


def _netuid(value: int) -> int:
    if type(value) is not int or not 0 <= value <= NETUID_MAX:
        raise ValueError("Expected a u16 subnet ID")
    return value


def _bool(value: bool) -> bool:
    if type(value) is not bool:
        raise ValueError("Expected a bool from Gamma storage")
    return value


async def _read_snapshot(
    request: Request,
    block_hash: HashQuery = None,
    genesis_hash: HashQuery = None,
) -> tuple[AsyncSubstrateInterface, Snapshot]:
    with _available("chain state"):
        lite = request.state.lite_substrate_client
        rpc = request.state.archive_substrate_client if block_hash else lite
        genesis = _hash(await lite.get_block_hash(0))
        if genesis_hash and genesis_hash.lower() != genesis:
            raise HTTPException(status_code=409, detail="Gamma network mismatch")
        if rpc is not lite and _hash(await rpc.get_block_hash(0)) != genesis:
            raise ValueError("Archive and lite RPC genesis mismatch")

        head = _hash(await rpc.get_chain_finalised_head())
        head_number = await rpc.get_block_number(head)
        if not block_hash or block_hash.lower() == head:
            selected, number = head, head_number
        else:
            selected = block_hash.lower()
            header = (await rpc.rpc_request("chain_getHeader", [selected]))["result"]
            if header is None:
                raise HTTPException(status_code=400, detail="Unknown Gamma block hash")
            number = int(header["number"], 16)
            # Use an uncached lookup: get_block_number on a fork can populate the
            # client's number-to-hash cache and cannot prove canonical membership.
            canonical = (
                (await rpc.rpc_request("chain_getBlockHash", [number]))["result"]
                if 0 <= number <= head_number
                else None
            )
            if canonical is None or _hash(canonical) != selected:
                raise HTTPException(
                    status_code=400, detail="Gamma block is not canonical and finalized"
                )

        network = (await rpc.rpc_request("system_chain", []))["result"]
        if not isinstance(network, str) or not network.strip():
            raise ValueError("Missing network display name")
        return rpc, Snapshot(
            genesis_hash=genesis,
            network=network,
            block_hash=selected,
            block_number=number,
        )


SnapshotDependency = Annotated[
    tuple[AsyncSubstrateInterface, Snapshot], Depends(_read_snapshot)
]


async def _storage_map(
    rpc: AsyncSubstrateInterface, name: str, block_hash: str
) -> dict:
    rows = await rpc.query_map(PALLET, name, block_hash=block_hash)
    # Async iteration fetches every page, each at the same block_hash.
    return {key: value async for key, value in rows}


def _service_url(value: str | bytes | list | tuple) -> str | None:
    if isinstance(value, str):
        # The SCALE decoder represents non-UTF-8 bytes as lowercase hex.
        # A literal in that representation is not a usable URL either.
        return None if re.fullmatch(r"0x(?:[0-9a-f]{2})+", value) else value
    try:
        return bytes(value).decode("utf-8")
    except UnicodeDecodeError:
        return None


@router.get("/services", response_model=Services)
async def get_services(chain: SnapshotDependency) -> Services:
    rpc, snapshot = chain
    block = snapshot.block_hash
    with _available("chain state"):
        async with asyncio.TaskGroup() as group:
            global_flag = group.create_task(
                rpc.query(PALLET, "GammaEnabled", block_hash=block)
            )
            networks = group.create_task(_storage_map(rpc, "NetworksAdded", block))
            subnet_flags = group.create_task(
                _storage_map(rpc, "SubnetGammaEnabled", block)
            )
            registrations = group.create_task(_storage_map(rpc, "Services", block))
        enabled_by_subnet = {
            _netuid(netuid): _bool(enabled)
            for netuid, enabled in subnet_flags.result().items()
        }
        subnets = [
            Subnet(
                netuid=_netuid(netuid),
                subnet_gamma_enabled=enabled_by_subnet.get(netuid, False),
            )
            for netuid, exists in sorted(networks.result().items())
            if _bool(exists)
        ]
        services = sorted(
            (
                Service(
                    netuid=_netuid(netuid),
                    subnet_gamma_enabled=enabled_by_subnet.get(netuid, False),
                    hotkey=_account(hotkey),
                    spender=_account(service["spender"]),
                    url=_service_url(service["url"]),
                )
                for (netuid, hotkey), service in registrations.result().items()
            ),
            key=lambda service: (service.netuid, service.hotkey),
        )
        return Services(
            snapshot=snapshot,
            gamma_enabled=_bool(global_flag.result()),
            subnets=subnets,
            services=services,
        )


def _deposit(info: dict) -> Deposit:
    data = info["deposit"]
    cap = data["daily_spend_cap"]
    return Deposit(
        netuid=_netuid(info["netuid"]),
        hotkey=_account(info["hotkey"]),
        coldkey=_account(data["coldkey"]),
        spender=_account(data["spender"]),
        balance=_amount(data["balance"]),
        daily_spend_cap=_amount(cap["cap"]) if cap is not None else None,
        spendable=_amount(info["spendable"]),
    )


@router.get("/deposits", response_model=Deposits)
async def get_deposits(chain: SnapshotDependency, coldkey: AddressQuery) -> Deposits:
    coldkey = _address_arg(coldkey, "coldkey")
    rpc, snapshot = chain
    with _available("chain state"):
        entries = await rpc.runtime_call(
            RUNTIME_API,
            "get_gamma_deposits_for_coldkey",
            [coldkey],
            block_hash=snapshot.block_hash,
        )
        if not isinstance(entries, (list, tuple)):
            raise ValueError("Expected a vector of Gamma deposits")
        deposits = sorted(
            map(_deposit, entries), key=lambda item: (item.netuid, item.hotkey)
        )
        if any(item.coldkey != coldkey for item in deposits):
            raise ValueError("Runtime returned a deposit for another coldkey")
        return Deposits(snapshot=snapshot, deposits=deposits)


@router.get("/deposit", response_model=Slot)
async def get_deposit(
    chain: SnapshotDependency, netuid: NetuidQuery, hotkey: AddressQuery
) -> Slot:
    hotkey = _address_arg(hotkey, "hotkey")
    rpc, snapshot = chain
    with _available("chain state"):
        value = await rpc.runtime_call(
            RUNTIME_API,
            "get_gamma_deposit",
            [netuid, hotkey],
            block_hash=snapshot.block_hash,
        )
        deposit = _deposit(value) if value is not None else None
        if deposit is not None and (deposit.netuid, deposit.hotkey) != (netuid, hotkey):
            raise ValueError("Runtime returned a different deposit slot")
        return Slot(snapshot=snapshot, deposit=deposit)


@router.get("/quote", response_model=Quote)
async def get_quote(
    chain: SnapshotDependency,
    netuid: NetuidQuery,
    source: QuoteSource,
    amount: Annotated[str, Query(pattern=r"^[1-9][0-9]{0,19}$")],
) -> Quote:
    units = int(amount)
    if units > U64_MAX:
        raise HTTPException(status_code=400, detail="Gamma quote amount exceeds u64")
    rpc, snapshot = chain
    method = "sim_mint_gamma" if source == "tao" else "sim_mint_gamma_with_stake"
    with _available("chain state"):
        result = await rpc.runtime_call(
            RUNTIME_API, method, [netuid, units], block_hash=snapshot.block_hash
        )
        if (
            isinstance(result, dict)
            and result.keys() == {"Err"}
            and result["Err"] is not None
        ):
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "gamma_quote_rejected",
                    "dispatch_error": result["Err"],
                },
            )
        if not isinstance(result, dict) or result.keys() != {"Ok"}:
            raise ValueError("Expected a Gamma runtime quote result")
        alpha, valuation, gamma = result["Ok"]
        return Quote(
            snapshot=snapshot,
            source=source,
            netuid=netuid,
            amount=_amount(units),
            alpha_burned=_amount(alpha),
            valuation_rao=_amount(valuation),
            gamma_out=_amount(gamma),
        )


def _history_event(event) -> HistoryEvent:
    base = {
        "timestamp": normalize_datetime_to_utc(event.timestamp),
        "block": event.block,
        "extrinsic_idx": event.extrinsic_idx,
        "event_idx": event.event_idx,
        "netuid": event.netuid,
        "coldkey": event.coldkey,
    }
    if isinstance(event, SubtensorModule.GammaMoved):
        return Moved(
            **base,
            hotkey=event.origin_hotkey,
            destination_hotkey=event.destination_hotkey,
            gamma_amount=_amount(event.amount),
        )
    base["hotkey"] = event.hotkey
    if isinstance(
        event, (SubtensorModule.GammaMinted, SubtensorModule.GammaEmissionMinted)
    ):
        mint = {
            "spender": event.spender,
            "tao_rao": _amount(event.tao),
            "alpha_burned": _amount(event.alpha),
            "valuation_rao": _amount(event.value),
            "gamma_amount": _amount(event.gamma),
        }
        if isinstance(event, SubtensorModule.GammaEmissionMinted):
            base["netuid"] = event.target
            return EmissionMinted(
                **base,
                **mint,
                source_netuid=event.netuid,
                alpha_sold=_amount(event.alpha_sold),
            )
        return Minted(
            **base,
            **mint,
            daily_spend_cap=_amount(event.daily_spend_cap)
            if event.daily_spend_cap is not None
            else None,
        )
    if isinstance(event, SubtensorModule.GammaDepositClosed):
        return Closed(**base)
    if isinstance(event, SubtensorModule.GammaDepositSpenderSet):
        return SpenderSet(**base, spender=event.spender)
    if isinstance(event, SubtensorModule.GammaDepositDailySpendCapSet):
        return CapSet(
            **base,
            daily_spend_cap=_amount(event.daily_spend_cap)
            if event.daily_spend_cap is not None
            else None,
        )
    if isinstance(event, SubtensorModule.GammaSpent):
        return Spent(
            **base,
            spender=event.spender,
            gamma_amount=_amount(event.amount),
            reference=event.reference,
        )
    raise ValueError("Unexpected Gamma history event")


def _history_scope(
    snapshot: Snapshot, coldkey: str, netuid: int | None, hotkey: str | None
) -> str:
    scope = json.dumps(
        [snapshot.genesis_hash, snapshot.block_hash, coldkey, netuid, hotkey]
    )
    return hashlib.sha256(scope.encode()).hexdigest()


def _parse_cursor(cursor: str, scope: str, snapshot: Snapshot) -> tuple[int, int, int]:
    match = CURSOR_PATTERN.fullmatch(cursor)
    if match and match[1] == scope:
        observed, block, event_idx = map(int, match.groups()[1:])
        if 0 <= block <= observed <= snapshot.block_number and event_idx <= U64_MAX:
            return observed, block, event_idx
    raise HTTPException(status_code=400, detail="Invalid Gamma history cursor")


@router.get("/history", response_model=History)
async def get_history(
    chain: SnapshotDependency,
    coldkey: AddressQuery,
    client: Annotated[AsyncClient, Depends(get_clickhouse_client)],
    netuid: OptionalNetuidQuery = None,
    hotkey: OptionalAddressQuery = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    cursor: Annotated[str | None, Query(max_length=127)] = None,
    block_hash: HashQuery = None,
) -> History:
    _, snapshot = chain
    coldkey = _address_arg(coldkey, "coldkey")
    hotkey = _address_arg(hotkey, "hotkey") if hotkey is not None else None
    scope = _history_scope(snapshot, coldkey, netuid, hotkey)
    if cursor is not None and block_hash is None:
        raise HTTPException(
            status_code=400, detail="Gamma history cursor requires its block_hash"
        )
    continuation = (
        _parse_cursor(cursor, scope, snapshot) if cursor is not None else None
    )

    with _available("history index"):
        if (
            _hash(os.environ.get("GAMMA_EVENT_INDEX_GENESIS_HASH", "").strip())
            != snapshot.genesis_hash
        ):
            raise ValueError("Gamma index and RPC genesis mismatch")

        if continuation is None:
            tip = await client.query(
                f"""
                SELECT block FROM {EVENTS_TABLE}
                WHERE block <= %(block)s
                ORDER BY block DESC
                LIMIT 1
                """,
                parameters={"block": snapshot.block_number},
            )
            if not tip.result_rows:
                return History(
                    snapshot=snapshot,
                    coverage=Coverage(observed_through=None),
                    events=[],
                    next_cursor=None,
                )
            observed = tip.result_rows[0][0]
        else:
            observed = continuation[0]

        conditions = [
            "block <= %(observed)s",
            "module_name = %(module)s",
            "event_name IN %(event_names)s",
            "coldkey = %(coldkey)s",
        ]
        params = {
            "observed": observed,
            "module": PALLET,
            "event_names": OWNER_EVENT_NAMES,
            "coldkey": coldkey,
            "limit": limit + 1,
        }
        if netuid is not None:
            conditions.append(
                "if(event_name = 'GammaEmissionMinted', target_netuid, netuid) = %(netuid)s"
            )
            params["netuid"] = netuid
        if hotkey is not None:
            conditions.append(
                "(hotkey = %(hotkey)s OR (event_name = 'GammaMoved' AND target_hotkey = %(hotkey)s))"
            )
            params["hotkey"] = hotkey
        if continuation is not None:
            conditions.append(
                "(block, event_idx) < (%(before_block)s, %(before_event)s)"
            )
            params["before_block"], params["before_event"] = continuation[1:]
        rows = await client.query(
            f"""
            SELECT DISTINCT {", ".join(Row._fields)}
            FROM {EVENTS_TABLE}
            WHERE {" AND ".join(conditions)}
            ORDER BY block DESC, event_idx DESC
            LIMIT %(limit)s
            """,
            parameters=params,
        )
        indexed = get_events_from_results(rows)
        locations = {(event.block, event.event_idx) for event in indexed}
        if len(locations) != len(indexed):
            raise ValueError("Conflicting indexed Gamma events at one block location")
        events = [_history_event(event) for event in indexed[:limit]]
        next_cursor = None
        if len(indexed) > limit:
            last = events[-1]
            next_cursor = f"{scope}:{observed}:{last.block}:{last.event_idx}"
        return History(
            snapshot=snapshot,
            coverage=Coverage(observed_through=observed),
            events=events,
            next_cursor=next_cursor,
        )
