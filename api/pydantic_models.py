from __future__ import annotations

import json
from datetime import date, datetime
from typing import Optional, Any, NamedTuple, Literal

from pydantic import BaseModel, Field, field_validator, ConfigDict
from scalecodec import ss58_encode


def convert_account_id(account_id: str | list[list[int]]) -> str:
    if isinstance(account_id, (tuple, list)):
        return ss58_encode(bytes(account_id[0]), 42)
    else:
        return account_id


class AnalyticsMacroAggregated(BaseModel):
    timestamp: datetime
    sum_price: float
    average_price: float
    median_price: float
    cumsum_tao_emission: float
    sum_tao_in: float
    pct_relative: float
    total_trading_volume_tao: float
    root_tao: float
    sum_tao_in_pct: float
    root_tao_pct: float
    other_pct: float


class AnalyticsMacroAggregatedResponse(BaseModel):
    data: list[AnalyticsMacroAggregated]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class AnalyticsDynamicInfoAggregated(BaseModel):
    timestamp: datetime
    netuid: int
    price: float
    alpha_in: float
    alpha_in_emission: float
    alpha_out: float
    alpha_out_emission: float
    pending_alpha_emission: float
    pending_root_emission: float
    tao_in: float
    tao_in_emission: float


class AnalyticsDynamicInfoAggregatedResponse(BaseModel):
    data: list[AnalyticsDynamicInfoAggregated]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class FearGreedIndexData(BaseModel):
    timestamp: datetime
    sum_of_prices: float
    market_momentum: float
    volatility: float
    buying_pressure: float
    capital_flow: float
    market_strength: float
    rsi: float
    fear_greed_index: float
    sentiment: str


class RootClaimStats(BaseModel):
    timestamp: datetime
    root_tao_keep: float
    root_tao_swap: float
    num_address_keep: int


class BasketStats(BaseModel):
    timestamp: datetime
    total_nav_tao: float
    total_deposited_tao: float
    total_redeemed_tao: float
    total_root_tao: float
    num_funds: int


class BasketFund(BaseModel):
    timestamp: datetime
    hotkey: str
    name: str = ""
    shares: int
    nav_tao: float
    share_price: float
    deposited_tao: float
    redeemed_tao: float
    num_holdings: int = 0


class BasketHoldingItem(BaseModel):
    netuid: int
    alpha: float
    tao_value: float
    pct_of_nav: float


class BasketNavPoint(BaseModel):
    timestamp: datetime
    nav_tao: float
    share_price: float


class ValidatorBasketResponse(BaseModel):
    fund: BasketFund
    holdings: list[BasketHoldingItem]
    nav_history: list[BasketNavPoint]


class AnalyticsSubnetsAggregated(BaseModel):
    timestamp: datetime
    netuid: int
    buy_volume_tao: float
    sell_volume_tao: float
    net_volume_tao: float
    buy_volume_alpha: float
    sell_volume_alpha: float
    net_volume_alpha: float


class AnalyticsSubnetsAggregatedResponse(BaseModel):
    data: list[AnalyticsSubnetsAggregated]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class SubnetHolders(BaseModel):
    coldkey: str
    total_alpha_stake: float
    pct: float
    total_tao_stake: float
    total_usd_stake: float
    identity: str
    realized_pnl_tao: float
    unrealized_pnl_tao: float
    net_volume_tao_1h: float
    net_volume_tao_24h: float
    net_volume_tao_7d: float
    net_volume_tao_1m: float
    net_volume_tao_3m: float


class SubnetHolder(SubnetHolders):
    # Position by total_alpha_stake among the subnet's holders (ties share a
    # rank), whatever the page's sort order.
    rank: int


class SubnetHoldersPage(BaseModel):
    data: list[SubnetHolder]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class SubnetHoldersIdentityShare(BaseModel):
    identity: str
    holder_count: int
    total_alpha_stake: float
    pct: float


class SubnetTopHolder(BaseModel):
    coldkey: str
    identity: str
    total_alpha_stake: float
    pct: float


class SubnetHoldersAbsMax(BaseModel):
    realized_pnl_tao: float
    unrealized_pnl_tao: float
    net_volume_tao_1h: float
    net_volume_tao_24h: float
    net_volume_tao_7d: float
    net_volume_tao_1m: float
    net_volume_tao_3m: float


class SubnetHoldersSummary(BaseModel):
    netuid: int
    holder_count: int
    total_alpha_stake: float
    total_tao_stake: float
    total_usd_stake: float
    by_identity: list[SubnetHoldersIdentityShare]
    top_holders: list[SubnetTopHolder]
    others_alpha_stake: float
    others_pct: float
    # Largest absolute value of each PnL and net volume column across the subnet.
    abs_max: SubnetHoldersAbsMax


class AnalyticsSubnetsInfo(BaseModel):
    netuid: int
    network_registered_at: int
    owner_coldkey: str
    owner_hotkey: str
    tempo: int
    price: float
    tao_in: float
    alpha_in: float
    alpha_out: float
    subnet_name: str
    github_repo: str
    subnet_contact: str
    subnet_url: str
    subnet_website: str
    discord: str
    additional: str
    description: str = ""
    logo_url: str = ""
    symbol: str
    # root_tao * 0.18 / (root_tao * 0.18 + alpha_in + alpha_out): root TAO's
    # weight in this subnet's emission. Root stakers are paid
    # min(validator_emission, 0.41 * root_prop) of each block's alpha emission.
    root_prop: float
    # Etao emission split (subtensor spec 480+): owner-settable fractions of
    # each block's alpha emission. None until migration 034 + the ETL that
    # emits them are deployed; a real 0 % owner share (SN8) is 0.0.
    owner_emission: Optional[float] = None
    validator_emission: Optional[float] = None
    miner_emission: Optional[float] = None
    # min(validator_emission, 0.41 * root_prop): what root TAO stakers receive,
    # paid off the top of the validator slot. Alpha validators receive
    # validator_share_after_root = validator_emission - root_share.
    root_share: Optional[float] = None
    validator_share_after_root: Optional[float] = None
    # 0.41 * root_prop > validator_emission: alpha validators receive nothing.
    root_capped: Optional[bool] = None
    # Created through a subnet lease: the owner share cannot drop below 18 %.
    created_via_lease: Optional[bool] = None


class SubnetTransaction(BaseModel):
    timestamp: datetime
    netuid: int
    price: float
    event_id: str
    coldkey: str
    hotkey: str
    amount_in: float
    amount_out: float
    extrinsics: str
    # 'trade' | 'move' | 'transfer' — same-netuid stake moves/transfers stay
    # in history but are not market trades (no AMM swap since spec 297).
    op_type: str = "trade"


