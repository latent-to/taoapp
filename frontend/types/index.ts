import React from 'react';
import { SessionMemoryAPI } from '@/lib/mcp-types';
import type { SubnetHoldersOpening } from '@/lib/subnet-holders';

/**
 * Global Type Definitions
 */

export type { TaoMetrics } from '@/lib/tao-metrics';

// Historical TAO/USD price data
export interface HistoricalTaoUsdPrice {
    timestamp: string;
    price: number;
}

// Price sustainability data
export interface PriceSustainabilityItem {
    netuid: number;
    tao_needed: number;
}

export interface PriceSustainabilityResponse {
    data: PriceSustainabilityItem[];
}

export interface AllSubnetsIdentitiesResponse {
    data: SubnetIdentity[];
}

export interface SubnetIdentity {
    netuid: number;
    network_registered_at: number;
    owner_coldkey: string;
    owner_hotkey: string;
    tempo: number;
    price: number;
    tao_in: number;
    alpha_in: number;
    alpha_out: number;
    subnet_name?: string;
    github_repo: string;
    subnet_contact: string;
    subnet_url: string;
    subnet_website: string;
    discord: string;
    additional: string;
    symbol: string;
    /** root_tao × 0.18 / (root_tao × 0.18 + alpha_in + alpha_out). Root stakers get min(validator_emission, 0.41 × root_prop) of each block's Alpha emission. */
    root_prop: number;
    /** Etao emission split (spec 480+): owner-settable fractions of each block's Alpha emission. Null/absent until the API emits them; a real 0 % owner share is 0. */
    owner_emission?: number | null;
    validator_emission?: number | null;
    miner_emission?: number | null;
    /** min(validator_emission, 0.41 × root_prop): what root TAO stakers receive, off the top of the validator slot. */
    root_share?: number | null;
    /** validator_emission − root_share: what this subnet's Alpha validators receive. */
    validator_share_after_root?: number | null;
    /** 0.41 × root_prop > validator_emission: Alpha validators receive nothing. */
    root_capped?: boolean | null;
    /** Created through a subnet lease: the owner share cannot drop below 18 %. */
    created_via_lease?: boolean | null;
    /** Plain-text identity description (chain `description`). Empty until ETL emits it. */
    description?: string;
    /** Identity logo URL (chain `logo_url`). Empty until ETL emits it. */
    logo_url?: string;
    /** Owner-set TAOAppv1 category (free text, presets suggested). Empty until ETL emits it. */
    category?: string;
    /** Owner-set TAOAppv1 tags. Empty until ETL emits it. */
    tags?: string[];
}
// Estimated root APR data (/api/beta/apy/root; a simple rate, field names kept)
export interface EstimatedApyItem {
    timestamp: string;
    apy: number;
    root_emission: number;
    emission_change_24h: number;
    root_tao: number;
    [key: string]: string | number;
}

// Overview analytics data
export interface OverviewItem {
    timestamp: string;
    sum_alpha_prices: number;
    tao_price: number;
    percentage_difference: number;
    root_tao: number;
    trading_volume_tao: number;
    [key: string]: string | number;
}

export interface PaginatedResponse<T> {
    data: T[];
    next_page?: number;
    page: number;
    page_size: number;
    total: number;
}

// Represent processed chart data point
export interface ChartDataPoint {
    timestamp: Date;
    [key: string]: Date | number | string;
}

export interface PriceSustainabilityResponse {
    data: PriceSustainabilityItem[];
}

export interface PriceSustainability {
    netuid: number;
    tao_needed: number;
}

export interface MetricCardProps {
    title: string;
    value: string;
    icon: React.ReactNode;
    change?: string;
    isPositive?: boolean;
}

// Interface for client component props
export interface TaoMarketOverviewProps {
    initialChartData: ChartDataPoint[];
    initialEstimatedApyData: ChartDataPoint[];
    initialBasketStatsData: ChartDataPoint[];
    initialStartDate: string;
    initialFearGreedIndexData: any;
}

