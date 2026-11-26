from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

Amount = Annotated[str, StringConstraints(pattern=r"^(0|[1-9][0-9]{0,19})$")]
QuoteSource = Literal["tao", "stake"]


class Snapshot(BaseModel):
    genesis_hash: str
    network: str
    block_hash: str
    block_number: int


class SnapshotResponse(BaseModel):
    snapshot: Snapshot


class Subnet(BaseModel):
    netuid: int
    subnet_gamma_enabled: bool


class Service(Subnet):
    hotkey: str
    spender: str
    url: str | None


class Services(SnapshotResponse):
    gamma_enabled: bool
    subnets: list[Subnet]
    services: list[Service]


class Deposit(BaseModel):
    netuid: int
    hotkey: str
    coldkey: str
    spender: str
    balance: Amount
    daily_spend_cap: Amount | None
    spendable: Amount


class Deposits(SnapshotResponse):
    deposits: list[Deposit]


class Slot(SnapshotResponse):
    deposit: Deposit | None


class Quote(SnapshotResponse):
    source: QuoteSource
    netuid: int
    amount: Amount
    alpha_burned: Amount
    valuation_rao: Amount
    gamma_out: Amount


class EventBase(BaseModel):
    block: int
    extrinsic_idx: int
    event_idx: int
    timestamp: datetime
    netuid: int
    coldkey: str
    hotkey: str


class MintedAmounts(BaseModel):
    spender: str
    tao_rao: Amount
    alpha_burned: Amount
    valuation_rao: Amount
    gamma_amount: Amount


class Minted(EventBase, MintedAmounts):
    event_name: Literal["GammaMinted"] = "GammaMinted"
    daily_spend_cap: Amount | None


class Moved(EventBase):
    event_name: Literal["GammaMoved"] = "GammaMoved"
    destination_hotkey: str
    gamma_amount: Amount


class Closed(EventBase):
    event_name: Literal["GammaDepositClosed"] = "GammaDepositClosed"


class SpenderSet(EventBase):
    event_name: Literal["GammaDepositSpenderSet"] = "GammaDepositSpenderSet"
    spender: str


class CapSet(EventBase):
    event_name: Literal["GammaDepositDailySpendCapSet"] = "GammaDepositDailySpendCapSet"
    daily_spend_cap: Amount | None


class Spent(EventBase):
    event_name: Literal["GammaSpent"] = "GammaSpent"
    spender: str
    gamma_amount: Amount
    reference: str


class EmissionMinted(EventBase, MintedAmounts):
    event_name: Literal["GammaEmissionMinted"] = "GammaEmissionMinted"
    source_netuid: int
    alpha_sold: Amount


HistoryEvent = Annotated[
    Minted | Moved | Closed | SpenderSet | CapSet | Spent | EmissionMinted,
    Field(discriminator="event_name"),
]


class Coverage(BaseModel):
    source: Literal["indexed"] = "indexed"
    observed_through: int | None


class History(SnapshotResponse):
    coverage: Coverage
    events: list[HistoryEvent]
    next_cursor: str | None