class SubnetTransactionsResponse(BaseModel):
    data: list[SubnetTransaction]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class AnalyticsSubnetsMarketcap(BaseModel):
    timestamp: datetime
    netuid: int
    tao_price_usd: float
    alpha_price: float
    alpha_price_usd: float
    alpha_mc: float
    alpha_mc_usd: float
    alpha_fdv: float
    alpha_fdv_usd: float


class AnalyticsSubnetsMarketCapResponse(BaseModel):
    data: list[AnalyticsSubnetsMarketcap]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class AlphaAPY(BaseModel):
    timestamp: datetime
    netuid: int
    hotkey: str
    validator_name: str
    alpha_apy: float
    vtrust: float
    alpha_dividends_per_hotkey: float
    alpha_stake: float
    nominated_stake: float


class AlphaAPYResponse(BaseModel):
    data: list[AlphaAPY]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class AlphaAPYObservation(BaseModel):
    """One APY observation of one validator (the /api/v1 contract)."""

    timestamp: datetime = Field(
        description="When this observation was taken (UTC, block timestamp)"
    )
    netuid: int
    hotkey: str
    validator_name: str
    alpha_apy: Optional[float] = Field(
        description=(
            "Annualised yield in percent (6.9 means 6.9%). null when the APY "
            "could not be calculated for this observation; a real 0% is 0."
        )
    )
    vtrust: float
    alpha_dividends_per_hotkey: float
    alpha_stake: float
    nominated_stake: float


class AlphaAPYObservationResponse(BaseModel):
    data: list[AlphaAPYObservation]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class EstimatedRootAPY(BaseModel):
    timestamp: datetime
    root_emission: float
    est_apy: float = Field(
        description="Estimated root APR in percent: the interval's root dividends scaled to a year over the TAO staked on root. A simple rate (root stake does not compound); the field name is historical."
    )


class EstimatedRootAPYResponse(BaseModel):
    data: list[EstimatedRootAPY]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class SubnetScreenerInfo(BaseModel):
    netuid: int
    subnet_name: str
    price: float
    alpha_in: float
    alpha_out: float
    tao_in: float
    # Circulating Alpha = TotalAlphaStaked (alpha_out until the ETL emits it).
    alpha_circ: float
    # TotalAlphaStaked itself, with no alpha_out fallback: None until migration
    # 036 + the ETL that emits it are deployed.
    total_alpha_staked: Optional[float] = None
    # alpha_in + alpha_out: everything the pool has emitted, protocol-owned and
    # burned Alpha included. None until migration 032 adds the column; a
    # required field would drop every screener row on a database without it.
    alpha_issued: Optional[float] = None
    # Alpha burned, from the chain's AlphaAssets.AlphaBurned counter (issue
    # #1462). None until migration 036 + the ETL that emits it are deployed.
    alpha_burned: Optional[float] = None
    # Alpha Distribution Ratio (issue #903): (TotalAlphaStaked +
    # SubnetProtocolAlpha) / SubnetAlphaIn, plus 1 for subnets registered from
    # block 8334450. None until migration 037 + the ETL supply inputs are
    # deployed, or while alpha_in is 0.
    adr: Optional[float] = None
    # price / adr: what a dissolution pays per alpha, in TAO. None while adr
    # is None or 0.
    liquidation_price: Optional[float] = None
    # Total supply market cap. Same value as `total_market_cap_tao` once that
    # is populated. Before that, the legacy price * (alpha_in + alpha_out).
    market_cap_tao: float
    # price * TotalAlphaStaked, and price * (SubnetAlphaIn + TotalAlphaStaked +
    # SubnetProtocolAlpha). None until migration 032 + the ETL that emits the
    # supply inputs are deployed.
    circulating_market_cap_tao: Optional[float] = None
    total_market_cap_tao: Optional[float] = None
    fdv_tao: float
    emission_pct: float
    alpha_emitted_pct: float
    buy_volume_tao_1d: float
    sell_volume_tao_1d: float
    total_volume_tao_1d: float
    price_1h_pct_change: float
    price_1d_pct_change: float
    price_7d_pct_change: float
    price_1m_pct_change: float
    buy_volume_pct_change: float
    sell_volume_pct_change: float
    total_volume_pct_change: float
    # root_tao * 0.18 / (root_tao * 0.18 + alpha_in + alpha_out): root TAO's
    # weight in this subnet's emission. Root stakers are paid
    # min(validator_emission, 0.41 * root_prop) of each block's alpha emission.
    root_prop: float
    alpha_prop: float
    # Etao emission split (subtensor spec 480+): owner-settable fractions of
    # each block's alpha emission. None until migration 034 + the ETL that
    # emits them are deployed; a real 0 % owner share (SN8) is 0.0.
    owner_emission: Optional[float] = None
    validator_emission: Optional[float] = None
    miner_emission: Optional[float] = None
    # min(validator_emission, 0.41 * root_prop): what root TAO stakers receive,
    # paid off the top of the validator slot. Alpha validators receive
    # validator_share_after_root = validator_emission - root_share.
    root_share: Optional[float] = None
    validator_share_after_root: Optional[float] = None
    # 0.41 * root_prop > validator_emission: alpha validators receive nothing.
    root_capped: Optional[bool] = None
    # Created through a subnet lease: the owner share cannot drop below 18 %.
    created_via_lease: Optional[bool] = None
    net_volume_tao_1h: float
    net_volume_tao_24h: float
    net_volume_tao_7d: float
    realized_pnl_tao: float
    unrealized_pnl_tao: float
    ath_60d: float
    atl_60d: float
    gini_coeff_top_100: float = Field(default=0)
    hhi: float
    github_repo: str
    subnet_contact: str
    subnet_url: str
    subnet_website: str
    discord: str
    additional: str
    description: str = ""
    logo_url: str = ""
    # Owner-set TAOAppv1 category/tags, decoded by the ETL from `additional`.
    # '' / [] until migration 019 + the ETL that emits them are deployed.
    category: str = ""
    tags: list[str] = Field(default_factory=list)
    owner_coldkey: str
    owner_hotkey: str
    symbol: str


class TaoCoinMetrics(BaseModel):
    timestamp: datetime
    price: float
    market_cap: float
    max_supply: float
    circulating_supply: float
    total_supply: float
    volume_24h: float
    volume_change_24h: float
    percent_change_24h: float
    fdv: float
    max_block_number: int


class HistoricalTaoUsdPrice(BaseModel):
    timestamp: datetime
    price: float


class HistoricalTaoUsdPriceResponse(BaseModel):
    data: list[HistoricalTaoUsdPrice]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class SubnetOHLC(BaseModel):
    time_window_unix_ms: int
    open: float
    high: float
    low: float
    close: float
    volume: float


class SubnetOHLCResponse(BaseModel):
    data: list[SubnetOHLC]


