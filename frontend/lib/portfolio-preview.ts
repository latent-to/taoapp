import { cacheLife } from 'next/cache';
import {
    fetchAddressLabelsServer,
    fetchAllSubnetsIdentities,
    fetchColdkeyPortfolioAllocation,
    fetchCurrentTaoMetrics,
} from '@/lib/tao-api-service';
import type { AllocationPosition } from '@/types';

/** The exact coldkey shape the portfolio page accepts; anything else renders no data. */
export const COLDKEY_PATTERN = /^5[a-zA-Z0-9]{47}$/;

/** The largest holdings the image lists and the description names. */
export const SHOWN_HOLDINGS = 3;
const DESCRIBED_HOLDINGS = 3;

export interface PortfolioHolding {
    netuid: number;
    /** Subnet name when the chain has one; "Root" for netuid 0; else "Subnet N". */
    name: string;
    taoValue: number;
    /** Share of the wallet's total value, 0-1. */
    share: number;
}

export interface PortfolioStats {
    /** Staked value plus free balance, in TAO. Basket shares are not included. */
    totalTao: number;
    /** `totalTao` at the current TAO price; undefined when the price is unavailable. */
    totalUsd?: number;
    pnl24hTao: number;
    unrealizedPnlTao: number;
    /** Free (unstaked) balance in TAO. */
    freeTao: number;
    /** Stake positions, one per (hotkey, subnet); the free balance is not one. */
    positions: number;
    subnets: number;
    price?: number;
    /** Largest `SHOWN_HOLDINGS` subnets by TAO value, largest first. */
    holdings: PortfolioHolding[];
}

export interface PortfolioPreview {
    coldkey: string;
    /** Curated, owner or on-chain identity label of the coldkey when one is known. */
    name?: string;
    /** Undefined when the allocation could not be loaded: the preview shows the address only. */
    stats?: PortfolioStats;
}

/**
 * Compact figures for the preview, as the portfolio stats banner shows them: whole
 * numbers from a thousand, millions with two decimals, two decimals below a thousand.
 * `prefix` goes between the sign and the digits ("-$1,234"); `signed` adds "+" to
 * non-negative values so a change reads as one.
 */
export function formatPreviewValue(
    value: number,
    { prefix = '', signed = false }: { prefix?: string; signed?: boolean } = {}
): string {
    const magnitude = Math.abs(value);
    const sign = value < 0 ? '-' : signed ? '+' : '';
    const digits =
        magnitude >= 1_000_000
            ? `${(magnitude / 1_000_000).toFixed(2)}M`
            : magnitude.toLocaleString('en-US', {
                  maximumFractionDigits: magnitude >= 1000 ? 0 : 2,
              });
    return `${sign}${prefix}${digits}`;
}

export function shortenColdkey(coldkey: string): string {
    return `${coldkey.slice(0, 6)}...${coldkey.slice(-6)}`;
}

export function subnetDisplayName(netuid: number, names: Map<number, string>): string {
    if (netuid === 0) return 'Root';
    return names.get(netuid)?.trim() || `Subnet ${netuid}`;
}

/** The free balance rides along in the allocation as a position on netuid -1. */
const FREE_BALANCE_NETUID = -1;

export function summarizePositions(
    positions: AllocationPosition[],
    names: Map<number, string>
): Pick<PortfolioStats, 'totalTao' | 'freeTao' | 'positions' | 'subnets' | 'holdings'> {
    let totalTao = 0;
    let freeTao = 0;
    const bySubnet = new Map<number, number>();
    let stakePositions = 0;
    for (const position of positions) {
        const value = position.tao_staked || 0;
        totalTao += value;
        if (position.netuid === FREE_BALANCE_NETUID) {
            freeTao += value;
            continue;
        }
        stakePositions++;
        bySubnet.set(position.netuid, (bySubnet.get(position.netuid) || 0) + value);
    }
    const holdings = [...bySubnet.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, SHOWN_HOLDINGS)
        .map(([netuid, taoValue]) => ({
            netuid,
            name: subnetDisplayName(netuid, names),
            taoValue,
            share: totalTao > 0 ? taoValue / totalTao : 0,
        }));
    return { totalTao, freeTao, positions: stakePositions, subnets: bySubnet.size, holdings };
}