// Define props interface for the component
export interface SubnetOverviewProps {
    subnetInfo?: SubnetScreenerItem;
    initialChartData?: any[];
    initialAlphaApyData?: any[];
    initialAlphaValuationData?: any[];
    initialTransactionsData?: any[];
    initialStartDate: string;
    /**
     * Curated about copy. The page starts this and the about panel unwraps it,
     * so it does not hold the rest of the page. Ready with null when this
     * subnet has none; an error status is a failed read.
     */
    aboutContent?: Promise<SubnetRead<SubnetAboutContent | null>>;
    /** Name history, started with the page and unwrapped in its own panel. */
    identityChanges?: Promise<SubnetRead<SubnetIdentityChange[]>>;
    /**
     * The Holders tab's first page and summary. Only set for a request that opens
     * on that tab; any other way into the tab reads them in the browser.
     */
    holdersOpening?: Promise<SubnetRead<SubnetHoldersOpening | null>>;
}

/**
 * A page read that settled. A failure stays distinct from an empty result.
 * The message is the user-facing sentence, so it can cross to the client.
 */
export type SubnetRead<T> = { status: 'ready'; data: T } | { status: 'error'; message: string };

export interface SubnetScreenerItem {
    netuid: number;
    subnet_name: string;
    price: number;
    alpha_in: number;
    alpha_out: number;
    tao_in: number;
    /** Circulating Alpha: staked Alpha only (alpha_out until the API emits the staked total). */
    alpha_circ: number;
    /** TotalAlphaStaked with no fallback. Null/absent until the API emits it. */
    total_alpha_staked?: number | null;
    /** alpha_in + alpha_out: everything the pool has emitted, protocol-owned and burned Alpha included. Null/absent until the API emits it. */
    alpha_issued?: number | null;
    /** Alpha burned, from the chain's AlphaAssets.AlphaBurned counter. Null/absent until the API emits it. */
    alpha_burned?: number | null;
    /** Alpha Distribution Ratio: (staked + protocol-owned Alpha) / pool Alpha, plus 1 for subnets registered from block 8334450. Null/absent until the API emits it. */
    adr?: number | null;
    /** Price / ADR: the TAO a dissolution pays per Alpha. Null/absent until the API emits it. */
    liquidation_price?: number | null;
    /** Total supply market cap. Same value as `total_market_cap_tao` once that is populated. */
    market_cap_tao: number;
    /** price × staked Alpha. Null/absent until the API emits it. */
    circulating_market_cap_tao?: number | null;
    /** price × (pool + staked + protocol-owned Alpha). Null/absent until the API emits it. */
    total_market_cap_tao?: number | null;
    fdv_tao: number;
    emission_pct: number;
    alpha_emitted_pct: number;
    buy_volume_tao_1d: number;
    sell_volume_tao_1d: number;
    total_volume_tao_1d: number;
    price_1h_pct_change: number;
    price_1d_pct_change: number;
    price_7d_pct_change: number;
    price_1m_pct_change: number;
    buy_volume_pct_change: number;
    sell_volume_pct_change: number;
    total_volume_pct_change: number;
    /** root_tao × 0.18 / (root_tao × 0.18 + alpha_in + alpha_out). Root stakers get min(validator_emission, 0.41 × root_prop) of each block's Alpha emission. */
    root_prop: number;
    alpha_prop: number;
    /** Etao emission split (spec 480+): owner-settable fractions of each block's Alpha emission. Null/absent until the API emits them; a real 0 % owner share is 0. */
    owner_emission?: number | null;
    validator_emission?: number | null;
    miner_emission?: number | null;
    /** min(validator_emission, 0.41 × root_prop): what root TAO stakers receive, off the top of the validator slot. */
    root_share?: number | null;
    /** validator_emission − root_share: what this subnet's Alpha validators receive. */
    validator_share_after_root?: number | null;
    /** 0.41 × root_prop > validator_emission: Alpha validators receive nothing. */
    root_capped?: boolean | null;
    /** Created through a subnet lease: the owner share cannot drop below 18 %. */
    created_via_lease?: boolean | null;
    net_volume_tao_1h: number;
    net_volume_tao_24h: number;
    net_volume_tao_7d: number;
    realized_pnl_tao: number;
    unrealized_pnl_tao: number;
    ath_60d: number;
    atl_60d: number;
    gini_coeff_top_100: number;
    hhi: number;
    github_repo: string;
    subnet_contact: string;
    subnet_url: string;
    subnet_website: string;
    discord: string;
    additional: string;
    owner_coldkey: string;
    owner_hotkey: string;
    symbol: string;
    ema_tao_flow?: number;
    chain_buys?: number;
    sparkline_24h?: SparklineDataPoint[];
    description?: string;
    logo_url?: string;
    /** Owner-set TAOAppv1 category (free text, presets suggested). Empty until ETL emits it. */
    category?: string;
    /** Owner-set TAOAppv1 tags. Empty until ETL emits it. */
    tags?: string[];
}