class UserPortfolioBalance(BaseModel):
    timestamp: datetime
    netuid: int
    stake: float
    price: float
    dtao_value: float
    tao_balance: float
    tao_price: float


# Legacy /portfolio/allocation row: subnet-level PNL duplicated onto every
# hotkey position. Kept for v1 compatibility; use the v2 endpoint instead.
class StakeInfo(BaseModel):
    coldkey: str
    hotkey: str
    validator_name: str
    netuid: int
    stake: float
    tao_staked: float
    # Chain block the (stake, free-balance) snapshot was read at; 0 for rows
    # written before block pinning was introduced.
    block_number: int = 0
    pnl_24h_tao: float
    price_change_pct_24h: float
    realized_pnl_tao: float
    unrealized_pnl_tao: float
    unrealized_pnl_pct: float
    reward_earnings_tao: float
    total_pnl_tao: float
    current_avg_buy_price: float
    total_alpha_bought: float
    total_alpha_sold: float
    total_tao_spent: float
    total_tao_received: float


class AllocationPosition(BaseModel):
    coldkey: str
    hotkey: str
    validator_name: str
    netuid: int
    stake: float
    tao_staked: float
    # Chain block the (stake, free-balance) snapshot was read at; 0 for rows
    # written before block pinning was introduced.
    block_number: int = 0
    # Validator APY for this hotkey on this subnet, in percent. None when
    # there is no finite reading in the last 2 days, or the lookup failed.
    # A missing row is not 0%: some dividend-paying hotkeys have no APY row.
    alpha_apy: Optional[float] = None


class SubnetPnl(BaseModel):
    netuid: int
    pnl_24h_tao: float
    price_change_pct_24h: float
    realized_pnl_tao: float
    unrealized_pnl_tao: float
    unrealized_pnl_pct: float
    reward_earnings_tao: float
    total_pnl_tao: float
    current_avg_buy_price: float
    total_alpha_bought: float
    total_alpha_sold: float
    total_tao_spent: float
    total_tao_received: float
    # Stake-weighted APY of this holding, in percent. Hotkeys with no
    # fresh reading are left out of the weight. None when every hotkey
    # is unknown or the lookup failed.
    apy: Optional[float] = None
    # Rank among subnet holders by alpha stake (1 = largest). None for root
    # (serving.subnet_holders records netuid > 0 only), the free-balance row,
    # and when the coldkey is absent from the holders table.
    holder_rank: Optional[int] = None
    holder_count: Optional[int] = None


class PortfolioPnlTotals(BaseModel):
    pnl_24h_tao: float
    realized_pnl_tao: float
    unrealized_pnl_tao: float
    reward_earnings_tao: float
    total_pnl_tao: float
    total_tao_spent: float
    total_tao_received: float


class PortfolioAllocationResponse(BaseModel):
    # PNL is tracked per (coldkey, netuid), not per hotkey, so it lives in
    # totals_by_subnet; summing a PNL field across positions would double-count.
    positions: list[AllocationPosition]
    totals_by_subnet: list[SubnetPnl]
    portfolio_total: PortfolioPnlTotals


class HistoricalStakeInfo(BaseModel):
    timestamp: datetime
    netuid: int
    coldkey: str
    stake: float
    value_tao: float
    value_usd: float
    completed: bool


class UserTransactions(BaseModel):
    timestamp: datetime
    netuid: int
    price: float
    event_id: str
    coldkey: str
    hotkey: str
    amount_in: float
    amount_out: float
    extrinsics: str
    # 'trade' | 'move' | 'transfer' — same-netuid stake moves/transfers stay
    # in history but are not market trades (no AMM swap since spec 297).
    op_type: str = "trade"


class UserTransactionsResponse(BaseModel):
    data: list[UserTransactions]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class Row(NamedTuple):
    """
    NamedTuple that represents a row from the Events table in the database
    """

    timestamp: datetime  # U64
    block: int  # U64
    extrinsic_idx: int  # U16
    event_idx: int  # U16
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
    target_netuid: Optional[str] = None  # U16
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


# timestamp, netuid, stake, dTao value, free balance
AccountingBalance = tuple[int, int, float, float, float]


class AccountingBalanceResponse(BaseModel):
    data: list[AccountingBalance]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]
    header: tuple[str, str, str, str, str] = (
        "timestamp",
        "netuid",
        "stake",
        "dtao_value",
        "free_balance",
    )


class AccountingSpotStake(BaseModel):
    netuid: int
    hotkey: str
    stake: int
    locked: int
    emission: int
    tao_emission: int
    drain: int
    subnet_token_price: Optional[int] = None


class AccountingSpotBalanceResponse(BaseModel):
    stake: list[AccountingSpotStake]
    free: int
    reserved: int
    frozen: int


class AlphaPriceAtBlock(BaseModel):
    block: int
    netuid: int
    price: int


# timestamp, block, extrinsic_idx, from, to, amount, fee, alpha, origin_netuid, destination_netuid, transaction_type
Accounting = tuple[
    int,  # timestamp
    int,  # block
    int,  # extrinsic_idx
    Optional[str],
    Optional[str],
    Optional[int],
    Optional[int],
    Optional[int],
    Optional[int],
    Optional[int],
    str,
]


class AccountingResponse(BaseModel):
    data: list[Accounting]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]
    header: tuple[str, str, str, str, str, str, str, str, str, str, str] = (
        "timestamp",
        "block",
        "extrinsic_idx",
        "from",
        "to",
        "amount",
        "fee",
        "alpha",
        "origin_netuid",
        "destination_netuid",
        "transaction_type",
    )


class AccountingEmission(BaseModel):
    timestamp: int  # unix epoch time
    block: int
    netuid: int
    hotkey: str
    coldkey: str
    amount: int
    price: float


class AccountingEmissionResponse(BaseModel):
    data: list[AccountingEmission]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]
    header: tuple[str, str, str, str, str, str, str] = (
        "timestamp",
        "block",
        "netuid",
        "hotkey",
        "coldkey",
        "amount",
        "price",
    )


class Transfer(BaseModel):
    transfer_from: str
    transfer_to: str
    amount: int

    @classmethod
    def from_event(
        cls, events_data: dict[str, str | int | list[list[int]]], address: Optional[str]
    ) -> Transfer:
        return cls(
            transfer_from=convert_account_id(events_data["from"]),
            transfer_to=convert_account_id(events_data["to"]),
            amount=events_data["amount"],
        )

    @classmethod
    def from_row(cls, row: Row):
        return cls(
            transfer_from=row.coldkey,
            transfer_to=row.target_coldkey,
            amount=row.tao,
        )

    def to_accounting(self) -> tuple[str, str, int, None, None, None, None]:
        return self.transfer_from, self.transfer_to, self.amount, None, None, None, None


