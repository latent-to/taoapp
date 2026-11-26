from __future__ import annotations

import datetime
import functools
import json
import sys
from abc import ABC, abstractmethod
from typing import NamedTuple, Optional, Any, overload, Type, Self, TypedDict

from scalecodec.utils.math import FixedPoint
from scalecodec.utils.ss58 import ss58_encode


def jdump(obj: Any) -> str:
    """
    Jumps an object to JSON str, with space-saving separators
    e.g. '{"Greeting":"Hello","Numbers":[0,2,3,4]}' (len 40)
    vs the default '{"Greeting": "Hello", "Numbers": [0, 2, 3, 4]}' (len 46)
    """
    return json.dumps(obj, separators=(",", ":"))


@functools.singledispatch
def convert_account_id(
    account_id: str | list[list[int]] | tuple[tuple[int, ...]] | None,
) -> str:
    """
    Ensures the account_id is always a SS58-encoded string
    """
    raise TypeError(f"Unknown account_id type: {type(account_id)}: {account_id}")


@convert_account_id.register
def _(account_id: None) -> str:
    return account_id


@convert_account_id.register
@functools.lru_cache(maxsize=10_000)
def _(account_id: str) -> str:
    if account_id.startswith("0x"):
        return ss58_encode(account_id, 42)
    else:
        return account_id


@convert_account_id.register
@functools.lru_cache(maxsize=10_000)
def _(account_id: tuple) -> str:
    return ss58_encode(bytes(account_id[0]), 42)


@convert_account_id.register
def _(account_id: list) -> str:
    return ss58_encode(bytes(account_id[0]), 42)


def normalize_hash(
    hash_: str | list[list[int]] | tuple[tuple[int, ...]] | None,
) -> str | None:
    """
    Ensures the hash is always a '0x'-prepended hex-encoded string
    """
    if hash_ is None:
        return None
    # Treat empty string as missing
    if isinstance(hash_, str) and hash_.strip() == "":
        return None
    if isinstance(hash_, (tuple, list)):
        return f"0x{bytes(hash_[0]).hex()}"
    # At this point, it's a string
    return hash_ if hash_.startswith("0x") else f"0x{hash_}"


def get_events_from_results(results) -> list[Type["Event"]]:
    rows = [Row(*row) for row in results.result_rows]
    classes = []
    this = sys.modules[__name__]
    for row in rows:
        module_class = getattr(this, row.module_name)
        event_cls = getattr(module_class, row.event_name)
        classes.append(event_cls.from_row(row))
    return classes


class Row(NamedTuple):
    """
    NamedTuple that represents a row from the Events table in the database
    """

    timestamp: datetime.datetime  # DateTime
    block: int  # U64
    extrinsic_idx: int  # U16
    event_idx: int  # U64
    module_name: str  # STR
    event_name: str  # STR
    netuid: Optional[int] = None  # U16
    coldkey: Optional[str] = None  # STR
    hotkey: Optional[str] = None  # STR
    proxy_type: Optional[str] = None  # STR
    uid: Optional[int] = None  # U16
    target_idx: Optional[int] = None  # U16
    target_limit: Optional[int] = None  # U64
    target_coldkey: Optional[str] = None  # STR
    target_hotkey: Optional[str] = None  # STR
    target_netuid: Optional[int] = None  # U16
    target_json: Optional[str] = None  # STR
    target_block: Optional[int] = None  # U64
    target_bool: Optional[bool] = None  # BOOL
    tao: Optional[int] = None  # U64
    alpha: Optional[int] = None  # U64
    fee: Optional[int] = None  # U64
    hash_1: Optional[str] = None  # STR
    hash_2: Optional[str] = None  # STR
    hash_3: Optional[str] = None  # STR
    i64_1: Optional[int] = None  # I64
    i64_2: Optional[int] = None  # I64
    i64_3: Optional[int] = None  # I64
    i64_4: Optional[int] = None  # I64
    i64_5: Optional[int] = None  # I64


def row_from_partial(
    *,
    timestamp: datetime.datetime | None = None,
    block: int | None = None,
    extrinsic_idx: int | None = None,
    event_idx: int | None = None,
    module_name: str | None = None,
    event_name: str | None = None,
    netuid: int | None = None,
    coldkey: str | None = None,
    hotkey: str | None = None,
    proxy_type: str | None = None,
    uid: int | None = None,
    target_idx: int | None = None,
    target_limit: int | None = None,
    target_coldkey: str | None = None,
    target_hotkey: str | None = None,
    target_netuid: int | None = None,
    target_json: str | None = None,
    target_block: int | None = None,
    target_bool: bool | None = None,
    tao: int | None = None,
    alpha: int | None = None,
    fee: int | None = None,
    hash_1: str | None = None,
    hash_2: str | None = None,
    hash_3: str | None = None,
    i64_1: int | None = None,
    i64_2: int | None = None,
    i64_3: int | None = None,
    i64_4: int | None = None,
    i64_5: int | None = None,
):
    """
    Factory function to generate a Row object from a partial row query.
    E.g.

    ```sql
    SELECT netuid, target_idx FROM events_table WHERE event_name = 'ValidatorEpochLengthSet';
    ```

    Will give you a list of rows which contain two elements (netuid, target_idx).
    To create the `ValidatorEpochLengthSet` event object from this partial row, simply first generate a Row
    from the partial data, then create the Event from this Row:

    ```python
    for netuid, target_idx in query:
        row = row_from_partial(netuid=netuid, target_idx=target_idx)
        event = ValidatorEpochLengthSet.from_row(row)
    ```
    """
    return Row(
        timestamp=timestamp,
        block=block,
        extrinsic_idx=extrinsic_idx,
        event_idx=event_idx,
        event_name=event_name,
        netuid=netuid,
        coldkey=coldkey,
        hotkey=hotkey,
        proxy_type=proxy_type,
        uid=uid,
        target_idx=target_idx,
        target_limit=target_limit,
        target_coldkey=target_coldkey,
        target_hotkey=target_hotkey,
        target_netuid=target_netuid,
        target_json=target_json,
        target_block=target_block,
        target_bool=target_bool,
        tao=tao,
        alpha=alpha,
        fee=fee,
        hash_1=hash_1,
        hash_2=hash_2,
        hash_3=hash_3,
        i64_1=i64_1,
        i64_2=i64_2,
        i64_3=i64_3,
        i64_4=i64_4,
        i64_5=i64_5,
    )


class EmissionsRow(NamedTuple):
    timestamp: datetime.datetime
    block: int
    netuid: int
    coldkey: str
    hotkey: str
    amount: int


class Event(ABC):
    event_name: str
    timestamp: datetime.datetime
    block: int
    extrinsic_idx: int
    event_idx: int
    module_name: str

    def __init__(
        self,
        timestamp: datetime.datetime,
        block: int,
        extrinsic_idx: int,
        event_idx: int,
    ):
        self.timestamp = timestamp
        self.block = block
        self.extrinsic_idx = extrinsic_idx
        self.event_idx = event_idx

    def as_dict(self):
        d = {
            "event_name": self.event_name,
            "module_name": self.module_name,
            "timestamp": self.timestamp,
            "block": self.block,
            "extrinsic_idx": self.extrinsic_idx,
            "event_idx": self.event_idx,
        }
        _annotations = getattr(self, "__annotations__", {})
        for k in _annotations.keys():
            d[k] = getattr(self, k)
        return d

    @classmethod
    @abstractmethod
    def from_row(cls, row: Row) -> Self: ...

    @classmethod
    @abstractmethod
    def from_event(
        cls,
        timestamp: datetime.datetime,
        block: int,
        extrinsic_idx: int,
        event_idx: int,
        value: Any,
        address: Optional[str],
    ) -> Self: ...

    @abstractmethod
    def to_row(self) -> Row: ...

    @overload
    def _to_row(
        self,
        *,
        timestamp: datetime.datetime = ...,
        block: int = ...,
        extrinsic_idx: int = ...,
        event_idx: int = ...,
        module_name: str = ...,
        event_name: str = ...,
        netuid: Optional[int] = None,
        coldkey: Optional[str] = None,
        hotkey: Optional[str] = None,
        proxy_type: Optional[str] = None,
        uid: Optional[int] = None,
        target_idx: Optional[int] = None,
        target_limit: Optional[int] = None,
        target_coldkey: Optional[str] = None,
        target_hotkey: Optional[str] = None,
        target_netuid: Optional[int] = None,
        target_json: Optional[str] = None,
        target_block: Optional[int] = None,
        target_bool: Optional[bool] = None,
        tao: Optional[int] = None,
        alpha: Optional[int] = None,
        fee: Optional[int] = None,
        hash_1: Optional[str] = None,
        hash_2: Optional[str] = None,
        hash_3: Optional[str] = None,
        i64_1: Optional[int] = None,
        i64_2: Optional[int] = None,
        i64_3: Optional[int] = None,
        i64_4: Optional[int] = None,
        i64_5: Optional[int] = None,
    ) -> Row: ...

    def _to_row(self, **kwargs) -> Row:
        return Row(
            self.timestamp,
            self.block,
            self.extrinsic_idx,
            self.event_idx,
            self.module_name,
            self.event_name,
            **kwargs,
        )


class ModuleMeta(type):
    """Metaclass that injects module_name into nested Event subclasses."""

    def __new__(mcs, name, bases, namespace):
        cls = super().__new__(mcs, name, bases, namespace)
        module_name = namespace.get("module_name")
        if module_name:
            for attr_name, attr_value in namespace.items():
                if isinstance(attr_value, type) and issubclass(attr_value, Event):
                    attr_value.module_name = module_name
        return cls


class System(metaclass=ModuleMeta):
    module_name: str = "System"

    class Remarked(Event):
        event_name = "Remarked"
        sender: str
        hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.sender = convert_account_id(row.coldkey)
            self.hash = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.sender = convert_account_id(value["sender"])
            self.hash = normalize_hash(value["hash"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.sender,
                hash_1=self.hash,
            )

    class ExtrinsicSuccess(Event):
        event_name = "ExtrinsicSuccess"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)

    class ExtrinsicFailed(Event):
        event_name = "ExtrinsicFailed"
        item: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.item = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: Any,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.item = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.item)

    class NewAccount(Event):
        event_name = "NewAccount"
        account: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.account)

    class KilledAccount(Event):
        event_name = "KilledAccount"
        account: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.account)

    class CodeUpdated(Event):
        event_name = "CodeUpdated"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)


class TransactionPayment(metaclass=ModuleMeta):
    module_name = "TransactionPayment"

    class TransactionFeePaid(Event):
        event_name = "TransactionFeePaid"
        who: str
        actual_fee: int
        tip: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.actual_fee = row.fee
            self.tip = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.actual_fee = value["actual_fee"]
            self.tip = value["tip"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                fee=self.actual_fee,
                tao=self.tip,
            )