export interface TransactionItem {
    timestamp: Date;
    netuid: number;
    price: number;
    event_id: string;
    coldkey: string;
    hotkey: string;
    amount_in: number;
    amount_out: number;
    extrinsics: string;
    // 'trade' | 'move' | 'transfer' — same-netuid stake moves/transfers stay
    // in history but are not buys/sells (no AMM swap involved).
    op_type?: string;
    /**
     * Price change since this fill, as a fraction. Set when the trades table
     * builds each row. Null when the move does not apply.
     */
    move_pct?: number | null;
}

export interface TransferItem {
    timestamp: Date;
    block: number;
    extrinsic_idx: number;
    transfer_from: string;
    transfer_to: string;
    amount: number;
}

export interface StakeTransferItem {
    timestamp: Date;
    block: number;
    extrinsic_idx: number;
    hotkey: string;
    origin_netuid: number;
    destination_netuid: number;
    coldkey: string;
    destination_coldkey: string;
    tao_moved: number;
}

export interface StakeMovedItem {
    timestamp: Date;
    block: number;
    extrinsic_idx: number;
    coldkey: string;
    origin_hotkey: string;
    destination_hotkey: string;
    origin_netuid: number;
    destination_netuid: number;
    tao_moved: number;
}

export interface AllocationPosition {
    coldkey: string;
    hotkey: string;
    validator_name?: string;
    netuid: number;
    stake: number;
    tao_staked: number;
    block_number: number;
    /** Latest validator APY on this subnet, in percent. Absent when unknown. */
    alpha_apy?: number | null;
}

// PNL is tracked per (coldkey, netuid), not per hotkey; summing a PNL field
// across positions would double-count subnets with several hotkeys.
export interface SubnetPnl {
    netuid: number;
    pnl_24h_tao: number;
    price_change_pct_24h: number;
    realized_pnl_tao: number;
    unrealized_pnl_tao: number;
    unrealized_pnl_pct: number;
    reward_earnings_tao: number;
    total_pnl_tao: number;
    current_avg_buy_price: number;
    total_alpha_bought: number;
    total_alpha_sold: number;
    total_tao_spent: number;
    total_tao_received: number;
    /** Stake-weighted validator APY for this subnet, in percent. */
    apy?: number | null;
    /** Rank among holders by alpha stake. 1 is the largest holder. */
    holder_rank?: number | null;
    holder_count?: number | null;
}

export interface PortfolioPnlTotals {
    pnl_24h_tao: number;
    realized_pnl_tao: number;
    unrealized_pnl_tao: number;
    reward_earnings_tao: number;
    total_pnl_tao: number;
    total_tao_spent: number;
    total_tao_received: number;
}

export interface PortfolioAllocationResponse {
    positions: AllocationPosition[];
    totals_by_subnet: SubnetPnl[];
    portfolio_total: PortfolioPnlTotals;
}

export interface HistoricalStakeInfo {
    timestamp: string;
    netuid: number;
    coldkey: string;
    stake: number;
    value_tao: number;
    value_usd: number;
    completed: boolean;
}

export interface ValidatorStakeInfo extends ValidatorIdentity {
    netuid: number;
    stake: number;
}

export interface SubnetTag {
    netuid: number;
    name: string;
    tags: string[];
}