class UserTransfers(Transfer):
    timestamp: datetime
    block: int
    extrinsic_idx: int
    amount: float  # Override to accept float values from database


class UserTransfersResponse(BaseModel):
    data: list[UserTransfers]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class Withdraw(BaseModel):
    who: str
    amount: int

    @classmethod
    def from_event(
        cls, events_data: dict[str, str | int | list[list[int]]], address: Optional[str]
    ) -> Withdraw:
        return cls(
            who=convert_account_id(events_data["who"]),
            amount=events_data["amount"],
        )

    @classmethod
    def from_row(cls, row: Row) -> Withdraw:
        return cls(who=row.coldkey, amount=row.tao)


class TransactionFeePaid(BaseModel):
    who: str
    total_amount: int
    actual_fee: int
    tip: int

    @classmethod
    def from_event(
        cls, events_data: dict[str, str | int | list[list[int]]], address: Optional[str]
    ) -> TransactionFeePaid:
        total_amount = events_data["actual_fee"] + events_data["tip"]
        return cls(
            who=convert_account_id(events_data["who"]),
            actual_fee=events_data["actual_fee"],
            tip=events_data["tip"],
            total_amount=total_amount,
        )

    @classmethod
    def from_row(cls, row: Row) -> TransactionFeePaid:
        actual_fee = int(row.fee or 0)
        tip = int(row.tao or 0)
        total_amount = actual_fee + tip
        return cls(
            who=row.coldkey, total_amount=total_amount, actual_fee=actual_fee, tip=tip
        )

    def to_accounting(self) -> tuple[str, None, int, int, None, None, None]:
        return self.who, None, self.tip, self.actual_fee, None, None, None


class StakeAddedOrRemoved(BaseModel):
    coldkey: str
    hotkey: str
    tao: int
    alpha: Optional[int]
    netuid: int
    fee_paid: Optional[int]

    @classmethod
    def from_event(
        cls, events_data: list[str | int | list[list[int]]], address: Optional[str]
    ) -> StakeAddedOrRemoved:
        if len(events_data) == 6:
            coldkey = convert_account_id(events_data[1])
            hotkey = convert_account_id(events_data[0])
            tao = events_data[2]
            alpha = events_data[3]
            netuid = events_data[4]
            fee_paid = events_data[5]
        elif len(events_data) == 5:
            coldkey = convert_account_id(events_data[1])
            hotkey = convert_account_id(events_data[0])
            tao = events_data[2]
            alpha = events_data[3]
            fee_paid = None
            netuid = events_data[4]
        elif len(events_data) == 2:
            coldkey = address
            hotkey = convert_account_id(events_data[0])
            tao = events_data[1]
            alpha = None
            netuid = 0  # pre-dTAO all stakes were to root
            fee_paid = None
        else:
            raise ValueError(
                f"StakeAddedOrRemoved events data length {len(events_data)}, {events_data}"
            )
        return cls(
            coldkey=coldkey,
            hotkey=hotkey,
            netuid=netuid,
            tao=tao,
            alpha=alpha,
            fee_paid=fee_paid,
        )

    @classmethod
    def from_row(cls, row):
        return cls(
            coldkey=row.coldkey,
            hotkey=row.hotkey,
            tao=row.tao,
            alpha=row.alpha,
            netuid=row.netuid,
            fee_paid=row.fee,
        )

    def to_accounting(self) -> tuple[str, str, int, int, Optional[int], None, int]:
        return (
            self.coldkey,
            self.coldkey,
            self.tao,
            self.fee_paid,
            self.alpha,
            None,
            self.netuid,
        )


class StakeSwapped(BaseModel):
    coldkey: str
    hotkey: str
    origin_netuid: int
    destination_netuid: int
    tao_moved: int

    @classmethod
    def from_event(
        cls, events_data: list[str, str | int | list[list[int]]], address: Optional[str]
    ) -> StakeSwapped:
        return cls(
            coldkey=convert_account_id(events_data[0]),
            hotkey=convert_account_id(events_data[1]),
            origin_netuid=events_data[2],
            destination_netuid=events_data[3],
            tao_moved=events_data[4],
        )

    @classmethod
    def from_row(cls, row):
        return cls(
            coldkey=row.coldkey,
            hotkey=row.hotkey,
            origin_netuid=row.netuid,
            destination_netuid=row.target_netuid,
            tao_moved=row.tao,
        )

    def to_accounting(self) -> tuple[str, str, int, None, None, int, int]:
        return (
            self.coldkey,
            self.coldkey,
            self.tao_moved,
            None,
            None,
            self.origin_netuid,
            self.destination_netuid,
        )


class StakeMoved(BaseModel):
    coldkey: str
    origin_hotkey: str
    origin_netuid: int
    destination_hotkey: str
    destination_netuid: int
    tao_moved: int

    @classmethod
    def from_event(
        cls, events_data: list[str, str | int | list[list[int]]], address: Optional[str]
    ) -> StakeMoved:
        return cls(
            coldkey=convert_account_id(events_data[0]),
            origin_hotkey=convert_account_id(events_data[1]),
            origin_netuid=events_data[2],
            destination_hotkey=convert_account_id(events_data[3]),
            destination_netuid=events_data[4],
            tao_moved=events_data[5],
        )

    @classmethod
    def from_row(cls, row: Row) -> StakeMoved:
        return cls(
            coldkey=row.coldkey,
            origin_hotkey=row.hotkey,
            origin_netuid=row.netuid,
            destination_hotkey=row.target_hotkey,
            destination_netuid=row.target_netuid,
            tao_moved=row.tao,
        )

    def to_accounting(self) -> tuple[str, str, int, None, None, int, int]:
        # TODO confirm with cryptoworth
        return (
            self.coldkey,
            self.coldkey,
            self.tao_moved,
            None,
            None,
            self.origin_netuid,
            self.destination_netuid,
        )


class UserStakeMoved(StakeMoved):
    timestamp: datetime
    block: int
    extrinsic_idx: int
    tao_moved: float


class UserStakeMovedResponse(BaseModel):
    data: list[UserStakeMoved]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class StakeTransferred(BaseModel):
    coldkey: str
    destination_coldkey: str
    hotkey: str
    origin_netuid: int
    destination_netuid: int
    tao_moved: int

    @classmethod
    def from_event(
        cls, events_data: list[str | int | list[list[int]]], address: Optional[str]
    ) -> StakeTransferred:
        return cls(
            coldkey=convert_account_id(events_data[0]),
            destination_coldkey=convert_account_id(events_data[1]),
            hotkey=convert_account_id(events_data[2]),
            origin_netuid=events_data[3],
            destination_netuid=events_data[4],
            tao_moved=events_data[5],
        )

    @classmethod
    def from_row(cls, row: Row):
        return cls(
            coldkey=row.coldkey,
            destination_coldkey=row.target_coldkey,
            hotkey=row.hotkey,
            origin_netuid=row.netuid,
            destination_netuid=row.target_netuid,
            tao_moved=row.tao,
        )

    def to_accounting(self) -> tuple[str, str, int, None, None, int, int]:
        return (
            self.coldkey,
            self.destination_coldkey,
            self.tao_moved,
            None,
            None,
            self.origin_netuid,
            self.destination_netuid,
        )


