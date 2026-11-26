import { SubnetScreenerItem } from '@/types';
import React from 'react';
import { FiExternalLink } from 'react-icons/fi';

/**
 * Column definition interface for subnet screener table.
 */
export interface Column {
    key: keyof SubnetScreenerItem;
    label: string;
    tooltip?: string | React.ReactNode;
    defaultVisible?: boolean;
    textAlign?: 'left' | 'right';
    width?: string;
    style?: React.CSSProperties;
    /** Gray placeholder for null or zero. Defaults to "0". */
    emptyLabel?: string;
    /** Exact 0 is a real value, not the empty placeholder (only null / undefined are empty). */
    zeroIsValue?: boolean;
}

/**
 * Column formatter function type.
 */
export type ColumnFormatter = (value: any, item?: SubnetScreenerItem) => React.ReactNode;

/**
 * Column definition with optional formatter.
 */
export type ColumnAndFormat = Column & {
    format?: ColumnFormatter;
};

/**
 * Interface to track column order for drag-and-drop functionality.
 */
export interface ColumnOrder {
    key: keyof SubnetScreenerItem;
    order: number;
}

/**
 * Complete column definitions for the subnet screener table.
 * Defines all available columns with their labels, tooltips, visibility, and styling.
 */
export const COLUMN_DEFINITIONS: Column[] = [
    {
        key: 'netuid',
        label: 'SN',
        tooltip: 'NetUID - The unique identifier for each subnet',
        defaultVisible: true,
        textAlign: 'right',
        width: '50px',
    },
    {
        key: 'subnet_name',
        label: 'Name',
        tooltip: 'The name of the subnet',
        defaultVisible: true,
        width: '165px',
        textAlign: 'left',
    },
    {
        key: 'price',
        label: 'Price',
        tooltip: 'Current price (in TAO) of the subnet token',
        defaultVisible: true,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'price_1h_pct_change',
        label: '1H%',
        emptyLabel: '0.00%',
        tooltip: 'Percentage change in (TAO) over the last hour',
        defaultVisible: true,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'price_1d_pct_change',
        label: '1D%',
        emptyLabel: '0.00%',
        tooltip: 'Percentage change in (TAO) over the last day',
        defaultVisible: true,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'price_7d_pct_change',
        label: '7D%',
        emptyLabel: '0.00%',
        tooltip: 'Percentage change in (TAO) over the last 7 days',
        defaultVisible: true,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'price_1m_pct_change',
        label: '1M%',
        emptyLabel: '0.00%',
        tooltip: 'Percentage change in (TAO) over the last 30 days',
        defaultVisible: true,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'sparkline_24h',
        label: '24H',
        tooltip: '24-hour price trend sparkline',
        defaultVisible: true,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'circulating_market_cap_tao',
        label: 'CMC',
        tooltip: 'Circulating Market Cap - Staked Alpha × Price',
        defaultVisible: true,
        textAlign: 'right',
        width: '140px',
    },
    {
        key: 'total_market_cap_tao',
        label: 'TMC',
        tooltip:
            'Total Market Cap - (Pool + staked + protocol-owned Alpha) × Price. Burned Alpha is not included.',
        defaultVisible: true,
        textAlign: 'right',
        width: '140px',
    },
    {
        key: 'fdv_tao',
        label: 'FDV',
        tooltip: 'Fully Diluted Valuation - Market cap if all tokens were in circulation',
        defaultVisible: true,
        textAlign: 'right',
        width: '140px',
    },
    {
        key: 'emission_pct',
        label: 'Emission',
        emptyLabel: '0.00%',
        tooltip: "% of TAO emitted to this subnet's liquidity pool per block",
        defaultVisible: true,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'ema_tao_flow',
        label: 'EMA Flow',
        tooltip: 'Exponential Moving Average of TAO flow for the subnet',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'chain_buys',
        label: 'Chain Buys',
        tooltip: 'Daily excess TAO flow that the chain uses to buy and recycle its own token',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'tao_in',
        label: 'TAO Liq.',
        tooltip: 'Amount of TAO in the subnet liquidity pool',
        defaultVisible: true,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'alpha_in',
        label: 'Alpha Liq.',
        tooltip: 'Amount of Alphas in the subnet liquidity pool',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'alpha_circ',
        label: 'Users Owned',
        tooltip: 'Amount of Alpha staked by users. Burned Alpha is not included.',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'adr',
        label: 'ADR',
        tooltip:
            'Alpha Distribution Ratio - (staked + protocol-owned Alpha) / pool Alpha, plus 1 for subnets registered from block 8334450',
        emptyLabel: 'N/A',
        zeroIsValue: true,
        defaultVisible: true,
        textAlign: 'right',
        width: '90px',
    },
    {
        key: 'liquidation_price',
        label: 'Liquidation Price',
        tooltip: 'Price / ADR - the TAO a dissolution pays per Alpha',
        emptyLabel: 'N/A',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'alpha_issued',
        label: 'Alpha Issued',
        tooltip: 'Total supply of Alpha issued: liquidity pool + staked + protocol-owned + burned',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'buy_volume_tao_1d',
        label: 'Buy Vol 1D',
        tooltip: 'Buy volume in the last 24h',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'sell_volume_tao_1d',
        label: 'Sell Vol 1D',
        tooltip: 'Sell volume in the last 24h',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'total_volume_tao_1d',
        label: 'Vol 1D',
        tooltip: 'Total trading volume in the last 24h',
        defaultVisible: true,
        textAlign: 'right',
        width: '140px',
    },
    {
        key: 'buy_volume_pct_change',
        label: 'Buy Vol 1D%',
        emptyLabel: '0.00%',
        tooltip: 'Percentage change in buy volume over the last 24h',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'sell_volume_pct_change',
        label: 'Sell Vol 1D%',
        emptyLabel: '0.00%',
        tooltip: 'Percentage change in sell volume over the last 24h',
        defaultVisible: false,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'total_volume_pct_change',
        label: 'Vol 1D%',
        emptyLabel: '0.00%',
        tooltip: 'Percentage change in total volume over the last 24h',
        defaultVisible: true,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'root_prop',
        label: 'Root Prop',
        emptyLabel: '0.00%',
        tooltip:
            "Root TAO's weight in this subnet's emission. Root stakers receive min(Validator %, 41% × this value) of each block's Alpha emission (the Root Share column); that Alpha is sold for TAO.",
        defaultVisible: true,
        textAlign: 'right',
        width: '120px',
    },
    {
        key: 'alpha_prop',
        label: 'Alpha Prop',
        emptyLabel: '0.00%',
        tooltip: '1 - Root Prop',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'owner_emission',
        label: 'Owner %',
        emptyLabel: '0.00%',
        // SN8 pays its owner 0%: a real value, not "not yet ingested" (null).
        zeroIsValue: true,
        tooltip:
            "Share of each block's Alpha emission paid to the subnet owner. Set by the owner (0–33%); 18% before the owner changes it.",
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'validator_emission',
        label: 'Validator %',
        emptyLabel: '0.00%',
        tooltip:
            "Share of each block's Alpha emission paid to the validator slot (up to 50%). Root TAO stakers are paid out of this slot first; Alpha validators receive the rest.",
        defaultVisible: false,
        textAlign: 'right',
        width: '110px',
    },
    {
        key: 'miner_emission',
        label: 'Miner %',
        emptyLabel: '0.00%',
        tooltip: "Share of each block's Alpha emission paid to miners (at least 33%).",
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'root_share',
        label: 'Root Share',
        emptyLabel: '0.00%',
        tooltip:
            "Share of each block's Alpha emission paid to root TAO stakers: min(Validator %, 41% × Root Prop). This Alpha is sold for TAO every block.",
        defaultVisible: false,
        textAlign: 'right',
        width: '110px',
    },
    {
        key: 'alpha_emitted_pct',
        label: 'Alpha in Circ.',
        emptyLabel: '0.00%',
        tooltip: 'Percentage of total Alpha tokens that are in circulation out of 21m',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'net_volume_tao_1h',
        label: 'Net Vol 1H',
        tooltip: 'Net volume over the last hour',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'net_volume_tao_24h',
        label: 'Net Vol 24H',
        tooltip: 'Net volume over the last 24 hours',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'net_volume_tao_7d',
        label: 'Net Vol 7D',
        tooltip: 'Net volume over the last 7 days',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'realized_pnl_tao',
        label: 'rPNL',
        tooltip: 'Total realized PNL for this subnet',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'unrealized_pnl_tao',
        label: 'uPNL',
        tooltip: 'Total unrealized PNL for this subnet',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'atl_60d',
        label: '60D Low',
        emptyLabel: '—',
        tooltip: 'Lowest price in the last 60 days',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'ath_60d',
        label: '60D High',
        emptyLabel: '—',
        tooltip: 'Highest price in the last 60 days',
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'gini_coeff_top_100',
        label: 'Gini',
        tooltip: (
            <div className="text-muted-foreground flex max-w-sm flex-col gap-2 text-left text-sm">
                <p>
                    Gini Coefficient (top 100 holders) measures how evenly stake is distributed in
                    the subnet among the T100 holders.
                    <br />
                    <span className="mt-2 block">
                        Closer to <span className="text-emerald-400">0</span> means stake is evenly
                        distributed among the T100 holders.
                    </span>
                    <span className="block">
                        Closer to <span className="text-yellow-400">1</span> means a few holders
                        dominate.
                    </span>
                </p>
                <a
                    href="https://www.binance.com/en/square/post/1322646"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:text-primary/80 mt-1 inline-flex items-center"
                >
                    Learn more <FiExternalLink className="ml-1 inline h-4 w-4" />
                </a>
            </div>
        ),
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
    {
        key: 'hhi',
        label: 'HHI',
        tooltip: (
            <div className="text-muted-foreground flex max-w-sm flex-col gap-2 text-left text-sm">
                <p>
                    Herfindahl-Hirschman Index measures how concentrated token ownership is across
                    all holders in the subnet.
                    <br />
                    <span className="mt-2 block">
                        Closer to <span className="text-emerald-400">0</span> means stake is spread
                        evenly across many holders.
                    </span>
                    <span className="block">
                        Closer to <span className="text-yellow-400">1</span> means a few wallets
                        dominate most of the stake.
                    </span>
                </p>
                <a
                    href="https://ccn.com/education/crypto/hhi-index-crypto-market-analysis/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:text-primary/80 mt-1 inline-flex items-center"
                >
                    Learn more <FiExternalLink className="ml-1 inline h-4 w-4" />
                </a>
            </div>
        ),
        defaultVisible: false,
        textAlign: 'right',
        width: '100px',
    },
];

/**
 * Mobile-specific column widths.
 * Overrides default widths for mobile viewport.
 */
export const MOBILE_WIDTHS: Partial<Record<keyof SubnetScreenerItem, string>> = {
    subnet_name: '100px',
};

/**
 * Sample queries for Savant assistant.
 * These are shuffled on each page load to provide variety.
 */
const SAVANT_SAMPLE_QUERIES_BASE = [
    'Summarize recent activity for this wallet address...',
    'Analyze the recent GitHub activity in Subnet 14?',
    'What has the community been discussing the past 3 day in Subnet 5?',
    'Any interesting X posts from Subnet 13 recently?',
    'Who have been the major sellers of Subnet 62 in the past several days?',
];

/**
 * Shuffles an array using Fisher-Yates algorithm.
 *
 * @param array - Array to shuffle
 * @returns New shuffled array (does not mutate original)
 */
function shuffleArray<T>(array: T[]): T[] {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}

/**
 * Returns a shuffled array of Savant sample queries.
 * Creates a new shuffled array on each call to provide variety.
 *
 * @returns Shuffled array of sample queries
 */
export function getShuffledSavantQueries(): string[] {
    return shuffleArray(SAVANT_SAMPLE_QUERIES_BASE);
}