export interface PriceAlert {
    id: string; // UUID for local management
    netuid: number;
    subnetName: string;
    metric:
        | 'price'
        | 'total_volume_pct_change'
        | 'price_1h_pct_change'
        | 'price_1d_pct_change'
        | 'ath_60d'
        | 'atl_60d';
    condition: 'above' | 'below';
    targetValue: number;
    currentValue?: number;
    isActive: boolean;
    isTriggered: boolean;
    createdAt: string;
    triggeredAt?: string;
}

export interface PushSubscriptionData {
    endpoint: string;
    p256dh: string;
    auth: string;
    alerts: PriceAlert[];
}

export interface NotificationPermissionState {
    granted: boolean;
    denied: boolean;
    default: boolean;
}

export interface PolkadotPayload {
    operation: string;
    params: {
        allowPartial: boolean;
        amount: number;
        hotkey: string;
        limitPrice: number;
        netuid: number;
    };
}

export interface Validator {
    hotkey: string;
    name: string;
    apy: number;
}

// Types for TWAP proxy signing
export interface ProxySigningParams {
    controllerAccount: string;
    proxyType: string;
    delay: number;
}

export interface ProxySigningResult {
    originalMessage: string;
    messageBytes: Uint8Array;
    signature: string;
    proxyAccountAddress: string;
    controllerAccount: string;
}

export interface ProxyError {
    type: 'validation' | 'api' | 'wallet' | 'signing' | 'network';
    message: string;
    details?: any;
}

// TWAP Transaction Error interface for error logging
export interface TransactionError {
    order_id: string;
    error_message: string;
    controller_account: string;
    proxy_account: string;
    hotkey: string;
    netuid: number;
    direction: string;
    amount: number;
    start_time: string;
    created_at: string;
}

// ----------------
// TWAP ORDERS TYPES
// ----------------

/**
 * TWAP Order types for API communication
 */
export interface TWAPOrderCreateRequest {
    /** Must match the wallet the session is authenticated as */
    controller_account: string;
    /** Deprecated and ignored; the proxy is resolved server-side */
    proxy_account?: string;
    netuid: number;
    direction: 'buy' | 'sell';
    total_amount: number;
    frequency: string;
    running_time_minutes: number;
    validator_hotkey?: string;
}

export interface TWAPOrderUpdateRequest {
    /** Progress counters are owned by the order executor and not user-updatable */
    status?: 'active' | 'paused' | 'cancelled' | 'hidden';
    end_time?: string;
}

export interface TWAPOrderResponse {
    id: number;
    controller_account: string;
    proxy_account: string;
    netuid: number;
    direction: 'buy' | 'sell';
    total_amount: number;
    frequency: string;
    running_time_minutes: number;
    start_time: string;
    end_time?: string;
    total_orders: number;
    completed_orders: number;
    remaining_orders: number;
    status: 'pending' | 'active' | 'completed' | 'cancelled' | 'failed' | 'paused' | 'hidden';
    validator_hotkey?: string;
    average_filled_price?: number;
}

export interface MetagraphItem {
    block_number: number;
    netuid: number;
    uid: number;
    hotkey: string;
    coldkey: string;
    validator_trust: number;
    trust: number;
    stake: number;
    tao_stake: number;
    alpha_stake: number;
    dividend: number;
    incentive: number;
    emission: number;
    tao_dividends_per_hotkey: number;
    alpha_dividends_per_hotkey: number;
    nominated_stake: number;
}

export interface MechanismData {
    mechanismCount: number;
    emissionSplit: number[];
}

export interface ValidatorIdentity {
    hotkey: string;
    name: string;
}

export * from './subscriptions';

export interface CallArg {
    name: string;
    type_: string;
    value: string;
}

export interface Extrinsic {
    timestamp: string;
    block_number: number;
    address: string;
    raw_signature: string;
    call_function: string;
    call_module: string;
    extrinsic_index: number;
    extrinsic_hash: string;
    extrinsic_length: number;
    call_args: CallArg[];
    call_raw?: string;
    // Execution verdict from the ExtrinsicSuccess/ExtrinsicFailed event;
    // null/undefined when the source has no verdict for it
    success?: boolean | null;
}

export interface BlockInfo {
    block_number: number;
    block_hash: string;
    timestamp: string;
}

export interface BlockDetailedInfo {
    block_number: number;
    block_hash: string;
    timestamp: string;
    events_count: number;
    extrinsics_count: number;
}