class SubtensorModule(metaclass=ModuleMeta):
    module_name = "SubtensorModule"

    class SharePoolDenominatorReconciled(Event):
        event_name = "SharePoolDenominatorReconciled"
        hotkey: str
        netuid: int

        class _EventType(TypedDict):
            hotkey: str
            netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = value["hotkey"]
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.netuid,
            )

    class BetaBaselineStamped(Event):
        event_name = "BetaBaselineStamped"
        hotkey: str

        class _EventType(TypedDict):
            hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = value["hotkey"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
            )

    class ActivityCutoffFactorMilliSet(Event):
        event_name = "ActivityCutoffFactorMilliSet"
        netuid: int
        factor_milli: int

        class _EventType(TypedDict):
            netuid: int
            factor_milli: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.factor_milli = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.factor_milli = value["factor_milli"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.factor_milli,
            )

    class MinCollateralSet(Event):
        event_name = "MinCollateralSet"
        netuid: int
        hotkey: str
        min_locked: int

        class _EventType(TypedDict):
            netuid: int
            hotkey: str
            min_locked: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = row.hotkey
            self.min_locked = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = value["hotkey"]
            self.min_locked = value["min_locked"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
                tao=self.min_locked,
            )

    class BasketAlphaWrittenOff(Event):
        event_name = "BasketAlphaWrittenOff"
        netuid: int
        hotkey: str
        alpha: int

        class _EventType(TypedDict):
            netuid: int
            hotkey: str
            alpha: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.alpha = row.alpha
            self.hotkey = row.hotkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = value["hotkey"]
            self.alpha = value["alpha"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid, alpha=self.alpha, hotkey=self.hotkey
            )

    class EpochDeferred(Event):
        event_name = "EpochDeferred"
        netuid: int
        from_block: int
        to_block: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.from_block = row.target_block
            self.to_block = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.from_block = value["from_block"]
            self.to_block = value["to_block"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_block=self.from_block,
                target_limit=self.to_block,
            )

    class CollateralLocked(Event):
        event_name = "CollateralLocked"
        netuid: int
        hotkey: str
        locked: int
        total_locked: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = row.hotkey
            self.locked = row.tao
            self.total_locked = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = value["hotkey"]
            self.locked = value["locked"]
            self.total_locked = value["total_locked"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
                tao=self.locked,
                alpha=self.total_locked,
            )

    class StakeAndHotkeyTransferred(Event):
        event_name = "StakeAndHotkeyTransferred"
        origin_coldkey: str
        destination_coldkey: str
        origin_hotkey: str
        destination_hotkey: str
        origin_netuid: int
        destination_netuid: int
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.origin_coldkey = row.coldkey
            self.destination_coldkey = row.target_coldkey
            self.origin_hotkey = row.hotkey
            self.destination_hotkey = row.target_hotkey
            self.origin_netuid = row.netuid
            self.destination_netuid = row.target_netuid
            self.amount = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.origin_coldkey = value["origin_coldkey"]
            self.destination_coldkey = value["destination_coldkey"]
            self.origin_hotkey = value["origin_hotkey"]
            self.destination_hotkey = value["destination_hotkey"]
            self.origin_netuid = value["origin_netuid"]
            self.destination_netuid = value["destination_netuid"]
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.origin_coldkey,
                target_coldkey=self.destination_coldkey,
                hotkey=self.origin_hotkey,
                target_hotkey=self.destination_hotkey,
                netuid=self.origin_netuid,
                target_netuid=self.destination_netuid,
                alpha=self.amount,
            )

    class MinChildKeyTakePerSubnetSet(Event):
        event_name = "MinChildKeyTakePerSubnetSet"
        netuid: int
        min_take: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.min_take = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.min_take = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_limit=self.min_take,
            )

    class NetworkDissolveCleanupCompleted(Event):
        event_name = "NetworkDissolveCleanupCompleted"
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
            )

    class NetworkRegistrationQueued(Event):
        event_name = "NetworkRegistrationQueued"
        coldkey: str
        hotkey: str
        mechid: int
        identity: Optional[str]
        lock_amount: int
        median_subnet_alpha_price: str
        registration_block: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            self.mechid = row.uid
            self.identity = row.hash_1
            self.lock_amount = row.tao
            self.median_subnet_alpha_price = row.target_json
            self.registration_block = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str | None | dict[str, int]],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = value["coldkey"]
            self.hotkey = value["hotkey"]
            self.mechid = value["mechid"]
            self.identity = jdump(value["identity"])
            self.lock_amount = value["lock_amount"]
            self.median_subnet_alpha_price = jdump(value["median_subnet_alpha_price"])
            self.registration_block = value["registration_block"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                uid=self.mechid,
                tao=self.lock_amount,
                hash_1=self.identity,
                target_json=self.median_subnet_alpha_price,
                target_block=self.registration_block,
            )

    class LockMoved(Event):
        event_name = "LockMoved"
        coldkey: str
        origin_hotkey: str
        destination_hotkey: str
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.netuid = row.netuid
            self.origin_hotkey = row.hotkey
            self.destination_hotkey = row.target_hotkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = value["coldkey"]
            self.origin_hotkey = value["origin_hotkey"]
            self.destination_hotkey = value["destination_hotkey"]
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                netuid=self.netuid,
                hotkey=self.origin_hotkey,
                target_hotkey=self.destination_hotkey,
            )

    class PerpetualLockUpdated(Event):
        event_name = "PerpetualLockUpdated"
        coldkey: str
        netuid: int
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.enabled = row.target_bool
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | bool | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = value["coldkey"]
            self.enabled = value["enabled"]
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey, target_bool=self.enabled, netuid=self.netuid
            )

    class RejectLockedAlphaUpdated(Event):
        event_name = "RejectLockedAlphaUpdated"
        coldkey: str
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | bool | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = value["coldkey"]
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.coldkey, target_bool=self.enabled)

    class StakeLocked(Event):
        event_name = "StakeLocked"
        hotkey: str
        coldkey: str
        amount: int
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.amount = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = value["hotkey"]
            self.netuid = value["netuid"]
            self.amount = value["amount"]
            self.coldkey = value["coldkey"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.netuid,
                alpha=self.amount,
                coldkey=self.coldkey,
            )

    class StakeUnlocked(Event):
        event_name = "StakeUnlocked"
        hotkey: str
        coldkey: str
        amount: int
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.amount = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = value["hotkey"]
            self.netuid = value["netuid"]
            self.amount = value["amount"]
            self.coldkey = value["coldkey"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.netuid,
                alpha=self.amount,
                coldkey=self.coldkey,
            )

    class SubnetOwnerChanged(Event):
        event_name = "SubnetOwnerChanged"
        old_coldkey: str
        new_coldkey: str
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.old_coldkey = row.coldkey
            self.new_coldkey = row.target_coldkey
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.new_coldkey = value["new_coldkey"]
            self.old_coldkey = value["old_coldkey"]
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.old_coldkey,
                target_coldkey=self.new_coldkey,
                netuid=self.netuid,
            )

    class AddStakeBurn(Event):
        event_name = "AddStakeBurn"
        hotkey: str
        netuid: int
        amount: int
        alpha: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.netuid = row.netuid
            self.alpha = row.alpha
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = value["hotkey"]
            self.netuid = value["netuid"]
            self.alpha = value["alpha"]
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.netuid,
                alpha=self.alpha,
                tao=self.amount,
            )

    class AutoParentDelegationEnabledSet(Event):
        event_name = "AutoParentDelegationEnabledSet"
        hotkey: str
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = value["hotkey"]
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                target_bool=self.enabled,
            )

    class VotingPowerTrackingEnabled(Event):
        event_name = "VotingPowerTrackingEnabled"
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
            )

    class TransactionFeePaidWithAlpha(Event):
        event_name = "TransactionFeePaidWithAlpha"
        who: str
        netuid: int
        alpha_fee: int
        tao_amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = row.coldkey
            self.netuid = row.netuid
            self.alpha_fee = row.fee
            self.tao_amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.alpha_fee = value["alpha_fee"]
            self.netuid = value["netuid"]
            self.tao_amount = value["tao_amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                netuid=self.netuid,
                fee=self.alpha_fee,
                tao=self.tao_amount,
            )

    class Sudid(Event):
        event_name = "Sudid"
        value: str  # JSON

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.value = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: str,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.value = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_json=self.value,
            )

    class AlphaRecycled(Event):
        event_name = "AlphaRecycled"
        coldkey: str
        hotkey: str
        amount: int
        netuid: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value[0])
            self.hotkey = convert_account_id(value[1])
            self.amount = value[2]
            self.netuid = value[3]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            self.amount = row.alpha
            self.netuid = row.netuid
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                alpha=self.amount,
                netuid=self.netuid,
            )

    class RootClaimTypeSet(Event):
        event_name = "RootClaimTypeSet"
        coldkey: str
        root_claim_type: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.root_claim_type = row.proxy_type
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.root_claim_type = jdump(value["root_claim_type"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                proxy_type=self.root_claim_type,
                coldkey=self.coldkey,
            )

    class RootClaimed(Event):
        event_name = "RootClaimed"
        coldkey: str
        tao: Optional[int]  # added in spec 441 (Root Reborn); None for older events

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.tao = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.tao = value.get("tao")
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                tao=self.tao,
            )

    class RootWeightsSet(Event):
        event_name = "RootWeightsSet"
        neuron_uid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.neuron_uid = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.neuron_uid = value
            return self

        def to_row(self) -> Row:
            return self._to_row(
                uid=self.neuron_uid,
            )

    class BasketDeposited(Event):
        event_name = "BasketDeposited"
        hotkey: str
        tao: int  # realizable NAV added to the fund by this deposit
        shares: int  # fund shares minted

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.tao = row.tao
            self.shares = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value["hotkey"])
            self.tao = value["tao"]
            self.shares = value["shares"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                tao=self.tao,
                alpha=self.shares,
            )

    class BasketStakedIn(Event):
        event_name = "BasketStakedIn"
        hotkey: str
        coldkey: str
        tao: int  # TAO taken from the staker's balance
        value: int  # realizable NAV added (share mint basis)
        shares: int  # fund shares granted

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.coldkey = row.coldkey
            self.tao = row.tao
            self.value = row.i64_1
            self.shares = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value["hotkey"])
            self.coldkey = convert_account_id(value["coldkey"])
            self.tao = value["tao"]
            self.value = value["value"]
            self.shares = value["shares"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                coldkey=self.coldkey,
                tao=self.tao,
                i64_1=self.value,
                alpha=self.shares,
            )

    class BasketClaimed(Event):
        event_name = "BasketClaimed"
        hotkey: str
        coldkey: str
        tao: int  # TAO realized from this validator's fund and staked to root

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.coldkey = row.coldkey
            self.tao = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value["hotkey"])
            self.coldkey = convert_account_id(value["coldkey"])
            self.tao = value["tao"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                coldkey=self.coldkey,
                tao=self.tao,
            )

    class BasketHoldingConverted(Event):
        event_name = "BasketHoldingConverted"
        hotkey: str
        netuid: int
        tao: int  # TAO moved into the fund's root slot

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.netuid = row.netuid
            self.tao = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value["hotkey"])
            self.netuid = value["netuid"]
            self.tao = value["tao"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.netuid,
                tao=self.tao,
            )

    class BasketSwapped(Event):
        """Validator-directed basket rebalance (swap_basket, subtensor spec 464
        candidate). Root (netuid 0) on either leg is the fund's TAO slot."""

        event_name = "BasketSwapped"
        hotkey: str
        origin_netuid: int
        destination_netuid: int
        alpha_sold: int  # alpha (TAO when origin is root) removed from origin
        tao_mid: int  # TAO through the middle of the swap (turnover budget)
        alpha_bought: int  # alpha (TAO when destination is root) added

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.origin_netuid = row.netuid
            self.destination_netuid = row.target_netuid
            self.alpha_sold = row.alpha
            self.tao_mid = row.tao
            self.alpha_bought = row.i64_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value["hotkey"])
            self.origin_netuid = value["origin_netuid"]
            self.destination_netuid = value["destination_netuid"]
            self.alpha_sold = value["alpha_sold"]
            self.tao_mid = value["tao_mid"]
            self.alpha_bought = value["alpha_bought"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.origin_netuid,
                target_netuid=self.destination_netuid,
                alpha=self.alpha_sold,
                tao=self.tao_mid,
                i64_1=self.alpha_bought,
            )

    class NetworkImmunityPeriodSet(Event):
        event_name = "NetworkImmunityPeriodSet"
        immunity_period: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.immunity_period = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.immunity_period = value
            return self

        def to_row(self) -> Row:
            return self._to_row(target_block=self.immunity_period)

    class SymbolUpdated(Event):
        event_name = "SymbolUpdated"
        netuid: int
        symbol: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.symbol = row.proxy_type
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.symbol = value["symbol"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                proxy_type=self.symbol,
            )

    class SubnetIdentityRemoved(Event):
        event_name = "SubnetIdentityRemoved"
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
            )

    class AutoStakeDestinationSet(Event):
        event_name = "AutoStakeDestinationSet"
        netuid: int
        hotkey: str
        coldkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = row.hotkey
            self.coldkey = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = convert_account_id(value["hotkey"])
            self.coldkey = convert_account_id(value["coldkey"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
                coldkey=self.coldkey,
            )

    class AutoStakeAdded(Event):
        event_name = "AutoStakeAdded"
        netuid: int
        destination: str
        hotkey: str
        owner: str
        incentive: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.destination = row.target_hotkey
            self.hotkey = row.hotkey
            self.owner = row.coldkey
            self.incentive = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.destination = convert_account_id(value["destination"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.owner = convert_account_id(value["owner"])
            self.incentive = value["incentive"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_hotkey=self.destination,
                hotkey=self.hotkey,
                coldkey=self.owner,
                alpha=self.incentive,
            )

    class IncentiveAlphaEmittedToMiners(Event):
        event_name = "IncentiveAlphaEmittedToMiners"
        netuid: int
        emissions: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.emissions = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | list[int]],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.emissions = jdump(value["emissions"])
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_json=self.emissions)

    class TimelockedWeightsRevealed(Event):
        event_name = "TimelockedWeightsRevealed"
        netuid: int
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.who = convert_account_id(row.hotkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.who = convert_account_id(value[1])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.who,
                netuid=self.netuid,
            )

    class TimelockedWeightsCommitted(Event):
        event_name = "TimelockedWeightsCommitted"
        who: str
        netuid: int
        commit_hash: str
        lock_end: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.hotkey)
            self.netuid = row.netuid
            self.commit_hash = normalize_hash(row.hash_1)
            self.lock_end = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, int, str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value[0])
            self.netuid = value[1]
            self.commit_hash = normalize_hash(value[2])
            self.lock_end = value[3]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.who,
                netuid=self.netuid,
                hash_1=self.commit_hash,
                target_block=self.lock_end,
            )

    class BondsResetOnSet(Event):
        event_name = "BondsResetOnSet"
        netuid: int
        bonds_reset: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.bonds_reset = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.bonds_reset = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_bool=self.bonds_reset,
            )

    class ColdkeySwapScheduleDurationSet(Event):
        event_name = "ColdkeySwapScheduleDurationSet"
        target_block: int
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.target_block = row.target_block
            self.address = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.target_block = value
            self.address = convert_account_id(address)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_block=self.target_block,
                coldkey=self.address,
            )

    class NetworkRateLimitSet(Event):
        event_name = "NetworkRateLimitSet"
        limit: int
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.limit = row.target_limit
            self.address = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.limit = value
            self.address = convert_account_id(address)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_limit=self.limit, coldkey=self.address)

    class HotkeySwappedOnSubnet(Event):
        event_name = "HotkeySwappedOnSubnet"
        coldkey: str
        old_hotkey: str
        new_hotkey: str
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.old_hotkey = convert_account_id(row.hotkey)
            self.new_hotkey = convert_account_id(row.target_hotkey)
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.old_hotkey = convert_account_id(value["old_hotkey"])
            self.new_hotkey = convert_account_id(value["new_hotkey"])
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.old_hotkey,
                netuid=self.netuid,
                target_hotkey=self.new_hotkey,
            )

    class SubnetOwnerHotkeySet(Event):
        event_name = "SubnetOwnerHotkeySet"
        netuid: int
        coldkey: str
        hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.hotkey = value[1]
            self.coldkey = address
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid, coldkey=self.coldkey, hotkey=self.hotkey
            )

    class EvmKeyAssociated(Event):
        event_name = "EvmKeyAssociated"
        netuid: int
        hotkey: str
        evm_key: str
        block_associated: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = convert_account_id(row.hotkey)
            self.evm_key = normalize_hash(row.hash_1)
            self.block_associated = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = convert_account_id(value["hotkey"])
            self.evm_key = normalize_hash(value["evm_key"])
            self.block_associated = value["block_associated"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
                hash_1=self.evm_key,
                target_block=self.block_associated,
            )

    class AlphaBurned(Event):
        event_name = "AlphaBurned"
        coldkey: str
        hotkey: str
        actual_alpha_decrease: int
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.actual_alpha_decrease = row.alpha
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value[0])
            self.hotkey = convert_account_id(value[1])
            self.actual_alpha_decrease = value[2]
            self.netuid = value[3]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                alpha=self.actual_alpha_decrease,
            )

    class CommitRevealEnabled(Event):
        event_name = "CommitRevealEnabled"
        netuid: int
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.enabled = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_bool=self.enabled)

    class FirstEmissionBlockNumberSet(Event):
        event_name = "FirstEmissionBlockNumberSet"
        netuid: int
        next_block_number: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.next_block_number = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.next_block_number = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_block=self.next_block_number)

    class CommitRevealPeriodsSet(Event):
        event_name = "CommitRevealPeriodsSet"
        netuid: int
        reveal_period: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.reveal_period = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.reveal_period = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_block=self.reveal_period)

    class CRV3WeightsRevealed(Event):
        event_name = "CRV3WeightsRevealed"
        netuid: int
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.who = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.who = convert_account_id(value[1])
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, coldkey=self.who)

    class BondsPenaltySet(Event):
        event_name = "BondsPenaltySet"
        netuid: int
        penalty: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.penalty = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.penalty = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_limit=self.penalty)

    class SubnetIdentitySet(Event):
        event_name = "SubnetIdentitySet"
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid)

    class TransferToggle(Event):
        event_name = "TransferToggle"
        netuid: int
        toggle: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.toggle = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.toggle = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_bool=self.toggle)

    class SenateAdjusted(Event):
        event_name = "SenateAdjusted"
        old_member: str
        new_member: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.old_member = convert_account_id(row.coldkey)
            self.new_member = convert_account_id(row.target_coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[Optional[str], str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.old_member = convert_account_id(value["old_member"])
            self.new_member = convert_account_id(value["new_member"])
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.old_member, target_coldkey=self.new_member)

    class ChainIdentitySet(Event):
        event_name = "ChainIdentitySet"
        coldkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: str,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.coldkey)

    class StakeThresholdSet(Event):
        event_name = "StakeThresholdSet"
        min_stake: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.min_stake = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.min_stake = value
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.min_stake)

    class CRV3WeightsCommitted(Event):
        event_name = "CRV3WeightsCommitted"
        who: str
        netuid: int
        commit_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.netuid = row.netuid
            self.commit_hash = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value[0])
            self.netuid = value[1]
            self.commit_hash = normalize_hash(value[2])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                netuid=self.netuid,
                hash_1=self.commit_hash,
            )

    class SetChildrenScheduled(Event):
        event_name = "SetChildrenScheduled"
        hotkey: str
        netuid: int
        cooldown_block: int
        children: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = convert_account_id(row.hotkey)
            self.netuid = row.netuid
            self.cooldown_block = row.target_block
            self.children = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, int, int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value[0])
            self.netuid = value[1]
            self.cooldown_block = value[2]
            self.children = jdump(value[3])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.netuid,
                target_block=self.cooldown_block,
                target_json=self.children,
            )

    class WeightsCommitted(Event):
        event_name = "WeightsCommitted"
        who: str
        netuid: int
        commit_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.netuid = row.netuid
            self.commit_hash = normalize_hash(row.hash_1)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value[0])
            self.netuid = value[1]
            self.commit_hash = normalize_hash(value[2])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who, netuid=self.netuid, hash_1=self.commit_hash
            )

    class WeightsRevealed(Event):
        event_name = "WeightsRevealed"
        who: str
        netuid: int
        provided_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.netuid = row.netuid
            self.provided_hash = normalize_hash(row.hash_1)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value[0])
            self.netuid = value[1]
            self.provided_hash = normalize_hash(value[2])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who, netuid=self.netuid, hash_1=self.provided_hash
            )

    class KappaSet(Event):
        event_name = "KappaSet"
        netuid: int
        kappa: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.kappa = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.kappa = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, uid=self.kappa)

    class ColdkeySwapped(Event):
        event_name = "ColdkeySwapped"
        old_coldkey: str
        new_coldkey: str
        swap_cost: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.old_coldkey = convert_account_id(row.coldkey)
            self.new_coldkey = convert_account_id(row.target_coldkey)
            self.swap_cost = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.old_coldkey = convert_account_id(value["old_coldkey"])
            self.new_coldkey = convert_account_id(value["new_coldkey"])
            self.swap_cost = value.get("swap_cost")
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.old_coldkey,
                target_coldkey=self.new_coldkey,
                tao=self.swap_cost,
            )

    class ColdkeySwapDisputed(Event):
        event_name = "ColdkeySwapDisputed"
        coldkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
            )

    class ColdkeySwapCleared(Event):
        event_name = "ColdkeySwapCleared"
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
            )

    class ColdkeySwapAnnounced(Event):
        event_name = "ColdkeySwapAnnounced"
        who: str
        new_coldkey_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = row.coldkey
            self.new_coldkey_hash = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.new_coldkey_hash = value["new_coldkey_hash"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                hash_1=self.new_coldkey_hash,
            )

    class ChildKeyTakeSet(Event):
        event_name = "ChildKeyTakeSet"
        hotkey: str
        take: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = convert_account_id(row.hotkey)
            self.take = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value[0])
            self.take = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(hotkey=self.hotkey, tao=self.take)

    class DissolveNetworkScheduled(Event):
        event_name = "DissolveNetworkScheduled"
        account: str
        netuid: int
        execution_block: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = convert_account_id(row.coldkey)
            self.netuid = row.netuid
            self.execution_block = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.netuid = value["netuid"]
            self.execution_block = value["execution_block"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.account,
                netuid=self.netuid,
                target_block=self.execution_block,
            )

    class SetChildren(Event):
        event_name = "SetChildren"
        hotkey: str
        netuid: int
        children: str
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = convert_account_id(row.hotkey)
            self.netuid = row.netuid
            self.children = row.target_json
            self.address = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, int, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value[0])
            self.netuid = value[1]
            self.children = jdump(value[2])
            self.address = convert_account_id(address)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                netuid=self.netuid,
                target_json=self.children,
                coldkey=self.address,
            )

    class BondsMovingAverageSet(Event):
        event_name = "BondsMovingAverageSet"
        netuid: int
        bonds_moving_avg: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.bonds_moving_avg = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.bonds_moving_avg = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.bonds_moving_avg,
            )

    class ArbitrationPeriodExtended(Event):
        event_name = "ArbitrationPeriodExtended"
        coldkey: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: None,
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.coldkey)

    class ColdkeySwapScheduled(Event):
        event_name = "ColdkeySwapScheduled"
        old_coldkey: str
        new_coldkey: str
        arbitration_block: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.old_coldkey = convert_account_id(row.coldkey)
            self.new_coldkey = convert_account_id(row.target_coldkey)
            self.arbitration_block = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.old_coldkey = convert_account_id(value["old_coldkey"])
            self.new_coldkey = convert_account_id(value["new_coldkey"])
            self.arbitration_block = value.get(
                "arbitration_block", value.get("execution_block")
            )
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.old_coldkey,
                target_coldkey=self.new_coldkey,
                target_block=self.arbitration_block,
            )

    class AllBalanceUnstakedAndTransferredToNewColdkey(Event):
        event_name = "AllBalanceUnstakedAndTransferredToNewColdkey"
        current_coldkey: str
        new_coldkey: str
        total_balance: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: str,
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.current_coldkey = convert_account_id(value["current_coldkey"])
            self.new_coldkey = convert_account_id(value["new_coldkey"])
            self.total_balance = value["total_balance"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.current_coldkey = row.coldkey
            self.new_coldkey = row.target_coldkey
            self.total_balance = row.tao
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.current_coldkey,
                target_coldkey=self.new_coldkey,
                tao=self.total_balance,
            )

    class TakeDecreased(Event):
        event_name = "TakeDecreased"
        coldkey: str
        hotkey: str
        take: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.take = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value[0])
            self.hotkey = convert_account_id(value[1])
            self.take = value[2]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                uid=self.take,
            )

    class TakeIncreased(TakeDecreased):
        event_name = "TakeIncreased"

    class WeightsMinStake(Event):
        event_name = "WeightsMinStake"
        weights: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.weights = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.weights = value
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.weights)

    class PowRegistrationAllowed(Event):
        event_name = "PowRegistrationAllowed"
        netuid: int
        registration_allowed: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.registration_allowed = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.registration_allowed = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_bool=self.registration_allowed, netuid=self.netuid
            )

    class HotkeySwapped(Event):
        event_name = "HotkeySwapped"
        coldkey: str
        old_hotkey: str
        new_hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.old_hotkey = convert_account_id(row.hotkey)
            self.new_hotkey = convert_account_id(row.target_hotkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.old_hotkey = convert_account_id(value["old_hotkey"])
            self.new_hotkey = convert_account_id(value["new_hotkey"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.old_hotkey,
                target_hotkey=self.new_hotkey,
            )

    class RAORecycledForRegistrationSet(Event):
        event_name = "RAORecycledForRegistrationSet"
        netuid: int
        rao_recycled: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.rao_recycled = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.rao_recycled = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.rao_recycled, netuid=self.netuid)

    class NetworkMinLockCostSet(Event):
        event_name = "NetworkMinLockCostSet"
        net_min_lock_cost: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.net_min_lock_cost = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.net_min_lock_cost = value
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.net_min_lock_cost)

    class NetworkLockCostReductionIntervalSet(Event):
        event_name = "NetworkLockCostReductionIntervalSet"
        interval: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.interval = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.interval = value
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_block=self.interval,
            )

    class TempoSet(Event):
        event_name = "TempoSet"
        netuid: int
        tempo: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.tempo = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.tempo = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.tempo,
            )

    class SubnetLimitSet(Event):
        event_name = "SubnetLimitSet"
        limit: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.limit = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.limit = value
            return self

        def to_row(self) -> Row:
            return self._to_row(target_limit=self.limit)

    class MaxRegistrationsPerBlockSet(Event):
        event_name = "MaxRegistrationsPerBlockSet"
        netuid: int
        max_registrations: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.max_registrations = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.max_registrations = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_idx=self.max_registrations)

    class AdjustmentAlphaSet(Event):
        event_name = "AdjustmentAlphaSet"
        netuid: int
        adjustment_alpha: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.adjustment_alpha = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.adjustment_alpha = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, alpha=self.adjustment_alpha)

    class MinDifficultySet(Event):
        event_name = "MinDifficultySet"
        netuid: int
        difficulty: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.difficulty = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.difficulty = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.difficulty,
            )

    class MaxDifficultySet(Event):
        event_name = "MaxDifficultySet"
        netuid: int
        difficulty: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.difficulty = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.difficulty = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, tao=self.difficulty)

    class SenateRequiredStakePercentSet(Event):
        event_name = "SenateRequiredStakePercentSet"
        required_percent: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.required_percent = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.required_percent = value
            return self

        def to_row(self) -> Row:
            return self._to_row(target_limit=self.required_percent)

    class WeightsSet(Event):
        event_name = "WeightsSet"
        netuid: int
        neuron_uid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.neuron_uid = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.neuron_uid = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.neuron_uid,
            )

    class DelegateAdded(Event):
        event_name = "DelegateAdded"
        coldkey: str
        hotkey: str
        take_rate: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.take_rate = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value[0])
            self.hotkey = convert_account_id(value[1])
            self.take_rate = value[2]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                target_idx=self.take_rate,
            )

    class WeightsVersionKeySet(Event):
        event_name = "WeightsVersionKeySet"
        netuid: int
        version: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.version = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.version = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_limit=self.version)

    class WeightsSetRateLimitSet(Event):
        event_name = "WeightsSetRateLimitSet"
        netuid: int
        rate_limit: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.rate_limit = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.rate_limit = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.rate_limit,
            )

    class MinAllowedWeightSet(Event):
        event_name = "MinAllowedWeightSet"
        netuid: int
        min_allowed_weights: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.min_allowed_weights = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.min_allowed_weights = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.min_allowed_weights,
            )

    class MaxWeightLimitSet(Event):
        event_name = "MaxWeightLimitSet"
        netuid: int
        max_weight_limit: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.max_weight_limit = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.max_weight_limit = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_idx=self.max_weight_limit,
            )

    class ValidatorEpochLengthSet(Event):
        event_name = "ValidatorEpochLengthSet"
        netuid: int
        epoch_length: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.epoch_length = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.epoch_length = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_idx=self.epoch_length,
            )

    class ServingRateLimitSet(Event):
        event_name = "ServingRateLimitSet"
        netuid: int
        serving_rate_limit: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.serving_rate_limit = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.serving_rate_limit = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.serving_rate_limit,
            )

    class DifficultySet(Event):
        event_name = "DifficultySet"
        netuid: int
        difficulty: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.difficulty = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid, self.difficulty = value
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.difficulty,
            )

    class BurnSet(Event):
        event_name = "BurnSet"
        netuid: int
        idk: int  # unclear purpose

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.idk = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.idk = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.idk,
            )

    class MaxBurnSet(Event):
        event_name = "MaxBurnSet"
        netuid: int
        max_burn: int
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.max_burn = row.tao
            self.address = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.max_burn = value[1]
            self.address = convert_account_id(address)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid, tao=self.max_burn, coldkey=self.address
            )

    class MinBurnSet(Event):
        event_name = "MinBurnSet"
        netuid: int
        min_burn: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.min_burn = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.min_burn = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                tao=self.min_burn,
            )

    class NeuronRegistered(Event):
        event_name = "NeuronRegistered"
        netuid: int
        neuron_uid: int
        hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.neuron_uid = row.uid
            self.hotkey = convert_account_id(row.hotkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.neuron_uid = value[1]
            self.hotkey = convert_account_id(value[2])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.neuron_uid,
                hotkey=self.hotkey,
            )

    class StakeAdded(Event):
        event_name = "StakeAdded"
        coldkey: str
        hotkey: str
        tao: int
        alpha: int
        netuid: int
        fee: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.tao = row.tao
            self.alpha = row.alpha
            self.netuid = row.netuid
            self.fee = row.fee
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int, int, int, int]
            | tuple[str, str, int, int, int]
            | tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            if len(value) == 6:
                self.coldkey = convert_account_id(value[0])
                self.hotkey = convert_account_id(value[1])
                self.tao = value[2]
                self.alpha = value[3]
                self.netuid = value[4]
                self.fee = value[5]
            elif len(value) == 5:
                self.coldkey = convert_account_id(value[0])
                self.hotkey = convert_account_id(value[1])
                self.tao = value[2]
                self.alpha = value[3]
                self.fee = None
                self.netuid = value[4]
            elif len(value) == 2:
                self.coldkey = convert_account_id(address)
                self.hotkey = convert_account_id(value[0])
                self.tao = value[1]
                self.alpha = None
                self.netuid = 0  # pre-dTAO all stakes were to root
                self.fee = None
            else:
                raise ValueError(
                    f"Incorrect length of events ({len(value)}) for any known StakeAdded events."
                )

            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                tao=self.tao,
                alpha=self.alpha,
                netuid=self.netuid,
                fee=self.fee,
            )

    class StakeRemoved(Event):
        event_name = "StakeRemoved"
        coldkey: str
        hotkey: str
        amount: int
        alpha: int
        netuid: int
        fee: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.amount = row.tao
            self.alpha = row.alpha
            self.netuid = row.netuid
            self.fee = row.fee
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int, int, int, int]
            | tuple[str, str, int, int, int]
            | tuple[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            if len(value) == 6:
                self.coldkey = convert_account_id(value[0])
                self.hotkey = convert_account_id(value[1])
                self.amount = value[2]
                self.alpha = value[3]
                self.netuid = value[4]
                self.fee = value[5]
            elif len(value) == 5:
                self.coldkey = convert_account_id(value[0])
                self.hotkey = convert_account_id(value[1])
                self.amount = value[2]
                self.alpha = value[3]
                self.netuid = value[4]
                self.fee = None
            elif len(value) == 2:
                self.coldkey = convert_account_id(address)
                self.hotkey = convert_account_id(value[0])
                self.amount = value[1]
                self.alpha = None
                self.netuid = 0
                self.fee = None
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                tao=self.amount,
                alpha=self.alpha,
                netuid=self.netuid,
                fee=self.fee,
            )

    class StakeSwapped(Event):
        event_name = "StakeSwapped"
        coldkey: str
        hotkey: str
        origin_netuid: int
        destination_netuid: int
        tao_moved: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.origin_netuid = row.netuid
            self.destination_netuid = row.target_netuid
            self.tao_moved = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int, int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value[0])
            self.hotkey = convert_account_id(value[1])
            self.origin_netuid = value[2]
            self.destination_netuid = value[3]
            self.tao_moved = value[4]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.origin_netuid,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                target_netuid=self.destination_netuid,
                tao=self.tao_moved,
            )

    class StakeMoved(Event):
        event_name = "StakeMoved"
        coldkey: str
        origin_hotkey: str
        origin_netuid: int
        destination_hotkey: str
        destination_netuid: int
        tao_moved: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.origin_hotkey = convert_account_id(row.hotkey)
            self.origin_netuid = row.netuid
            self.destination_hotkey = convert_account_id(row.target_hotkey)
            self.destination_netuid = row.target_netuid
            self.tao_moved = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, int, str, int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value[0])
            self.origin_hotkey = convert_account_id(value[1])
            self.origin_netuid = value[2]
            self.destination_hotkey = convert_account_id(value[3])
            self.destination_netuid = value[4]
            self.tao_moved = value[5]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.origin_hotkey,
                netuid=self.origin_netuid,
                target_hotkey=self.destination_hotkey,
                target_netuid=self.destination_netuid,
                tao=self.tao_moved,
            )

    class StakeTransferred(Event):
        event_name = "StakeTransferred"
        coldkey: str
        destination_coldkey: str
        hotkey: str
        origin_netuid: int
        destination_netuid: int
        tao_moved: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.destination_coldkey = convert_account_id(row.target_coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.origin_netuid = row.netuid
            self.destination_netuid = row.target_netuid
            self.tao_moved = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[str, str, str, int, int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value[0])
            self.destination_coldkey = convert_account_id(value[1])
            self.hotkey = convert_account_id(value[2])
            self.origin_netuid = value[3]
            self.destination_netuid = value[4]
            self.tao_moved = value[5]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                target_coldkey=self.destination_coldkey,
                hotkey=self.hotkey,
                netuid=self.origin_netuid,
                target_netuid=self.destination_netuid,
                tao=self.tao_moved,
            )

    class PrometheusServed(Event):
        event_name = "PrometheusServed"
        netuid: int
        hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = convert_account_id(row.hotkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.hotkey = convert_account_id(value[1])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
            )

    class AxonServed(Event):
        event_name = "AxonServed"
        netuid: int
        hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = convert_account_id(row.hotkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.hotkey = convert_account_id(value[1])
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, hotkey=self.hotkey)

    class EmissionValuesSet(Event):
        event_name = "EmissionValuesSet"
        item: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.item = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.item = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.item)

    class ActivityCutoffSet(Event):
        event_name = "ActivityCutoffSet"
        netuid: int
        activity_cutoff: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.activity_cutoff = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.activity_cutoff = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, uid=self.activity_cutoff)

    class TxRateLimitSet(Event):
        event_name = "TxRateLimitSet"
        tx_rate_limit: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.tx_rate_limit = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.tx_rate_limit = value
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_limit=self.tx_rate_limit,
            )

    class ValidatorExcludeQuantileSet(Event):
        event_name = "ValidatorExcludeQuantileSet"
        netuid: int
        item: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.item = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.item = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_limit=self.item)

    class NetworkAdded(Event):
        event_name = "NetworkAdded"
        netuid: int
        mechid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.mechid = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid, self.mechid = value
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.mechid,
            )

    class MaxAllowedUidsSet(Event):
        event_name = "MaxAllowedUidsSet"
        netuid: int
        max_allowed: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.max_allowed = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.max_allowed = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.max_allowed,
            )

    class ValidatorBatchSizeSet(Event):
        event_name = "ValidatorBatchSizeSet"
        first: int
        second: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.first = row.i64_1
            self.second = row.i64_2
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.first = value[0]
            self.second = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(i64_1=self.first, i64_2=self.second)

    class MaxAllowedValidatorsSet(Event):
        event_name = "MaxAllowedValidatorsSet"
        netuid: int
        max_allowed_validators: int
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.max_allowed_validators = row.uid
            self.address = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.max_allowed_validators = value[1]
            self.address = convert_account_id(address)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.max_allowed_validators,
                coldkey=self.address,
            )

    class RegistrationPerIntervalSet(Event):
        event_name = "RegistrationPerIntervalSet"
        netuid: int
        target_registrations_per_interval: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.target_registrations_per_interval = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.target_registrations_per_interval = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                uid=self.target_registrations_per_interval,
            )

    class AdjustmentIntervalSet(Event):
        event_name = "AdjustmentIntervalSet"
        netuid: int
        interval: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.interval = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.interval = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, uid=self.interval)

    class ImmunityPeriodSet(Event):
        event_name = "ImmunityPeriodSet"
        netuid: int
        immunity_period: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.immunity_period = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.immunity_period = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_idx=self.immunity_period)

    class NetworkRemoved(Event):
        event_name = "NetworkRemoved"
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int | list[int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0] if isinstance(value, list) else value
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid)

    class RegistrationAllowed(Event):
        event_name = "RegistrationAllowed"
        netuid: int
        registration_allowed: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.registration_allowed = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: tuple[int, bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.registration_allowed = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_bool=self.registration_allowed,
            )

    class BasketClaimDustSkipped(Event):
        """Fund rows a root claim did not sell because the claimant's slice was
        below the dust thresholds (spec 468). The slices stay in the fund."""

        event_name = "BasketClaimDustSkipped"
        hotkey: str
        coldkey: str
        rows: int  # fund rows the claim did not sell
        forfeited_tao_est: int  # estimated TAO value of the skipped slices

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hotkey = row.hotkey
            self.coldkey = row.coldkey
            self.rows = row.target_limit
            self.forfeited_tao_est = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hotkey = convert_account_id(value["hotkey"])
            self.coldkey = convert_account_id(value["coldkey"])
            self.rows = value["rows"]
            self.forfeited_tao_est = value["forfeited_tao_est"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hotkey=self.hotkey,
                coldkey=self.coldkey,
                target_limit=self.rows,
                tao=self.forfeited_tao_est,
            )

    class EpochConsensusSet(Event):
        """Tuple variant `EpochConsensusSet(NetUid, EpochConsensus)`; the enum
        decodes to its variant name (`Yuma` or `Null`)."""

        event_name = "EpochConsensusSet"
        netuid: int
        consensus: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.consensus = row.proxy_type
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: list[int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value[0]
            self.consensus = value[1]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, proxy_type=self.consensus)

    class NullUidsPruningProgress(Event):
        event_name = "NullUidsPruningProgress"
        netuid: int
        target: int  # owner's final UID capacity target
        remaining: int  # registered UIDs after this step
        removed: int  # UIDs deregistered in this step
        cleared_commits: int  # pending commits cancelled in this step

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.target = row.target_idx
            self.remaining = row.i64_1
            self.removed = row.i64_2
            self.cleared_commits = row.i64_3
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.target = value["target"]
            self.remaining = value["remaining"]
            self.removed = value["removed"]
            self.cleared_commits = value["cleared_commits"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_idx=self.target,
                i64_1=self.remaining,
                i64_2=self.removed,
                i64_3=self.cleared_commits,
            )

    class RejectStakingHotkeyGrowthUpdated(Event):
        """Coldkey opted in or out of third-party staking-list growth (spec 479)."""

        event_name = "RejectStakingHotkeyGrowthUpdated"
        coldkey: str
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.coldkey, target_bool=self.enabled)

    class HotkeySwapStakeRetained(Event):
        """A single-subnet hotkey swap left this delegator's stake on the old
        hotkey because its staking list could not grow (spec 479)."""

        event_name = "HotkeySwapStakeRetained"
        coldkey: str
        old_hotkey: str
        new_hotkey: str
        netuid: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = row.coldkey
            self.old_hotkey = row.hotkey
            self.new_hotkey = row.target_hotkey
            self.netuid = row.netuid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.old_hotkey = convert_account_id(value["old_hotkey"])
            self.new_hotkey = convert_account_id(value["new_hotkey"])
            self.netuid = value["netuid"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.old_hotkey,
                target_hotkey=self.new_hotkey,
                netuid=self.netuid,
            )

    class SubnetEmissionWeightsSet(Event):
        """Full post-merge emission vector `[burn, recycle, owner, validator,
        miner]` in `u64::MAX` parts (spec 481, Etao). Kept as JSON: the miner
        slot is routinely above 2**63 and would overflow the i64 columns."""

        event_name = "SubnetEmissionWeightsSet"
        netuid: int
        weights: str  # JSON list of five u64 parts

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.weights = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | list[int]],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.weights = jdump(value["weights"])
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_json=self.weights)

    class ColdkeySwapReset(Event):
        """A coldkey swap has been reset."""

        event_name = "ColdkeySwapReset"
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
            )

    class TaoUsdPriceFed(Event):
        """The oracle fed the TAO/USD price (spec 487)."""

        event_name = "TaoUsdPriceFed"
        price: int  # gamma units (10^9 per US dollar) per TAO

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.price = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.price = value["price"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_limit=self.price,
            )

    class GammaMinted(Event):
        """Gamma was minted for burned alpha (spec 487). Gamma amounts are in
        units of 10^9 per US dollar."""

        event_name = "GammaMinted"
        netuid: int
        coldkey: str
        hotkey: str
        spender: str
        daily_spend_cap: Optional[int]  # None is no cap
        tao: int  # TAO taken from the coldkey's balance; zero when minting with stake
        alpha: int  # alpha burned
        value: int  # TAO value of the alpha burned
        gamma: int  # gamma credited

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            self.spender = row.target_coldkey
            self.daily_spend_cap = row.target_limit
            self.tao = row.tao
            self.alpha = row.alpha
            self.value = row.i64_2
            self.gamma = row.i64_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.spender = convert_account_id(value["spender"])
            self.daily_spend_cap = value["daily_spend_cap"]
            self.tao = value["tao"]
            self.alpha = value["alpha"]
            self.value = value["value"]
            self.gamma = value["gamma"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                target_coldkey=self.spender,
                target_limit=self.daily_spend_cap,
                tao=self.tao,
                alpha=self.alpha,
                i64_2=self.value,
                i64_1=self.gamma,
            )

    class GammaMoved(Event):
        """Gamma moved between two of a coldkey's deposits (spec 487)."""

        event_name = "GammaMoved"
        netuid: int
        coldkey: str
        origin_hotkey: str
        destination_hotkey: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.origin_hotkey = row.hotkey
            self.destination_hotkey = row.target_hotkey
            self.amount = row.i64_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.coldkey = convert_account_id(value["coldkey"])
            self.origin_hotkey = convert_account_id(value["origin_hotkey"])
            self.destination_hotkey = convert_account_id(value["destination_hotkey"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.coldkey,
                hotkey=self.origin_hotkey,
                target_hotkey=self.destination_hotkey,
                i64_1=self.amount,
            )

    class GammaDepositClosed(Event):
        """A gamma deposit was closed, releasing its hotkey (spec 487)."""

        event_name = "GammaDepositClosed"
        netuid: int
        coldkey: str
        hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
            )

    class GammaDepositSpenderSet(Event):
        """A gamma deposit's spender was set (spec 487)."""

        event_name = "GammaDepositSpenderSet"
        netuid: int
        coldkey: str
        hotkey: str
        spender: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            self.spender = row.target_coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.spender = convert_account_id(value["spender"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                target_coldkey=self.spender,
            )

    class GammaDepositDailySpendCapSet(Event):
        """A gamma deposit's daily spend cap was set (spec 487)."""

        event_name = "GammaDepositDailySpendCapSet"
        netuid: int
        coldkey: str
        hotkey: str
        daily_spend_cap: Optional[int]  # None is no cap

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            self.daily_spend_cap = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.daily_spend_cap = value["daily_spend_cap"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                target_limit=self.daily_spend_cap,
            )

    class GammaSpent(Event):
        """Gamma was spent from a deposit and burned (spec 487)."""

        event_name = "GammaSpent"
        netuid: int
        coldkey: str
        hotkey: str
        spender: str  # signed the spend
        amount: int
        reference: str  # the spend entry's 32-byte reference

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            self.spender = row.target_coldkey
            self.amount = row.i64_1
            self.reference = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.spender = convert_account_id(value["spender"])
            self.amount = value["amount"]
            self.reference = normalize_hash(value["reference"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                target_coldkey=self.spender,
                i64_1=self.amount,
                hash_1=self.reference,
            )

    class GammaSpendSkipped(Event):
        """A spend entry was skipped, and spent nothing (spec 487)."""

        event_name = "GammaSpendSkipped"
        netuid: int
        hotkey: str
        spender: str
        amount: int
        reference: str
        reason: str  # JSON DispatchError

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = row.hotkey
            self.spender = row.target_coldkey
            self.amount = row.i64_1
            self.reference = row.hash_1
            self.reason = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = convert_account_id(value["hotkey"])
            self.spender = convert_account_id(value["spender"])
            self.amount = value["amount"]
            self.reference = normalize_hash(value["reference"])
            self.reason = jdump(value["reason"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
                target_coldkey=self.spender,
                i64_1=self.amount,
                hash_1=self.reference,
                target_json=self.reason,
            )

    class ServiceSet(Event):
        """A hotkey's service was set on a subnet (spec 487)."""

        event_name = "ServiceSet"
        netuid: int
        hotkey: str
        url: str  # plain URL text, not JSON
        spender: str  # the spender customers name for the service

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = row.hotkey
            self.url = row.target_json
            self.spender = row.target_coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = convert_account_id(value["hotkey"])
            url = value["url"]
            self.url = url if isinstance(url, str) else jdump(url)
            self.spender = convert_account_id(value["spender"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
                target_json=self.url,
                target_coldkey=self.spender,
            )

    class ServiceRemoved(Event):
        """A hotkey's service was removed from a subnet (spec 487)."""

        event_name = "ServiceRemoved"
        netuid: int
        hotkey: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.hotkey = row.hotkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.hotkey = convert_account_id(value["hotkey"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                hotkey=self.hotkey,
            )

    class SubnetGammaEmissionSet(Event):
        """A subnet's gamma shares were set (spec 489). Kept as JSON: a share is
        in `u64::MAX` parts and can overflow the i64 columns."""

        event_name = "SubnetGammaEmissionSet"
        netuid: int
        shares: str  # JSON list of [target netuid, share]

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.shares = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.shares = jdump(value["shares"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_json=self.shares,
            )

    class GammaEmissionMinted(Event):
        """A subnet's gamma share minted gamma on its target (spec 489)."""

        event_name = "GammaEmissionMinted"
        netuid: int  # subnet whose emission paid for the gamma
        target: int  # subnet of the gamma
        coldkey: str
        hotkey: str
        spender: str
        alpha_sold: int  # alpha of `netuid` the sale took
        tao: int  # TAO the sale returned and the purchase spent
        alpha: int  # alpha burned
        value: int  # TAO value of the alpha burned
        gamma: int  # gamma credited

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.target = row.target_netuid
            self.coldkey = row.coldkey
            self.hotkey = row.hotkey
            self.spender = row.target_coldkey
            self.alpha_sold = row.i64_3
            self.tao = row.tao
            self.alpha = row.alpha
            self.value = row.i64_2
            self.gamma = row.i64_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.target = value["target"]
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.spender = convert_account_id(value["spender"])
            self.alpha_sold = value["alpha_sold"]
            self.tao = value["tao"]
            self.alpha = value["alpha"]
            self.value = value["value"]
            self.gamma = value["gamma"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_netuid=self.target,
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                target_coldkey=self.spender,
                i64_3=self.alpha_sold,
                tao=self.tao,
                alpha=self.alpha,
                i64_2=self.value,
                i64_1=self.gamma,
            )


class Balances(metaclass=ModuleMeta):
    module_name = "Balances"

    class Locked(Event):
        event_name = "Locked"
        who: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.amount = row.tao
            self.who = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.amount = value["amount"]
            self.who = value["who"]
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.amount, coldkey=self.who)

    class Unlocked(Event):
        event_name = "Unlocked"
        who: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.amount = row.tao
            self.who = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.amount = value["amount"]
            self.who = value["who"]
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.amount, coldkey=self.who)

    class Issued(Event):
        event_name = "Issued"
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.amount)

    class Burned(Event):
        event_name = "Burned"
        who: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.who, tao=self.amount)

    class Upgraded(Event):
        event_name = "Upgraded"
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.who)

    class Reserved(Event):
        event_name = "Reserved"
        who: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                tao=self.amount,
            )

    class Unreserved(Event):
        event_name = "Unreserved"
        who: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                tao=self.amount,
            )

    class Endowed(Event):
        event_name = "Endowed"
        account: str
        free_balance: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = convert_account_id(row.coldkey)
            self.free_balance = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.free_balance = value["free_balance"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.account,
                tao=self.free_balance,
            )

    class Transfer(Event):
        event_name = "Transfer"
        from_: str
        to_: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.from_ = convert_account_id(row.coldkey)
            self.to_ = convert_account_id(row.target_coldkey)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.from_ = convert_account_id(value["from"])
            self.to_ = convert_account_id(value["to"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.from_, target_coldkey=self.to_, tao=self.amount
            )

    class Withdraw(Event):
        event_name = "Withdraw"
        who: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.who, tao=self.amount)

    class Deposit(Event):
        event_name = "Deposit"
        who: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                tao=self.amount,
                coldkey=self.who,
            )

    class DustLost(Event):
        event_name = "DustLost"
        account: str
        amount: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = convert_account_id(row.coldkey)
            self.amount = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.amount = value["amount"]
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.account, tao=self.amount)