class UserStakeTransfers(StakeTransferred):
    timestamp: datetime
    block: int
    extrinsic_idx: int
    tao_moved: float


class UserStakeTransfersResponse(BaseModel):
    data: list[UserStakeTransfers]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class NeuronRegistered(BaseModel):
    netuid: int
    uid: int
    hotkey: str

    @classmethod
    def from_event(
        cls, events_data: list[str | int | list[list[int]]], address: Optional[str]
    ):
        return cls(
            netuid=events_data[0],
            uid=events_data[1],
            hotkey=convert_account_id(events_data[2]),
        )

    @classmethod
    def from_row(cls, row: Row) -> NeuronRegistered:
        return cls(
            netuid=row.netuid,
            uid=row.uid,
            hotkey=row.hotkey,
        )

    def to_accounting(self) -> tuple[str, str, None, None, None, None, int]:
        return self.hotkey, str(self.uid), None, None, None, None, self.netuid


class RootClaimedEvent(BaseModel):
    """Aggregate root claim: TAO redeemed from all baskets and staked to root."""

    coldkey: str
    tao: Optional[int]  # rao; None for pre-spec-441 events

    @classmethod
    def from_row(cls, row: Row) -> RootClaimedEvent:
        return cls(coldkey=row.coldkey, tao=row.tao)


class BasketClaimedEvent(BaseModel):
    """Per-validator basket redemption realized during a root claim."""

    hotkey: str
    coldkey: str
    tao: int  # rao

    @classmethod
    def from_row(cls, row: Row) -> BasketClaimedEvent:
        return cls(hotkey=row.hotkey, coldkey=row.coldkey, tao=row.tao)


class BasketStakedInEvent(BaseModel):
    """Direct TAO deposit into a validator's beta basket (stake_into_basket)."""

    hotkey: str
    coldkey: str
    tao: int  # rao taken from the staker's balance
    value: int  # realizable NAV added (share mint basis), rao
    shares: int  # fund shares granted

    @classmethod
    def from_row(cls, row: Row) -> BasketStakedInEvent:
        return cls(
            hotkey=row.hotkey,
            coldkey=row.coldkey,
            tao=row.tao,
            value=row.i64_1,
            shares=row.alpha,
        )


class UserEvent(BaseModel):
    event_id: str
    timestamp: datetime
    event: (
        Transfer
        | Withdraw
        | TransactionFeePaid
        | StakeMoved
        | StakeAddedOrRemoved
        | StakeSwapped
        | StakeTransferred
        | RootClaimedEvent
        | BasketClaimedEvent
        | BasketStakedInEvent
    )


class UserEventsResponse(BaseModel):
    data: list[UserEvent]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class EventsResponse(BaseModel):
    data: list[dict[str, Any]]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


class EstimatedRootApy(BaseModel):
    timestamp: datetime = Field(description="UTC timestamp of the data point")
    root_emission: float = Field(description="Number of TAO emitted to Root stakers")
    est_apy: float = Field(
        description="Estimated root APR in percent, extrapolated from the past hour (root dividends * 8760 / root TAO). A simple rate; the field name is historical."
    )


class EstimatedRootApyResponse(BaseModel):
    data: list[EstimatedRootApy] = Field(description="List of data points")
    total: int = Field(description="Total number of records matching the query")
    page: int = Field(description="Current page number")
    page_size: int = Field(description="Number of items per page")
    next_page: Optional[int] = Field(
        description="Next page number, null if no more pages"
    )


class PriceSustainability(BaseModel):
    netuid: int
    tao_needed: float


class PriceSustainabilityResponse(BaseModel):
    data: list[PriceSustainability]


class MCPFeedbackRequest(BaseModel):
    timestamp: str
    walletAddress: str
    userQuery: str
    response: str
    toolsUsed: Optional[list[str]]
    paramsUsed: Optional[list[dict]]
    modelUsed: str
    feedback: str
    sessionMemory: Optional[dict] = None


# Savant Chat Session Models
class SessionCreateRequest(BaseModel):
    wallet_address: str
    user_query: str
    session_memory: Optional[dict] = (
        None  # Optional session memory to include on creation
    )


class SessionMemoryUpdateRequest(BaseModel):
    """Request model for updating session memory."""

    model_config = ConfigDict(extra="allow")  # Allow extra fields for flexibility

    entities: Optional[dict] = None  # Contains coldkeys, netuids, etc.
    summary: Optional[dict] = None  # Contains user_intent, turn_summaries, etc.
    turn_count: Optional[int] = None
    last_summary_turn: Optional[int] = None


class SessionResponse(BaseModel):
    session_id: str
    wallet_address: str
    session_title: str
    created_at: str
    updated_at: str


class MessageCreateRequest(BaseModel):
    wallet_address: str
    content: str
    role: str  # 'user' or 'assistant'
    model_used: str = ""
    tools_used: list[str] = []
    params_used: list[dict] = []


class MessageResponse(BaseModel):
    message_id: str
    role: str
    content: str
    timestamp: str
    sequence_number: int
    model_used: str = ""
    tools_used: list[str] = []
    params_used: list[dict] = []
    user_feedback: str = ""


class SessionListResponse(BaseModel):
    sessions: list[SessionResponse]
    total_count: int


class MessageListResponse(BaseModel):
    messages: list[MessageResponse]
    session_title: Optional[str] = None
    session_memory: Optional[dict] = None  # For combined messages + memory fetch


class ShareInfoResponse(BaseModel):
    share_id: str
    session_id: str
    session_title: str
    message_count: int
    is_active: bool
    created_at: str


class PriceAlert(BaseModel):
    id: str
    netuid: int
    subnetName: str
    metric: str  # 'price', 'total_volume_pct_change', 'price_1h_pct_change', 'price_1d_pct_change', 'ath_60d', 'atl_60d'
    condition: str  # 'above' or 'below'
    targetValue: float
    currentValue: Optional[float] = None
    isActive: bool
    isTriggered: bool
    createdAt: str
    triggeredAt: Optional[str] = None


class PriceAlertSubscriptionRequest(BaseModel):
    endpoint: str
    p256dh: str
    auth: str
    alerts: list[PriceAlert]


class PriceAlertSubscriptionResponse(BaseModel):
    success: bool
    message: str