export interface SubnetOhlcResponse {
    Response?: string;
    data: {
        time_window_unix_ms: number;
        low: number;
        high: number;
        open: number;
        close: number;
        volume: number;
    }[];
}

export interface NetworkGraph {
    nodes: NetworkGraphNode[];
    edges: NetworkGraphEdge[];
}

export interface NetworkGraphNode {
    address: string;
}

export interface NetworkGraphEdge {
    from_address: string;
    to_address: string;
    type: string;
}

export interface SocialDigestSource {
    message_id: string;
    url: string;
}

export interface SocialDigestPoint {
    text: string;
    sources: SocialDigestSource[];
}

export interface SocialDigest {
    netuid: number;
    /** Calendar UTC day, 'YYYY-MM-DD' */
    day: string;
    /** 'quiet' rows have no messages that day: empty headline and points */
    status: 'ok' | 'quiet';
    headline: string;
    points: SocialDigestPoint[];
    total_messages: number;
    unique_authors: number;
}

export interface XPost {
    post_id: string;
    username: string;
    display_name: string;
    text: string;
    /** ISO timestamp with Z */
    created_at: string;
    /** May be '' */
    url: string;
    /** May be '' */
    profile_image_url: string;
}

export interface SubnetIdentityChange {
    block: number;
    netuid: number;
    sn_name: string;
    sn_info: Record<string, any>;
}

export interface SubnetAboutBenchmark {
    benchmark_description: string | null;
    benchmark_url: string | null;
    benchmark_button_text: string | null;
    benchmark_subtext: string | null;
}

export interface SubnetAboutTeamMember {
    name: string;
    description: string;
    twitter?: string | null;
    linkedin?: string | null;
}

export interface SubnetAboutLink {
    title: string;
    subtitle: string;
    url: string;
}

export interface SubnetAboutContent {
    netuid: number;
    title: string;
    subtitle: string;
    problem: string;
    solution: string;
    validators: string;
    miners: string;
    future: string[];
    benchmark: SubnetAboutBenchmark;
    team: SubnetAboutTeamMember[];
    read_more: SubnetAboutLink[];
}

export interface SubnetAboutSummary {
    netuid: number;
    title: string;
    subtitle: string;
}

// ----------------
// MCP API TYPES
// ----------------

/**
 * MCP Session data from API (for session history)
 */
export interface MCPSession {
    session_id: string;
    wallet_address: string;
    session_title: string;
    created_at: string;
    updated_at: string;
}

/**
 * MCP Message data from API (for session history)
 * Note: This is different from MCPMessage in mcp-types.ts which is used for the chat interface
 */
export interface MCPMessageAPI {
    message_id: string;
    session_id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;
    model_used: string;
    tools_used: string[] | null;
    params_used: JSON[] | null;
}

/**
 * MCP Session creation response from API
 */
export interface MCPSessionCreateResponse {
    session_id: string;
    wallet_address: string;
    session_title: string;
    created_at: string;
    updated_at: string;
}

/**
 * MCP Message creation response from API
 */
export interface MCPMessageCreateResponse {
    message_id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;
    sequence_number: number;
    model_used?: string;
    tools_used?: string[];
    user_feedback?: string;
}

/**
 * MCP Messages list response from API
 */
export interface MCPMessagesResponse {
    messages: MCPMessageAPI[];
    session_title?: string;
    session_memory?: SessionMemoryAPI;
}

/**
 * MCP Share info response from API
 */
export interface MCPShareInfoResponse {
    share_id: string;
    session_id: string;
    session_title: string;
    message_count: number;
    is_active: boolean;
    created_at: string;
}

/**
 * MCP Sessions list response from API
 */
export interface MCPSessionsResponse {
    sessions: MCPSession[];
    total_count: number;
}

export enum RecycleOrBurn {
    RECYCLE = 'Recycle',
    BURN = 'Burn',
}

export interface SubnetInfo {
    recycle_or_burn?: RecycleOrBurn;
    owner_coldkey?: string;
}

export interface RuntimeVersion {
    block: number;
    timestamp: string;
    block_hash: string;
    specVersion: number;
    release_url?: string | null;
    contributors?: string | null;
}