class Sudo(metaclass=ModuleMeta):
    module_name = "Sudo"

    class SudoAsDone(Event):
        event_name = "SudoAsDone"
        sudo_result: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.sudo_result = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, dict[str, tuple]],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.sudo_result = jdump(value["sudo_result"])
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.sudo_result)

    class KeyChanged(Event):
        event_name = "KeyChanged"
        old_sudoer: str
        new_sudoer: Optional[str]

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.old_sudoer = row.coldkey
            self.new_sudoer = row.target_coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: str | dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.new_sudoer = None
            if isinstance(value, dict):
                if "old_sudoer" in value:
                    self.old_sudoer = value["old_sudoer"]
                else:
                    self.old_sudoer = value["old"]
                    self.new_sudoer = value["new"]
            else:
                self.old_sudoer = convert_account_id(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.old_sudoer, target_coldkey=self.new_sudoer)

    class Sudid(Event):
        event_name = "Sudid"
        value: str  # JSON

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.value = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: str,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.value = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_json=self.value,
            )


class Utility(metaclass=ModuleMeta):
    module_name = "Utility"

    class IfElseMainSuccess(Event):
        event_name = "IfElseMainSuccess"
        caller: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: None,
            address: str,
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.caller = address
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.caller = row.coldkey
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.caller)

    class IfElseFallbackCalled(Event):
        event_name = "IfElseFallbackCalled"
        main_error: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: str,
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.main_error = jdump(value["main_error"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.main_error = row.target_json
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.main_error)

    class BatchCompletedWithErrors(Event):
        event_name = "BatchCompletedWithErrors"
        item: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.item = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: Any,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.item = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.item)

    class ItemFailed(Event):
        event_name = "ItemFailed"
        item: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.item = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.item = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.item)

    class BatchInterrupted(Event):
        event_name = "BatchInterrupted"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: str,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)

    class ItemCompleted(Event):
        event_name = "ItemCompleted"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)

    class BatchCompleted(Event):
        event_name = "BatchCompleted"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: str,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)