# Mobile Alerts Models
MobileAlertMetric = Literal[
    "price",
    "total_volume_pct_change",
    "price_1h_pct_change",
    "price_1d_pct_change",
    "ath_60d",
    "atl_60d",
]
MobileAlertCondition = Literal["above", "below"]
MobilePlatform = Literal["ios", "android"]


class RegisterDeviceRequest(BaseModel):
    device_id: str
    expo_push_token: str
    platform: MobilePlatform
    app_version: Optional[str] = ""


class RegisterDeviceResponse(BaseModel):
    success: bool
    message: str


class MobileAlert(BaseModel):
    id: str
    device_id: str
    netuid: int
    metric: MobileAlertMetric
    condition: MobileAlertCondition
    target_value: float
    is_enabled: bool = True


class CreateMobileAlertRequest(BaseModel):
    id: str
    device_id: str
    netuid: int
    metric: MobileAlertMetric
    condition: MobileAlertCondition
    target_value: float


class UpdateMobileAlertRequest(BaseModel):
    is_enabled: Optional[bool] = None
    target_value: Optional[float] = None
    condition: Optional[MobileAlertCondition] = None


class MobileAlertResponse(BaseModel):
    success: bool
    message: str
    alert: Optional[MobileAlert] = None


class MobileAlertsListResponse(BaseModel):
    success: bool
    alerts: list[MobileAlert]


# TradingView Storage Models
class ChartData(BaseModel):
    name: str
    content: str
    symbol: Optional[str] = None
    resolution: Optional[str] = None


class ChartInfo(BaseModel):
    id: str
    name: str
    symbol: Optional[str] = None
    resolution: Optional[str] = None
    timestamp: int


class ChartListResponse(BaseModel):
    status: str = "ok"
    data: list[ChartInfo]


class ChartSaveResponse(BaseModel):
    status: str = "ok"
    id: str


class ChartLoadResponse(BaseModel):
    status: str = "ok"
    data: dict[str, Any]


class ErrorResponse(BaseModel):
    status: str = "error"
    message: str


class ProxyGenerateRequest(BaseModel):
    controllerAccount: str = Field(
        ..., min_length=47, description="SS58 address of the controller account"
    )
    proxyType: str = Field(
        "Staking",
        pattern="^Staking$",
        description="Type of proxy (only 'Staking' supported)",
    )
    delay: int = Field(0, ge=0, description="Delay in blocks (default 0)")


class ProxyGenerateResponse(BaseModel):
    proxyAccountAddress: Optional[str]
    isNewAccount: bool


class TWAPOrderCreateRequest(BaseModel):
    controller_account: str = Field(
        ...,
        description="Controller account address; must match the authenticated wallet",
    )
    proxy_account: Optional[str] = Field(
        None,
        description="Deprecated and ignored; the proxy is resolved server-side "
        "from the authenticated controller",
    )
    netuid: int = Field(..., ge=0, description="Subnet ID")
    direction: str = Field(..., description="Order direction: 'buy' or 'sell'")
    total_amount: float = Field(..., gt=0, description="Total amount to trade")
    frequency: str = Field(
        ..., description="Frequency (e.g., '1m', '5m', '10m', '30m')"
    )
    running_time_minutes: int = Field(
        ..., gt=0, description="Total running time in minutes"
    )
    validator_hotkey: Optional[str] = Field(
        None, description="Specific validator hotkey"
    )


class TWAPOrderUpdateRequest(BaseModel):
    # Progress counters (completed_orders/remaining_orders) are owned by the
    # order executor, which writes to ClickHouse directly; they are not
    # user-updatable through the API.
    status: Optional[str] = Field(None, description="Order status")
    end_time: Optional[datetime] = Field(None, description="Actual end time")


class TWAPOrderResponse(BaseModel):
    id: str
    controller_account: str
    proxy_account: str
    netuid: int
    direction: str
    total_amount: float
    frequency: str
    running_time_minutes: int
    start_time: datetime
    end_time: Optional[datetime]
    total_orders: int
    completed_orders: int
    remaining_orders: int
    status: str
    validator_hotkey: Optional[str]
    last_execution: Optional[datetime]
    average_filled_price: Optional[float]


class MetagraphItem(BaseModel):
    block_number: int
    netuid: int
    uid: int
    hotkey: str
    coldkey: str
    validator_trust: float
    trust: float
    stake: float
    tao_stake: float
    alpha_stake: float
    dividend: float
    incentive: float
    emission: float
    tao_dividends_per_hotkey: float
    alpha_dividends_per_hotkey: float
    nominated_stake: float


class ValidatorIdentity(BaseModel):
    hotkey: str
    name: str


class ColdkeyIdentity(BaseModel):
    """GET /coldkey_identities row: the on-chain identity keyed by the coldkey
    that set it, for coldkeys that own no hotkey."""

    coldkey: str
    name: str
    image: str = Field(
        "", description="Identity logo URL (on-chain `image`), '' when unset"
    )


class ValidatorIdentityWithImage(ValidatorIdentity):
    """GET /validator_identities row. Kept off the base model: ValidatorStakeInfo
    inherits it for the stakes endpoints, whose queries do not select the image."""

    image: str = Field(
        "", description="Identity logo URL (on-chain `image`), '' when unset"
    )


class CallArg(BaseModel):
    name: str = Field(description="Name of the argument")
    type_: str = Field(description="Type of the argument")
    value: str = Field(description="String value of the argument")


class Extrinsic(BaseModel):
    timestamp: datetime = Field(description="Block timestamp")
    block_number: int = Field(description="Block number containing this extrinsic")
    address: str = Field(description="Address that initiated the extrinsic")
    raw_signature: str = Field(description="Raw signature of the extrinsic")
    call_function: str = Field(description="Function name called in the extrinsic")
    call_module: str = Field(description="Module/pallet name for the extrinsic")
    extrinsic_index: int = Field(description="Index of extrinsic within the block")
    extrinsic_hash: str = Field(description="Hash of the extrinsic")
    extrinsic_length: int = Field(description="Length of the extrinsic in bytes")
    call_args: list[CallArg] = Field(
        default_factory=list, description="Arguments of the extrinsic"
    )
    call_raw: Optional[str] = Field(None, description="Raw hex-string of the extrinsic")
    success: Optional[bool] = Field(
        None,
        description="Whether the extrinsic executed successfully (from the "
        "ExtrinsicSuccess/ExtrinsicFailed event). Null when the indexer has "
        "no verdict event for it",
    )


class BlockInfo(BaseModel):
    block_number: int
    block_hash: str
    timestamp: datetime


class BlockDetailedInfo(BaseModel):
    block_number: int
    block_hash: str
    timestamp: datetime
    events_count: int
    extrinsics_count: int