export interface SubtensorErrorEntry {
    index: number;
    error: string;
    description: string;
}

/** One error variant of one pallet in one runtime (GET /chain/runtime-errors) */
export interface RuntimeErrorEntry {
    pallet_index: number;
    pallet: string;
    error_index: number;
    error: string;
    description: string;
}

export interface RuntimeErrors {
    spec_version: number;
    errors: RuntimeErrorEntry[];
}

// ----------------
// SPARKLINE TYPES
// ----------------

export interface SparklineDataPoint {
    timestamp: number;
    price: number;
}

export interface SubnetSparkline {
    netuid: number;
    data: SparklineDataPoint[];
}

export interface SubnetSparklinesResponse {
    sparklines: SubnetSparkline[];
}

export interface FearGreedIndex {
    timestamp: string;
    fear_greed_index: number;
    sentiment: string;
}

export interface BasketFund {
    timestamp: string;
    hotkey: string;
    name: string;
    shares: number;
    /** Spot-marked NAV in TAO. */
    nav_tao: number;
    /** Slippage-aware NAV in TAO (what a full redemption fetches); absent from older sources. */
    realizable_nav_tao?: number | null;
    share_price: number;
    deposited_tao: number;
    redeemed_tao: number;
    num_holdings: number;
    /** Per-subnet escrow holdings; only present on chain-sourced rows (non-mainnet). */
    chain_holdings?: BasketChainHolding[];
}

/** One escrow holding as decoded from the chain's `BasketSummary` (TAO / alpha units). */
export interface BasketChainHolding {
    netuid: number;
    alpha: number;
    tao_value: number;
    realizable_tao: number;
}

export interface BasketHoldingItem {
    netuid: number;
    alpha: number;
    tao_value: number;
    pct_of_nav: number;
}

export interface BasketNavPoint {
    timestamp: string;
    nav_tao: number;
    share_price: number;
}

export interface ValidatorBasketResponse {
    fund: BasketFund;
    holdings: BasketHoldingItem[];
    nav_history: BasketNavPoint[];
}

// --- Baskets as a first-class primitive (issue #1656) — /api/beta/baskets ---

export type BasketPeriod = '24h' | '7d' | '30d' | '90d' | 'all';
export type BasketInterval = '1h' | '1d';
export type BasketEventType = 'deposit' | 'buy_in' | 'claim' | 'conversion' | 'write_off' | 'swap';

export interface BasketTopHolding {
    netuid: number;
    pct_of_nav: number;
}

/** One validator's basket at the latest snapshot (list row and detail header). */
export interface BasketListItem {
    timestamp: string;
    hotkey: string;
    name: string;
    /** Validator identity image URL; '' when the identity sets none. */
    logo_url: string;
    shares: number;
    /** Spot-marked NAV in TAO. */
    nav_tao: number;
    /** Slippage-aware NAV in TAO (what a full redemption fetches); null before migration 021. */
    realizable_nav_tao: number | null;
    /** Raw share price: nav_tao * 1e9 / shares. */
    share_price: number;
    deposited_tao: number;
    redeemed_tao: number;
    num_holdings: number;
    /** Holdings on subnets: num_holdings minus the TAO (netuid 0) slot, present or not. */
    num_subnets: number;
    top_holdings: BasketTopHolding[];
    /** Every subnet held (TAO slot excluded), sorted. Search uses it; top_holdings has only the three largest. */
    holding_netuids: number[];
    /** Index-spliced display price (TAO per display share); null when unpriced. */
    display_price: number | null;
    spot_price: number | null;
    stake_price: number | null;
    display_shares: number | null;
    provisional: boolean | null;
    /** display_price change over the window, in %; null without enough history. */
    perf_24h: number | null;
    perf_7d: number | null;
    perf_30d: number | null;
    /** Stake APR: simple annual rate the TAO staked on root with this validator earns (mints shares), %. */
    root_apy: number | null;
    root_stake: number | null;
    /** Basket APY: the holdings' daily rates weighted over the whole NAV, compounded over a year (no new shares), %. */
    fund_apy: number | null;
    /** Share of NAV held as TAO (the netuid-0 "cash" slot), %; null when unknown. */
    cash_pct: number | null;
    /** Stakers with owed shares above the dust floor (hourly snapshot). */
    num_holders: number | null;
    /** Share of supply held by the ten largest holders, %. */
    top10_pct: number | null;
}