class TriumvirateMembers(metaclass=ModuleMeta):
    module_name = "TriumvirateMembers"

    class MembersReset(Event):
        event_name = "MembersReset"

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: None,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            return self

        def to_row(self) -> Row:
            return self._to_row()

    class MemberAdded(Event):
        event_name = "MemberAdded"
        member: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.member = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.member = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.member)

    class MemberRemoved(MemberAdded):
        event_name = "MemberRemoved"


class Ethereum(metaclass=ModuleMeta):
    module_name = "Ethereum"

    class Executed(Event):
        event_name = "Executed"
        from_: str
        to_: str
        transaction_hash: str
        exit_reason: str
        extra_data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.from_ = row.hash_2
            self.to_ = row.hash_3
            self.transaction_hash = normalize_hash(row.hash_1)
            self.exit_reason = row.target_json
            self.extra_data = row.proxy_type
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.from_ = normalize_hash(value.get("from", ""))
            self.to_ = normalize_hash(value.get("to", ""))
            try:
                self.transaction_hash = normalize_hash(value["transaction_hash"])
                self.exit_reason = jdump(value["exit_reason"])
                self.extra_data = jdump(value["extra_data"])
            except KeyError:
                self.transaction_hash = None
                self.exit_reason = None
                self.extra_data = jdump(value)

            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_2=self.from_,
                hash_3=self.to_,
                hash_1=self.transaction_hash,
                target_json=self.exit_reason,
                proxy_type=self.extra_data,
            )