class SocialAnalyticsResult(BaseModel):
    analysis_id: str
    netuid: int
    server_id: str
    channel_id: str
    analysis_timestamp: datetime
    block_number: int
    messages_analyzed: int
    analysis_json: dict
    unique_authors: int
    total_messages: int
    x_tweets: list[dict] = []


class SocialAnalyticsSummary(BaseModel):
    netuid: int
    latest_unique_authors: int
    latest_total_messages: int
    last_analysis_timestamp: datetime
    total_analyses_24h: int


class SocialSource(BaseModel):
    message_id: str
    url: str


class SocialDigestPoint(BaseModel):
    text: str
    sources: list[SocialSource]


class SocialDigest(BaseModel):
    """One subnet's Discord channel summarized for one UTC day."""

    netuid: int
    day: date
    status: Literal["ok", "quiet"]
    headline: str
    points: list[SocialDigestPoint]
    total_messages: int
    unique_authors: int


class SocialSummaryItem(BaseModel):
    """A subnet's latest 'ok' digest, whatever its age."""

    netuid: int
    day: date
    headline: str
    total_messages: int
    unique_authors: int


class XPost(BaseModel):
    post_id: str
    username: str
    display_name: str
    text: str
    created_at: datetime
    url: str
    profile_image_url: str


class NetworkNode(BaseModel):
    """Network node representing a coldkey address."""

    address: str


class NetworkEdge(BaseModel):
    """Network edge representing a directed interaction between addresses."""

    from_address: str
    to_address: str
    type: str  # "transfer" or "stake_transfer"


class NetworkGraph(BaseModel):
    """Network graph response containing nodes and edges."""

    nodes: list[NetworkNode]
    edges: list[NetworkEdge]


class ValidatorStakeInfo(ValidatorIdentity):
    netuid: int
    stake: float


class ValidatorStakeInfoV1(ValidatorStakeInfo):
    updated_at: datetime = Field(
        description="When this stake was last observed by the snapshot job (UTC)"
    )


class SubnetIdentityChange(BaseModel):
    block: int
    netuid: int
    sn_name: str
    sn_info: dict

    @field_validator("sn_name", mode="before")
    @classmethod
    def strip_sn_name(cls, v):
        return v.strip() if isinstance(v, str) else v

    @field_validator("sn_info", mode="before")
    @classmethod
    def parse_json_string(cls, v):
        if isinstance(v, str):
            try:
                parsed = json.loads(v)
            except json.JSONDecodeError:
                return {}
            # On-chain identity values carry padding/whitespace. Strip it here
            # so every consumer of /identity-changes gets clean values
            if isinstance(parsed, dict):
                return {
                    key: value.strip() if isinstance(value, str) else value
                    for key, value in parsed.items()
                }
            return parsed
        return {}


class SubnetOwnerContent(BaseModel):
    """Decoded TAOAppv1 payload from a subnet identity's `additional` field."""

    netuid: int
    api_version: str
    encoded_bytes: int
    payload: dict


class SubnetAboutBenchmark(BaseModel):
    benchmark_description: Optional[str] = None
    benchmark_url: Optional[str] = None
    benchmark_button_text: Optional[str] = None
    benchmark_subtext: Optional[str] = None


class SubnetAboutTeamMember(BaseModel):
    name: str
    description: str
    twitter: Optional[str] = None
    linkedin: Optional[str] = None


class SubnetAboutLink(BaseModel):
    title: str
    subtitle: str
    url: str


class SubnetAboutContent(BaseModel):
    netuid: int
    title: str
    subtitle: str
    problem: str
    solution: str
    validators: str
    miners: str
    future: list[str]
    benchmark: SubnetAboutBenchmark
    team: list[SubnetAboutTeamMember]
    read_more: list[SubnetAboutLink]

    @field_validator("benchmark", mode="before")
    @classmethod
    def parse_benchmark_json(cls, v):
        if isinstance(v, str):
            try:
                data = json.loads(v)
                return data
            except json.JSONDecodeError:
                return {}
        if isinstance(v, dict):
            return v
        return {}

    @field_validator("team", mode="before")
    @classmethod
    def parse_team_json(cls, v):
        if isinstance(v, str):
            try:
                data = json.loads(v)
                return data.get("team", [])
            except json.JSONDecodeError:
                return []
        if isinstance(v, dict):
            return v.get("team", [])
        if isinstance(v, list):
            return v
        return []

    @field_validator("read_more", mode="before")
    @classmethod
    def parse_read_more_json(cls, v):
        if isinstance(v, str):
            try:
                data = json.loads(v)
                return data.get("links", [])
            except json.JSONDecodeError:
                return []
        if isinstance(v, dict):
            return v.get("links", [])
        if isinstance(v, list):
            return v
        return []


class RuntimeVersion(BaseModel):
    block: int
    timestamp: datetime
    block_hash: str
    specVersion: int
    release_url: Optional[str] = None
    contributors: Optional[str] = None


class SubtensorErrorEntry(BaseModel):
    index: int
    error: str
    description: str


class RuntimeErrorEntry(BaseModel):
    pallet_index: int
    pallet: str
    error_index: int
    error: str
    description: str


class RuntimeErrors(BaseModel):
    spec_version: int
    errors: list[RuntimeErrorEntry]


class LastRootClaim(BaseModel):
    block: int
    event_idx: int
    timestamp: datetime
    tao: Optional[int] = None  # rao claimed; None for pre-spec-441 events


class LastRootClaimResponse(BaseModel):
    data: list[LastRootClaim]
    total: int


# --- /api/v1 chart endpoints (public: served without an API key) ---

ChartPeriod = Literal["24h", "7d", "30d"]


class PortfolioHistoryPoint(BaseModel):
    """Total value of one coldkey at one hourly bucket."""

    timestamp: datetime = Field(description="Start of the hourly bucket (UTC)")
    free_tao: float = Field(description="Unstaked TAO balance")
    staked_tao: float = Field(
        description="TAO value of every stake position (root TAO plus alpha at price)"
    )
    total_tao: float = Field(description="free_tao + staked_tao")
    total_usd: float = Field(description="total_tao at the TAO/USD price of the hour")
    completed: bool = Field(
        description="false while the hourly bucket is still open and may change"
    )


class PortfolioHistoryResponse(BaseModel):
    coldkey: str
    period: ChartPeriod
    interval_minutes: int
    start: datetime
    end: datetime
    data: list[PortfolioHistoryPoint]


class SubnetOHLCV1Response(BaseModel):
    netuid: int
    period: Optional[ChartPeriod] = Field(
        None, description="Echoed only when the request used the deprecated period"
    )
    interval: str = Field(description="Candle width, such as 15m, 1h or 1d")
    interval_minutes: int
    start: datetime = Field(description="First candle's bucket start (UTC)")
    end: datetime = Field(
        description="End of the window (UTC). Exclusive with interval/end/limit."
    )
    next_end: Optional[int] = Field(
        None,
        description=(
            "Unix ms to pass as `end` for the next older page. null when nothing "
            "older exists, and always null for the deprecated period form."
        ),
    )
    data: list[SubnetOHLC]