export interface BasketHolder {
    coldkey: string;
    /** Raw owed fund shares. */
    shares: number;
    display_beta: number | null;
    pct_of_supply: number;
    /** Pro-rata slice of realizable NAV, TAO. */
    value_tao: number;
}

export interface BasketHolderStats {
    timestamp: string;
    block: number;
    num_holders: number;
    largest_pct: number;
    top10_pct: number;
    /** Herfindahl index over holders, 0..1. */
    hhi: number;
}

export interface BasketHoldersResponse {
    stats: BasketHolderStats | null;
    holders: BasketHolder[];
}

/** One coldkey's position in one basket from the hourly snapshot (portfolio fallback). */
export interface BasketPositionItem {
    timestamp: string;
    hotkey: string;
    name: string;
    /** Validator identity image URL; '' when the identity sets none. */
    logo_url: string;
    shares: number;
    display_beta: number | null;
    display_price: number | null;
    pct_of_supply: number;
    value_tao: number;
}

export interface BetaIndexPoint {
    timestamp: string;
    block: number;
    bag_level: number;
    stake_level: number;
}

export interface BasketPricing {
    timestamp: string;
    block: number;
    spot_price: number;
    display_price: number;
    stake_price: number;
    /** Pending-entitlement mark — not a yield or return series. */
    staker_yield: number;
    staker_twr: number;
    spot_nav_tao: number;
    shares: number;
    display_shares: number;
    first_block: number;
    provisional: boolean;
}

export interface BasketHoldingDetail {
    netuid: number;
    alpha: number;
    /** Spot-marked TAO value. */
    tao_value: number;
    realizable_tao: number | null;
    pct_of_nav: number;
    /** Validator's alpha APY on this subnet, %. */
    alpha_apy: number | null;
}

export interface BasketDetailResponse {
    fund: BasketListItem;
    pricing: BasketPricing | null;
    holdings: BasketHoldingDetail[];
    /** Basket APY computed from the holdings in this response, %. */
    alpha_yield_weighted: number | null;
    index: BetaIndexPoint | null;
}

export interface BasketHistoryPoint {
    timestamp: string;
    nav_tao: number;
    realizable_nav_tao: number | null;
    share_price: number;
    shares: number;
    display_price: number | null;
    stake_price: number | null;
    spot_price: number | null;
    bag_index: number | null;
    stake_index: number | null;
}

export interface BasketActivityItem {
    timestamp: string;
    block: number;
    extrinsic_idx: number;
    event_idx: number;
    event_name: string;
    event_type: BasketEventType;
    coldkey: string | null;
    netuid: number | null;
    target_netuid: number | null;
    /** TAO: deposit NAV added / buy-in TAO / claim payout / conversion TAO / swap mid-leg TAO. */
    tao: number | null;
    /** Raw fund shares minted (deposit) or credited (buy-in). */
    shares: number | null;
    /** Buy-in: realizable NAV added (mint basis). */
    value_tao: number | null;
    /** Write-off: alpha removed; swap: alpha sold. */
    alpha: number | null;
    /** Swap: alpha added to the destination holding. */
    alpha_bought: number | null;
}

export interface BasketActivityResponse {
    items: BasketActivityItem[];
    /** Pass as `cursor` for the next (older) page; null when exhausted. */
    next_cursor: string | null;
}

export interface BasketHoldingSnapshotItem {
    netuid: number;
    alpha: number;
    tao_value: number;
    realizable_tao: number | null;
}

export interface BasketHoldingsSnapshot {
    timestamp: string;
    holdings: BasketHoldingSnapshotItem[];
}

export interface RootClaimInfo {
    timestamp: string;
    block: number;
    event_idx: number;
    /** Rao claimed; null for claims before the Root Reborn upgrade (spec 441). */
    tao?: number | null;
}

export interface LastRootClaimResponse {
    data: RootClaimInfo[];
    total: number;
}