class Triumvirate(metaclass=ModuleMeta):
    module_name = "Triumvirate"

    class Executed(Event):
        event_name = "Executed"
        from_: str
        to_: str
        transaction_hash: str
        exit_reason: str
        extra_data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.from_ = row.hash_2
            self.to_ = row.hash_3
            self.transaction_hash = normalize_hash(row.hash_1)
            self.exit_reason = row.target_json
            self.extra_data = row.proxy_type
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.from_ = normalize_hash(value.get("from", ""))
            self.to_ = normalize_hash(value.get("to", ""))
            try:
                self.transaction_hash = normalize_hash(value["transaction_hash"])
                self.exit_reason = jdump(value["exit_reason"])
                self.extra_data = jdump(value["extra_data"])
            except KeyError:
                self.transaction_hash = None
                self.exit_reason = None
                self.extra_data = jdump(value)

            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_2=self.from_,
                hash_3=self.to_,
                hash_1=self.transaction_hash,
                target_json=self.exit_reason,
                proxy_type=self.extra_data,
            )

    class Closed(Event):
        event_name = "Closed"
        proposal_hash: str
        yes: int
        no: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.proposal_hash = row.hash_1
            self.yes = row.uid
            self.no = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.proposal_hash = normalize_hash(value["proposal_hash"])
            self.yes = value["yes"]
            self.no = value["no"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.proposal_hash,
                uid=self.yes,
                target_idx=self.no,
            )

    class Approved(Event):
        event_name = "Approved"
        proposal_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.proposal_hash = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.proposal_hash = normalize_hash(value["proposal_hash"])
            return self

        def to_row(self) -> Row:
            return self._to_row(hash_1=self.proposal_hash)

    class Proposed(Event):
        event_name = "Proposed"
        account: str
        proposal_index: int
        proposal_hash: str
        threshold: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = convert_account_id(row.coldkey)
            self.proposal_index = row.target_idx
            self.proposal_hash = normalize_hash(row.hash_1)
            self.threshold = row.uid
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.proposal_index = value["proposal_index"]
            self.proposal_hash = normalize_hash(value["proposal_hash"])
            self.threshold = value["threshold"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.account,
                target_idx=self.proposal_index,
                hash_1=self.proposal_hash,
                uid=self.threshold,
            )

    class Voted(Event):
        event_name = "Voted"
        account: str
        proposal_hash: str
        voted: bool
        yes: int
        no: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = convert_account_id(row.coldkey)
            self.proposal_hash = row.hash_1
            self.voted = row.target_bool
            self.yes = row.uid
            self.no = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | bool | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.proposal_hash = normalize_hash(value["proposal_hash"])
            self.voted = value["voted"]
            self.yes = value["yes"]
            self.no = value["no"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.account,
                hash_1=self.proposal_hash,
                target_bool=self.voted,
                uid=self.yes,
                target_idx=self.no,
            )