export async function getPortfolioPreview(coldkey: string): Promise<PortfolioPreview> {
    if (!COLDKEY_PATTERN.test(coldkey)) return { coldkey };
    return loadPortfolioPreview(coldkey);
}

async function loadPortfolioPreview(coldkey: string): Promise<PortfolioPreview> {
    'use cache';
    // generateMetadata runs on every page view and the Open Graph image repeats the same
    // allocation call, which is the portfolio's heaviest query. A wallet changes slowly
    // next to how often a shared link is unfurled, so one preview per wallet is kept for a
    // minute and served stale for up to five while it is refreshed. A failed load is kept
    // only briefly so the next unfurl retries.
    cacheLife({ revalidate: 60, expire: 300 });

    const [labels, allocation, metrics, subnets] = await Promise.all([
        fetchAddressLabelsServer([coldkey]),
        fetchColdkeyPortfolioAllocation({ coldkey }).catch(() => undefined),
        fetchCurrentTaoMetrics().catch(() => undefined),
        fetchAllSubnetsIdentities(),
    ]);
    const name = labels[0]?.label?.trim() || undefined;
    try {
        if (!allocation) throw new Error('allocation unavailable');
        const names = new Map(
            subnets.flatMap(subnet =>
                subnet.subnet_name ? [[subnet.netuid, subnet.subnet_name] as const] : []
            )
        );
        const summary = summarizePositions(allocation.positions, names);
        const price = metrics && metrics.price > 0 ? metrics.price : undefined;
        return {
            coldkey,
            name,
            stats: {
                ...summary,
                totalUsd: price === undefined ? undefined : summary.totalTao * price,
                pnl24hTao: allocation.portfolio_total.pnl_24h_tao || 0,
                unrealizedPnlTao: allocation.portfolio_total.unrealized_pnl_tao || 0,
                price,
            },
        };
    } catch (error) {
        // The page's metadata and the image must not fail with the figures: an unexpected
        // response shape degrades to the address-only preview like an unavailable API does.
        console.warn('[Server] Portfolio preview unavailable:', error);
        cacheLife({ revalidate: 15, expire: 60 });
        return { coldkey, name };
    }
}

/**
 * The page description: the wallet's headline figures ahead of the tab's own copy, so a
 * link unfurl without the image still says what the wallet holds.
 */
export function describePortfolio(preview: PortfolioPreview, tabTitle: string): string {
    const { coldkey, name, stats } = preview;
    const wallet = `Bittensor wallet ${name ? `${name} (${coldkey})` : coldkey}`;
    const tail = 'Stake positions, trades, transfers, extrinsics and P&L on TAOApp.';
    if (!stats) return `${tabTitle} of ${wallet}: ${tail}`;
    const usd =
        stats.totalUsd === undefined
            ? ''
            : ` (${formatPreviewValue(stats.totalUsd, { prefix: '$' })})`;
    const summary = [
        `${formatPreviewValue(stats.totalTao)} TAO${usd} total value`,
        `${formatPreviewValue(stats.pnl24hTao, { signed: true })} TAO 24h`,
        `${stats.positions} ${stats.positions === 1 ? 'position' : 'positions'} in ${stats.subnets} ${stats.subnets === 1 ? 'subnet' : 'subnets'}`,
    ];
    const top = stats.holdings.slice(0, DESCRIBED_HOLDINGS).map(holding => holding.name);
    if (top.length) summary.push(`top ${top.join(', ')}`);
    return `${tabTitle} of ${wallet}: ${summary.join(', ')}. ${tail}`;
}