# --- Baskets as a first-class primitive (issue #1656) -----------------------

BasketPeriod = Literal["24h", "7d", "30d", "90d", "all"]
BasketInterval = Literal["1h", "1d"]
BasketEventType = Literal[
    "deposit", "buy_in", "claim", "conversion", "write_off", "swap"
]


class BasketTopHolding(BaseModel):
    netuid: int
    pct_of_nav: float


class BasketListItem(BaseModel):
    """One validator's beta basket for the /baskets list and detail header."""

    timestamp: datetime
    hotkey: str
    name: str = ""
    logo_url: str = Field("", description="Validator identity image URL, '' when unset")
    shares: int
    nav_tao: float = Field(description="Spot-marked NAV in TAO")
    realizable_nav_tao: Optional[float] = Field(
        None, description="Slippage-aware NAV in TAO (what a full redemption fetches)"
    )
    share_price: float = Field(description="Raw share price: nav_tao * 1e9 / shares")
    deposited_tao: float
    redeemed_tao: float
    num_holdings: int = 0
    num_subnets: int = Field(
        0, description="Holdings on subnets: num_holdings minus the TAO (netuid 0) slot"
    )
    top_holdings: list[BasketTopHolding] = []
    holding_netuids: list[int] = Field(
        default_factory=list,
        description="Every subnet the basket holds (the TAO slot excluded), sorted; top_holdings has only the three largest",
    )
    display_price: Optional[float] = Field(
        None, description="Index-spliced display price (TAO per display share)"
    )
    spot_price: Optional[float] = None
    stake_price: Optional[float] = None
    display_shares: Optional[float] = None
    provisional: Optional[bool] = None
    perf_24h: Optional[float] = Field(None, description="display_price change, %")
    perf_7d: Optional[float] = None
    perf_30d: Optional[float] = None
    root_apy: Optional[float] = Field(
        None,
        description="Stake APR: simple annual rate the TAO staked on root with this validator earns (mints shares; the shares compound, the stake does not)",
    )
    root_stake: Optional[float] = None
    fund_apy: Optional[float] = Field(
        None,
        description="Basket APY: the holdings' daily rates weighted over the whole NAV (TAO slot at the stake APR, no rate = 0), compounded over a year",
    )
    cash_pct: Optional[float] = Field(
        None, description="Share of NAV held as TAO (the netuid-0 slot), %"
    )
    num_holders: Optional[int] = Field(
        None, description="Stakers with owed shares above the dust floor (hourly)"
    )
    top10_pct: Optional[float] = Field(
        None, description="Share of supply held by the ten largest holders, %"
    )


class BetaIndexPoint(BaseModel):
    timestamp: datetime
    block: int
    bag_level: float
    stake_level: float


class BasketPricing(BaseModel):
    timestamp: datetime
    block: int
    spot_price: float
    display_price: float
    stake_price: float
    staker_yield: float = Field(
        description="Pending-entitlement mark; not a yield or return series"
    )
    staker_twr: float
    spot_nav_tao: float
    shares: int
    display_shares: float
    first_block: int
    provisional: bool


class BasketHoldingDetail(BaseModel):
    netuid: int
    alpha: float
    tao_value: float = Field(description="Spot-marked TAO value")
    realizable_tao: Optional[float] = None
    pct_of_nav: float
    alpha_apy: Optional[float] = Field(
        None, description="Validator's alpha APY on this subnet (serving.alpha_apy)"
    )


class BasketDetailResponse(BaseModel):
    fund: BasketListItem
    pricing: Optional[BasketPricing] = None
    holdings: list[BasketHoldingDetail]
    alpha_yield_weighted: Optional[float] = Field(
        None, description="Basket APY computed from the holdings in this response"
    )
    index: Optional[BetaIndexPoint] = None


class BasketHistoryPoint(BaseModel):
    timestamp: datetime
    nav_tao: float
    realizable_nav_tao: Optional[float] = None
    share_price: float
    shares: int
    display_price: Optional[float] = None
    stake_price: Optional[float] = None
    spot_price: Optional[float] = None
    bag_index: Optional[float] = None
    stake_index: Optional[float] = None


class BasketActivityItem(BaseModel):
    timestamp: datetime
    block: int
    extrinsic_idx: int
    event_idx: int
    event_name: str
    event_type: BasketEventType
    coldkey: Optional[str] = None
    netuid: Optional[int] = None
    target_netuid: Optional[int] = None
    tao: Optional[float] = Field(
        None,
        description="TAO (deposit NAV added / buy-in TAO / claim payout / conversion TAO / swap mid-leg TAO)",
    )
    shares: Optional[int] = Field(
        None, description="Raw fund shares (deposit minted / buy-in credited)"
    )
    value_tao: Optional[float] = Field(
        None, description="Buy-in: realizable NAV added (mint basis)"
    )
    alpha: Optional[float] = Field(
        None, description="Write-off: alpha removed; swap: alpha sold"
    )
    alpha_bought: Optional[float] = Field(
        None, description="Swap: alpha added to the destination holding"
    )


class BasketActivityResponse(BaseModel):
    items: list[BasketActivityItem]
    next_cursor: Optional[str] = Field(
        None, description="Pass as `cursor` to fetch older items; null when exhausted"
    )


class BasketHolder(BaseModel):
    coldkey: str
    shares: int = Field(description="Raw owed fund shares")
    display_beta: Optional[float] = Field(
        None, description="Shares in display units (needs a pricing snapshot)"
    )
    pct_of_supply: float
    value_tao: float = Field(description="Pro-rata slice of realizable NAV, TAO")


class BasketHolderStats(BaseModel):
    timestamp: datetime
    block: int
    num_holders: int
    largest_pct: float
    top10_pct: float
    hhi: float = Field(description="Herfindahl index over holders, 0..1")


class BasketHoldersResponse(BaseModel):
    stats: Optional[BasketHolderStats] = None
    holders: list[BasketHolder]


class BasketPositionItem(BaseModel):
    """One coldkey's position in one basket from the hourly snapshot."""

    timestamp: datetime
    hotkey: str
    name: str = ""
    logo_url: str = Field("", description="Validator identity image URL, '' when unset")
    shares: int
    display_beta: Optional[float] = None
    display_price: Optional[float] = None
    pct_of_supply: float
    value_tao: float


class BasketHoldingSnapshotItem(BaseModel):
    netuid: int
    alpha: float
    tao_value: float
    realizable_tao: Optional[float] = None


class BasketHoldingsSnapshot(BaseModel):
    timestamp: datetime
    holdings: list[BasketHoldingSnapshotItem]