class SenateMembers(metaclass=ModuleMeta):
    module_name = "SenateMembers"

    class MemberAdded(Event):
        event_name = "MemberAdded"
        member: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.member = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.member = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.member)

    class MembersSwapped(Event):
        event_name = "MembersSwapped"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)

    class MemberRemoved(MemberAdded):
        event_name = "MemberRemoved"


class Multisig(metaclass=ModuleMeta):
    module_name = "Multisig"

    class MultisigCancelled(Event):
        event_name = "MultisigCancelled"
        cancelling: str
        timepoint: str
        multisig: str
        call_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.cancelling = convert_account_id(row.coldkey)
            self.timepoint = row.target_json
            self.multisig = convert_account_id(row.hotkey)
            self.call_hash = normalize_hash(row.hash_1)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.cancelling = convert_account_id(value["cancelling"])
            self.timepoint = jdump(value["timepoint"])
            self.multisig = convert_account_id(value["multisig"])
            self.call_hash = normalize_hash(value["call_hash"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.cancelling,
                target_json=self.timepoint,
                hotkey=self.multisig,
                hash_1=self.call_hash,
            )

    class MultisigApproval(Event):
        event_name = "MultisigApproval"
        approving: str
        timepoint: str
        multisig: str
        call_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.approving = convert_account_id(row.coldkey)
            self.timepoint = row.target_json
            self.multisig = convert_account_id(row.hotkey)
            self.call_hash = normalize_hash(row.hash_1)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.approving = convert_account_id(value["approving"])
            self.timepoint = jdump(value["timepoint"])
            self.multisig = convert_account_id(value["multisig"])
            self.call_hash = normalize_hash(value["call_hash"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.approving,
                target_json=self.timepoint,
                hotkey=self.multisig,
                hash_1=self.call_hash,
            )

    class MultisigExecuted(Event):
        event_name = "MultisigExecuted"
        approving: str
        timepoint: str
        multisig: str
        call_hash: str
        result: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.approving = convert_account_id(row.coldkey)
            self.timepoint = row.target_json
            self.multisig = convert_account_id(row.hotkey)
            self.call_hash = row.hash_1
            self.result = row.proxy_type
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.approving = convert_account_id(value["approving"])
            self.timepoint = jdump(value["timepoint"])
            self.multisig = convert_account_id(value["multisig"])
            self.call_hash = normalize_hash(value["call_hash"])
            self.result = (
                value["result"]
                if isinstance(value["result"], str)
                else jdump(value["result"])
            )
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.approving,
                target_json=self.timepoint,
                hotkey=self.multisig,
                hash_1=self.call_hash,
                proxy_type=self.result,
            )

    class NewMultisig(Event):
        event_name = "NewMultisig"
        approving: str
        multisig: str
        call_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.approving = convert_account_id(row.coldkey)
            self.multisig = convert_account_id(row.hotkey)
            self.call_hash = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.approving = convert_account_id(value["approving"])
            self.multisig = convert_account_id(value["multisig"])
            self.call_hash = normalize_hash(value["call_hash"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.approving,
                hotkey=self.multisig,
                hash_1=self.call_hash,
            )

    class DepositPoked(Event):
        """The deposit of a multisig operation was re-computed."""

        event_name = "DepositPoked"
        who: str
        call_hash: str
        old_deposit: int
        new_deposit: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = row.coldkey
            self.call_hash = row.hash_1
            self.old_deposit = row.i64_1
            self.new_deposit = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            self.call_hash = normalize_hash(value["call_hash"])
            self.old_deposit = value["old_deposit"]
            self.new_deposit = value["new_deposit"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                hash_1=self.call_hash,
                i64_1=self.old_deposit,
                tao=self.new_deposit,
            )


class Registry(metaclass=ModuleMeta):
    module_name = "Registry"

    class IdentitySet(Event):
        event_name = "IdentitySet"
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.who = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.who = convert_account_id(value["who"])
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.who)


class Commitments(metaclass=ModuleMeta):
    module_name = "Commitments"

    class CommitmentRevealFailed(Event):
        event_name = "CommitmentRevealFailed"
        netuid: int
        who: str
        reveal_round: int
        error: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.who = convert_account_id(row.coldkey)
            self.reveal_round = row.target_block
            self.error = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.who = convert_account_id(value["who"])
            self.reveal_round = value["reveal_round"]
            self.error = str(value["error"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.who,
                target_block=self.reveal_round,
                target_json=self.error,
            )

    class CommitmentRevealed(Event):
        event_name = "CommitmentRevealed"
        netuid: int
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.who = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.who = convert_account_id(value["who"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.who,
            )

    class TimelockCommitment(Event):
        event_name = "TimelockCommitment"
        netuid: int
        who: str
        reveal_round: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.who = convert_account_id(row.coldkey)
            self.reveal_round = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.who = convert_account_id(value["who"])
            self.reveal_round = value["reveal_round"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.who,
                target_block=self.reveal_round,
            )

    class Commitment(Event):
        event_name = "Commitment"
        netuid: int
        who: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.who = convert_account_id(row.coldkey)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.who = convert_account_id(value["who"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                coldkey=self.who,
            )


class Proxy(metaclass=ModuleMeta):
    module_name = "Proxy"

    class PureKilled(Event):
        event_name = "PureKilled"
        pure: str
        spawner: str
        proxy_type: str
        disambiguation_index: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.spawner = row.coldkey
            self.pure = row.target_coldkey
            self.proxy_type = row.proxy_type
            self.disambiguation_index = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.pure = value["pure"]
            self.spawner = value["spawner"]
            self.proxy_type = value["proxy_type"]
            self.disambiguation_index = value["disambiguation_index"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.spawner,
                target_coldkey=self.pure,
                proxy_type=self.proxy_type,
                target_idx=self.disambiguation_index,
            )

    class PureCreated(Event):
        event_name = "PureCreated"
        pure: str
        who: str
        proxy_type: str
        disambiguation_index: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.pure = convert_account_id(row.target_coldkey)
            self.who = convert_account_id(row.coldkey)
            self.proxy_type = row.proxy_type
            self.disambiguation_index = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.pure = convert_account_id(value["pure"])
            self.who = convert_account_id(value["who"])
            self.proxy_type = value["proxy_type"]
            self.disambiguation_index = value["disambiguation_index"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_coldkey=self.pure,
                coldkey=self.who,
                proxy_type=self.proxy_type,
                target_idx=self.disambiguation_index,
            )

    class ProxyAdded(Event):
        event_name = "ProxyAdded"
        delegator: str
        delegatee: str
        proxy_type: str
        delay: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.delegator = convert_account_id(row.coldkey)
            self.delegatee = convert_account_id(row.target_coldkey)
            self.proxy_type = row.proxy_type
            self.delay = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.delegator = convert_account_id(value["delegator"])
            self.delegatee = convert_account_id(value["delegatee"])
            self.proxy_type = value["proxy_type"]
            self.delay = value["delay"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.delegator,
                target_coldkey=self.delegatee,
                proxy_type=self.proxy_type,
                target_block=self.delay,
            )

    class Announced(Event):
        event_name = "Announced"
        real: str
        proxy: str
        call_hash: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.real = convert_account_id(row.coldkey)
            self.proxy = convert_account_id(row.target_coldkey)
            self.call_hash = normalize_hash(row.hash_1)
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.real = convert_account_id(value["real"])
            self.proxy = convert_account_id(value["proxy"])
            self.call_hash = normalize_hash(value["call_hash"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.real,
                target_coldkey=self.proxy,
                hash_1=self.call_hash,
            )

    class ProxyExecuted(Event):
        event_name = "ProxyExecuted"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)

    class ProxyRemoved(Event):
        event_name = "ProxyRemoved"
        delegator: str
        delegatee: str
        proxy_type: str
        delay: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.delegator = convert_account_id(row.coldkey)
            self.delegatee = convert_account_id(row.target_coldkey)
            self.proxy_type = row.proxy_type
            self.delay = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.delegator = convert_account_id(value["delegator"])
            self.delegatee = convert_account_id(value["delegatee"])
            self.proxy_type = value["proxy_type"]
            self.delay = value["delay"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.delegator,
                target_coldkey=self.delegatee,
                proxy_type=self.proxy_type,
                target_block=self.delay,
            )

    class RealPaysFeeSet(Event):
        event_name = "RealPaysFeeSet"
        real: str
        delegate: str
        pays_fee: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.real = row.coldkey
            self.delegate = row.target_coldkey
            self.pays_fee = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.real = convert_account_id(value["real"])
            self.delegate = convert_account_id(value["delegate"])
            self.pays_fee = value["pays_fee"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.real,
                target_coldkey=self.delegate,
                target_bool=self.pays_fee,
            )


class SafeMode(metaclass=ModuleMeta):
    module_name = "SafeMode"

    class Entered(Event):
        event_name = "Entered"
        until: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.until = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.until = value["until"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_block=self.until)

    class Exited(Event):
        event_name = "Exited"
        reason: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.reason = row.proxy_type
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.reason = value["reason"]
            return self

        def to_row(self) -> Row:
            return self._to_row(proxy_type=self.reason)

    class Extended(Event):
        event_name = "Extended"
        until: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.until = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.until = value["until"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_block=self.until)


class Scheduler(metaclass=ModuleMeta):
    module_name = "Scheduler"

    class Dispatched(Event):
        event_name = "Dispatched"
        item: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.item = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.item = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.item)

    class Scheduled(Event):
        event_name = "Scheduled"
        when: int
        index: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.when = row.target_block
            self.index = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.when = value["when"]
            self.index = value["index"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_block=self.when, target_idx=self.index)

    class CallUnavailable(Event):
        event_name = "CallUnavailable"
        data: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, list[int] | None],
            address: None,
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)

    class Canceled(Event):
        event_name = "Canceled"
        when: int
        idx: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.when = row.target_block
            self.idx = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.when = value["when"]
            self.idx = value["index"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_block=self.when, target_idx=self.idx)


class Drand(metaclass=ModuleMeta):
    module_name = "Drand"

    class SetOldestStoredRound(Event):
        event_name = "SetOldestStoredRound"
        stored_round: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.stored_round = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: int,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.stored_round = value
            return self

        def to_row(self) -> Row:
            return self._to_row(target_block=self.stored_round)

    class NewPulse(Event):
        event_name = "NewPulse"
        rounds: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.rounds = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.rounds = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.rounds)


class EVM(metaclass=ModuleMeta):
    module_name = "EVM"

    class Executed(Event):
        event_name = "Executed"
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.address = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.address = value["address"]
            return self

        def to_row(self) -> Row:
            return self._to_row(hash_1=self.address)

    class Created(Event):
        event_name = "Created"
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.address = row.hash_1
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.address = value["address"]
            return self

        def to_row(self) -> Row:
            return self._to_row(hash_1=self.address)

    class ExecutedFailed(Event):
        event_name = "ExecutedFailed"
        address_hash: str
        address: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.address_hash = row.hash_1
            self.address = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ):
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.address_hash = normalize_hash(value["address"])
            self.address = address
            return self

        def to_row(self) -> Row:
            return self._to_row(hash_1=self.address_hash, coldkey=self.address)

    class Log(Event):
        event_name = "Log"
        data: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.data = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.data = jdump(value)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.data)


class Grandpa(metaclass=ModuleMeta):
    module_name = "Grandpa"

    class NewAuthorities(Event):
        event_name = "NewAuthorities"
        authority_set: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.authority_set = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            auth_set = value["authority_set"]
            self.authority_set = jdump(auth_set)
            return self

        def to_row(self) -> Row:
            return self._to_row(target_json=self.authority_set)


class AdminUtils(metaclass=ModuleMeta):
    module_name = "AdminUtils"

    class CollateralDrainRatioSet(Event):
        event_name = "CollateralDrainRatioSet"
        netuid: int
        drain_ratio: str

        class _EventType(TypedDict):
            netuid: int
            drain_ratio: FixedPoint

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.drain_ratio = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.drain_ratio = jdump(value["drain_ratio"])
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_json=self.drain_ratio)

    class CollateralLockShareSet(Event):
        event_name = "CollateralLockShareSet"
        netuid: int
        lock_share: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.lock_share = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.lock_share = value["lock_share"]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, tao=self.lock_share)

    class RootWeightSettingToggled(Event):
        event_name = "RootWeightSettingToggled"
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_bool=self.enabled)

    class SubnetEmissionEnabledSet(Event):
        event_name = "SubnetEmissionEnabledSet"
        netuid: int
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_bool=self.enabled)

    class BurnHalfLifeSet(Event):
        event_name = "BurnHalfLifeSet"
        netuid: int
        burn_half_life: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.burn_half_life = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.burn_half_life = value["burn_half_life"]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_block=self.burn_half_life)

    class BurnIncreaseMultSet(Event):
        event_name = "BurnIncreaseMultSet"
        netuid: int
        # kept as {bits: u64}
        burn_increase_mult: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.burn_increase_mult = row.target_json
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | dict[str, int]],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.burn_increase_mult = jdump(value["burn_increase_mult"])
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_json=self.burn_increase_mult)

    class BondsResetToggled(Event):
        event_name = "BondsResetToggled"
        netuid: int
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_bool=self.enabled)

    class Yuma3EnableToggled(Event):
        event_name = "Yuma3EnableToggled"
        netuid: int
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_bool=self.enabled, netuid=self.netuid)

    class BasketConcentrationCapSet(Event):
        event_name = "BasketConcentrationCapSet"
        cap: int  # u16-normalized share of fund NAV (u16::MAX = 100%)

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.cap = row.target_idx
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.cap = value["cap"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_idx=self.cap)

    class BasketMinTradeTaoSet(Event):
        event_name = "BasketMinTradeTaoSet"
        min_trade_rao: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.min_trade_rao = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.min_trade_rao = value["min_trade_rao"]
            return self

        def to_row(self) -> Row:
            return self._to_row(tao=self.min_trade_rao)

    class HashedAccountsToggled(Event):
        """Hashed account registration and authorization were toggled (spec 487)."""

        event_name = "HashedAccountsToggled"
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_bool=self.enabled,
            )

    class TaoUsdPriceOracleSet(Event):
        """The TAO/USD price oracle was set (spec 487)."""

        event_name = "TaoUsdPriceOracleSet"
        oracle: Optional[str]  # None removes the oracle

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.oracle = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            oracle = value["oracle"]
            self.oracle = None if oracle is None else convert_account_id(oracle)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.oracle,
            )

    class SubnetGammaEnabledSet(Event):
        """Gamma minting was enabled or disabled on a subnet (spec 487)."""

        event_name = "SubnetGammaEnabledSet"
        netuid: int
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_bool=self.enabled,
            )

    class GammaEnabledSet(Event):
        """Gamma minting was enabled or disabled network-wide (spec 487)."""

        event_name = "GammaEnabledSet"
        enabled: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.enabled = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.enabled = value["enabled"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_bool=self.enabled,
            )

    class HashedAccountRegistrationDepositSet(Event):
        """The reserve required for future hashed account registrations was set."""

        event_name = "HashedAccountRegistrationDepositSet"
        value: int  # rao; zero disables the reserve

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.value = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.value = value["value"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                tao=self.value,
            )

    class SubnetGammaEmissionWhitelistedSet(Event):
        """A subnet was whitelisted for gamma emission or removed from the
        whitelist (spec 489)."""

        event_name = "SubnetGammaEmissionWhitelistedSet"
        netuid: int
        whitelisted: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.whitelisted = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.whitelisted = value["whitelisted"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_bool=self.whitelisted,
            )


class Swap(metaclass=ModuleMeta):
    module_name = "Swap"

    class LiquidityAdded(Event):
        event_name = "LiquidityAdded"
        coldkey: str
        hotkey: str
        netuid: int
        position_id: int
        liquidity: int
        tao: int
        alpha: int
        tick_low: int
        tick_high: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.netuid = row.netuid
            self.position_id = row.uid
            self.liquidity = row.target_limit
            self.tao = row.tao
            self.alpha = row.target_block
            self.tick_low = row.i64_3
            self.tick_high = row.i64_4
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.netuid = value["netuid"]
            self.position_id = value["position_id"]
            self.liquidity = value["liquidity"]
            self.tao = value["tao"]
            self.alpha = value["alpha"]
            self.tick_low = value["tick_low"]
            self.tick_high = value["tick_high"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                netuid=self.netuid,
                uid=self.position_id,
                target_limit=self.liquidity,
                tao=self.tao,
                target_block=self.alpha,
                i64_3=self.tick_low,
                i64_4=self.tick_high,
            )

    class LiquidityRemoved(Event):
        event_name = "LiquidityRemoved"
        coldkey: str
        hotkey: str
        netuid: int
        position_id: int
        liquidity: int
        tao: int
        alpha: int
        fee_tao: int
        fee_alpha: int
        tick_low: int
        tick_high: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.netuid = row.netuid
            self.position_id = row.uid
            self.liquidity = row.target_limit
            self.tao = row.tao
            self.alpha = row.target_block
            self.fee_tao = row.fee
            self.fee_alpha = row.alpha
            self.tick_low = row.i64_3
            self.tick_high = row.i64_4
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.netuid = value["netuid"]
            self.position_id = value["position_id"]
            self.liquidity = value["liquidity"]
            self.tao = value["tao"]
            self.alpha = value["alpha"]
            self.fee_tao = value["fee_tao"]
            self.fee_alpha = value["fee_alpha"]
            self.tick_low = value["tick_low"]
            self.tick_high = value["tick_high"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                netuid=self.netuid,
                uid=self.position_id,
                target_limit=self.liquidity,
                tao=self.tao,
                target_block=self.alpha,
                fee=self.fee_tao,
                alpha=self.fee_alpha,
                i64_3=self.tick_low,
                i64_4=self.tick_high,
            )

    class LiquidityModified(Event):
        event_name = "LiquidityModified"
        coldkey: str
        hotkey: str
        netuid: int
        position_id: int
        liquidity: int
        tao: int
        alpha: int
        fee_tao: int
        fee_alpha: int
        tick_low: int
        tick_high: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.coldkey = convert_account_id(row.coldkey)
            self.hotkey = convert_account_id(row.hotkey)
            self.netuid = row.netuid
            self.position_id = row.uid
            self.liquidity = row.i64_5
            self.tao = row.i64_1
            self.alpha = row.i64_2
            self.fee_tao = row.fee
            self.fee_alpha = row.alpha
            self.tick_low = row.i64_3
            self.tick_high = row.i64_4
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.coldkey = convert_account_id(value["coldkey"])
            self.hotkey = convert_account_id(value["hotkey"])
            self.netuid = value["netuid"]
            self.position_id = value["position_id"]
            self.liquidity = value["liquidity"]
            self.tao = value["tao"]
            self.alpha = value["alpha"]
            self.fee_tao = value["fee_tao"]
            self.fee_alpha = value["fee_alpha"]
            self.tick_low = value["tick_low"]
            self.tick_high = value["tick_high"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.coldkey,
                hotkey=self.hotkey,
                netuid=self.netuid,
                uid=self.position_id,
                i64_5=self.liquidity,
                i64_1=self.tao,
                i64_2=self.alpha,
                fee=self.fee_tao,
                alpha=self.fee_alpha,
                i64_3=self.tick_low,
                i64_4=self.tick_high,
            )

    class FeeRateSet(Event):
        event_name = "FeeRateSet"
        netuid: int
        rate: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.rate = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.rate = value["rate"]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, tao=self.rate)

    class UserLiquidityToggled(Event):
        event_name = "UserLiquidityToggled"
        netuid: int
        enable: bool

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.enable = row.target_bool
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.enable = value["enable"]
            return self

        def to_row(self) -> Row:
            return self._to_row(netuid=self.netuid, target_bool=self.enable)


class Crowdloan(metaclass=ModuleMeta):
    module_name = "Crowdloan"

    class EndUpdated(Event):
        event_name = "EndUpdated"
        crowdloan_id: int
        new_end: int
        signer: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.signer = row.coldkey
            self.crowdloan_id = row.target_idx
            self.new_end = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.signer = convert_account_id(address)
            self.crowdloan_id = value["crowdloan_id"]
            self.new_end = value["new_end"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
                coldkey=self.signer,
                target_block=self.new_end,
            )

    class Finalized(Event):
        event_name = "Finalized"
        crowdloan_id: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
            )

    class CapUpdated(Event):
        event_name = "CapUpdated"
        crowdloan_id: int
        new_cap: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            self.new_cap = value["new_cap"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            self.new_cap = row.target_limit
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
                target_limit=self.new_cap,
            )

    class Created(Event):
        event_name = "Created"
        crowdloan_id: int
        creator: str
        end: int
        cap: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.creator = row.coldkey
            self.crowdloan_id = row.target_idx
            self.end = row.target_block
            self.cap = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.creator = convert_account_id(value["creator"])
            self.crowdloan_id = value["crowdloan_id"]
            self.end = value["end"]
            self.cap = value["cap"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.creator,
                target_idx=self.crowdloan_id,
                target_block=self.end,
                tao=self.cap,
            )

    class MinContributionUpdated(Event):
        event_name = "MinContributionUpdated"
        crowdloan_id: int
        new_min_contribution: int
        creator: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            self.new_min_contribution = row.tao
            self.creator = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            self.new_min_contribution = value["new_min_contribution"]
            self.creator = convert_account_id(address)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
                tao=self.new_min_contribution,
                coldkey=self.creator,
            )

    class Contributed(Event):
        event_name = "Contributed"
        crowdloan_id: int
        amount: int
        contributor: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            self.amount = row.tao
            self.contributor = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            self.amount = value["amount"]
            self.contributor = convert_account_id(value["contributor"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
                tao=self.amount,
                coldkey=self.contributor,
            )

    class Withdrew(Event):
        event_name = "Withdrew"
        crowdloan_id: int
        amount: int
        contributor: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            self.amount = row.tao
            self.contributor = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            self.amount = value["amount"]
            self.contributor = convert_account_id(value["contributor"])
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
                tao=self.amount,
                coldkey=self.contributor,
            )

    class PartiallyRefunded(Event):
        event_name = "PartiallyRefunded"
        crowdloan_id: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
            )

    class AllRefunded(Event):
        event_name = "AllRefunded"
        crowdloan_id: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
            )

    class Dissolved(Event):
        event_name = "Dissolved"
        crowdloan_id: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.crowdloan_id = value["crowdloan_id"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.crowdloan_id = row.target_idx
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.crowdloan_id,
            )


class Contracts(metaclass=ModuleMeta):
    module_name = "Contracts"

    class StorageDepositTransferredAndHeld(Event):
        event_name = "StorageDepositTransferredAndHeld"
        from_: str
        to: str
        amount: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.from_ = convert_account_id(value["from"])
            self.to = convert_account_id(value["to"])
            self.amount = value["amount"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.from_ = row.coldkey
            self.to = row.target_coldkey
            self.amount = row.tao
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.from_,
                target_coldkey=self.to,
                tao=self.amount,
            )

    class ContractEmitted(Event):
        event_name = "ContractEmitted"
        contract: str
        data: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.contract = value["contract"]
            self.data = value["data"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.contract = row.coldkey
            self.data = row.target_json
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.contract,
                target_json=self.data,
            )

    class Called(Event):
        event_name = "Called"
        contract: str
        caller: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.contract = value["contract"]
            self.caller = jdump(value["caller"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.contract = row.coldkey
            self.caller = row.target_json
            return self

        def to_row(self) -> Row:
            return self._to_row(coldkey=self.contract, target_json=self.caller)

    class StorageDepositTransferredAndReleased(Event):
        event_name = "StorageDepositTransferredAndReleased"
        from_: str
        to: str
        amount: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.from_ = convert_account_id(value["from"])
            self.to = convert_account_id(value["to"])
            self.amount = value["amount"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.from_ = row.coldkey
            self.to = row.target_coldkey
            self.amount = row.tao
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.from_,
                target_coldkey=self.to,
                tao=self.amount,
            )

    class CodeStored(Event):
        event_name = "CodeStored"
        code_hash: str
        deposit_held: int
        uploader: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int | str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.code_hash = value["code_hash"]
            self.deposit_held = value["deposit_held"]
            self.uploader = convert_account_id(value["uploader"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.code_hash = row.hash_1
            self.deposit_held = row.tao
            self.uploader = row.coldkey
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.code_hash,
                tao=self.deposit_held,
                coldkey=self.uploader,
            )

    class Instantiated(Event):
        event_name = "Instantiated"
        deployer: str
        contract: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.deployer = convert_account_id(value["deployer"])
            self.contract = value["contract"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.deployer = row.coldkey
            self.contract = row.target_coldkey
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.deployer,
                target_coldkey=self.contract,
            )


class MevShield(metaclass=ModuleMeta):
    module_name = "MevShield"

    class ExtrinsicDecodeFailed(Event):
        event_name = "ExtrinsicDecodeFailed"
        index: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.index = value["index"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.index = row.target_idx
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_idx=self.index,
            )

    class ExtrinsicStored(Event):
        event_name = "ExtrinsicStored"
        index: int
        who: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.index = value["index"]
            self.who = value["who"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.index = row.target_idx
            self.who = row.coldkey
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.who,
                target_idx=self.index,
            )

    class DecryptionFailed(Event):
        event_name = "DecryptionFailed"
        id_: str
        reason: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.id_ = value["id"]
            self.reason = value["reason"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.id_ = row.hash_1
            self.reason = row.target_json
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_json=self.reason,
                hash_1=self.id_,
            )

    class EncryptedSubmitted(Event):
        event_name = "EncryptedSubmitted"
        id_: str
        who: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.id_ = value["id"]
            self.who = convert_account_id(value["who"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.id_ = row.hash_1
            self.who = convert_account_id(row.coldkey)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.id_,
                coldkey=self.who,
            )


class LimitOrders(metaclass=ModuleMeta):
    module_name = "LimitOrders"

    class LinkedOutputConsumed(Event):
        event_name = "LinkedOutputConsumed"
        provider: str
        consumer: str
        amount: int
        undrawn: int

        class _EventType(TypedDict):
            provider: str
            consumer: str
            amount: int
            undrawn: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.provider = row.hash_1
            self.consumer = row.hash_2
            self.amount = row.tao
            self.undrawn = row.alpha
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.provider = normalize_hash(value["provider"])
            self.consumer = normalize_hash(value["consumer"])
            self.amount = value["amount"]
            self.undrawn = value["undrawn"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.provider,
                hash_2=self.consumer,
                tao=self.amount,
                alpha=self.undrawn,
            )

    class LinkedOutputRecorded(Event):
        event_name = "LinkedOutputRecorded"
        order_id: str
        signer: str
        asset: str  # stringified dict
        total: int
        expires_at: int

        class _EventType(TypedDict):
            order_id: str
            signer: str
            asset: dict[str, dict[str, int | str]]
            total: int
            expires_at: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.order_id = row.hash_1
            self.signer = row.coldkey
            self.asset = row.target_json
            self.total = row.tao
            self.expires_at = row.target_block
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.order_id = normalize_hash(value["order_id"])
            self.signer = value["signer"]
            self.asset = jdump(value["asset"])
            self.total = value["total"]
            self.expires_at = value["expires_at"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.signer,
                hash_1=self.order_id,
                target_json=self.asset,
                tao=self.total,
                target_block=self.expires_at,
            )

    class OrderCancelled(Event):
        event_name = "OrderCancelled"
        order_id: str
        signer: str

        class _EventType(TypedDict):
            order_id: str
            signer: str

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.order_id = row.hash_1
            self.signer = row.coldkey
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: _EventType,
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.order_id = normalize_hash(value["order_id"])
            self.signer = value["signer"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.signer,
                hash_1=self.order_id,
            )

    class GroupExecutionSummary(Event):
        event_name = "GroupExecutionSummary"
        netuid: int
        net_side: str
        net_amount: int
        actual_out: int
        executed_count: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.netuid = value["netuid"]
            self.net_side = value["net_side"]
            self.net_amount = value["net_amount"]
            self.actual_out = value["actual_out"]
            self.executed_count = value["executed_count"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.netuid = row.netuid
            self.net_side = row.target_json
            self.net_amount = row.tao
            self.actual_out = row.alpha
            self.executed_count = row.target_block
            return self

        def to_row(self) -> Row:
            return self._to_row(
                netuid=self.netuid,
                target_json=str(self.net_side),
                tao=self.net_amount,
                alpha=self.actual_out,
                target_block=self.executed_count,
            )

    class LimitOrdersPalletStatusChanged(Event):
        event_name = "LimitOrdersPalletStatusChanged"
        enabled: bool

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, bool],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.enabled = value["enabled"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.enabled = row.target_bool
            return self

        def to_row(self) -> Row:
            return self._to_row(
                target_bool=self.enabled,
            )

    class OrderExecuted(Event):
        event_name = "OrderExecuted"
        order_id: str
        signer: str
        netuid: int
        order_type: str
        amount_in: int
        amount_out: int

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.order_id = normalize_hash(value["order_id"])
            self.signer = value["signer"]
            self.netuid = value["netuid"]
            self.order_type = value["order_type"]
            self.amount_in = value["amount_in"]
            self.amount_out = value["amount_out"]
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.order_id = row.hash_1
            self.signer = row.coldkey
            self.netuid = row.netuid
            self.order_type = row.target_json
            self.amount_in = row.tao
            self.amount_out = row.alpha
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.order_id,
                coldkey=self.signer,
                netuid=self.netuid,
                target_json=self.order_type,
                tao=self.amount_in,
                alpha=self.amount_out,
            )

    class OrderSkipped(Event):
        event_name = "OrderSkipped"
        order_id: str
        reason: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str | dict],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.order_id = normalize_hash(value["order_id"])
            self.reason = jdump(value["reason"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.order_id = row.hash_1
            self.reason = str(row.target_json)
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.order_id,
                target_json=self.reason,
            )

    class OrderApproved(Event):
        """A signer approved an order on chain (spec 487)."""

        event_name = "OrderApproved"
        order_id: str
        signer: str
        nonce: int

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.order_id = row.hash_1
            self.signer = row.coldkey
            self.nonce = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.order_id = normalize_hash(value["order_id"])
            self.signer = convert_account_id(value["signer"])
            self.nonce = value["nonce"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.order_id,
                coldkey=self.signer,
                target_limit=self.nonce,
            )


class Preimage(metaclass=ModuleMeta):
    module_name = "Preimage"

    class Cleared(Event):
        event_name = "Cleared"
        hash_: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hash_ = normalize_hash(value["hash"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hash_ = row.hash_1
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.hash_,
            )

    class Noted(Event):
        event_name = "Noted"
        hash_: str

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, str],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.hash_ = normalize_hash(value["hash"])
            return self

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.hash_ = row.hash_1
            return self

        def to_row(self) -> Row:
            return self._to_row(
                hash_1=self.hash_,
            )


class BaseFee(metaclass=ModuleMeta):
    module_name = "BaseFee"

    class NewBaseFeePerGas(Event):
        event_name = "NewBaseFeePerGas"
        fee: int  # wei per gas (U256 on chain; fits the UInt64 column in practice)

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.fee = row.fee
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.fee = value["fee"]
            return self

        def to_row(self) -> Row:
            return self._to_row(fee=self.fee)

    class BaseFeeOverflow(Event):
        event_name = "BaseFeeOverflow"

        @classmethod
        def from_row(cls, row: Row) -> Self:
            return cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: None,
            address: Optional[str],
        ) -> Self:
            return cls(timestamp, block, extrinsic_idx, event_idx)

        def to_row(self) -> Row:
            return self._to_row()

    class NewElasticity(Event):
        event_name = "NewElasticity"
        elasticity: int  # Permill (parts per million)

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.elasticity = row.target_limit
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, int],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.elasticity = value["elasticity"]
            return self

        def to_row(self) -> Row:
            return self._to_row(target_limit=self.elasticity)


class HashedAccounts(metaclass=ModuleMeta):
    module_name = "HashedAccounts"

    class Registered(Event):
        """A hashed account was registered (spec 487)."""

        event_name = "Registered"
        account: str
        sponsor: str
        deposit: int  # rao reserved from the sponsor

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = row.coldkey
            self.sponsor = row.target_coldkey
            self.deposit = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.sponsor = convert_account_id(value["sponsor"])
            self.deposit = value["deposit"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.account,
                target_coldkey=self.sponsor,
                tao=self.deposit,
            )

    class RegisteredMlDsa(Event):
        """A hashed account was registered with an ML-DSA key (spec 487)."""

        event_name = "RegisteredMlDsa"
        account: str
        sponsor: str
        deposit: int  # rao reserved from the sponsor

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = row.coldkey
            self.sponsor = row.target_coldkey
            self.deposit = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.sponsor = convert_account_id(value["sponsor"])
            self.deposit = value["deposit"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.account,
                target_coldkey=self.sponsor,
                tao=self.deposit,
            )

    class DerivedProtected(Event):
        """A derived account was protected (spec 487)."""

        event_name = "DerivedProtected"
        account: str
        sponsor: str
        deposit: int  # rao reserved from the sponsor

        @classmethod
        def from_row(cls, row: Row) -> Self:
            self = cls(row.timestamp, row.block, row.extrinsic_idx, row.event_idx)
            self.account = row.coldkey
            self.sponsor = row.target_coldkey
            self.deposit = row.tao
            return self

        @classmethod
        def from_event(
            cls,
            timestamp: datetime.datetime,
            block: int,
            extrinsic_idx: int,
            event_idx: int,
            value: dict[str, Any],
            address: Optional[str],
        ) -> Self:
            self = cls(timestamp, block, extrinsic_idx, event_idx)
            self.account = convert_account_id(value["account"])
            self.sponsor = convert_account_id(value["sponsor"])
            self.deposit = value["deposit"]
            return self

        def to_row(self) -> Row:
            return self._to_row(
                coldkey=self.account,
                target_coldkey=self.sponsor,
                tao=self.deposit,
            )
