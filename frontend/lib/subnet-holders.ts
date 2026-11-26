import { z } from 'zod';

import { MIN_HOLDER_ALPHA } from '@/lib/constants';

/** Rows per page of the Holders tab. */
export const SUBNET_HOLDERS_PAGE_SIZE = 100;

/** Largest holders the top-holders chart shows; everyone else is "Others". */
export const SUBNET_HOLDERS_TOP = 20;

/** Columns the API sorts holders by. */
export const HOLDER_SORT_COLUMNS = [
    'total_alpha_stake',
    'pct',
    'total_tao_stake',
    'total_usd_stake',
    'identity',
    'realized_pnl_tao',
    'unrealized_pnl_tao',
    'net_volume_tao_1h',
    'net_volume_tao_24h',
    'net_volume_tao_7d',
    'net_volume_tao_1m',
    'net_volume_tao_3m',
] as const;

export type HolderSortColumn = (typeof HOLDER_SORT_COLUMNS)[number];
export type HolderSortDirection = 'asc' | 'desc';

export const subnetHolderSchema = z.object({
    coldkey: z.string(),
    total_alpha_stake: z.number(),
    pct: z.number(),
    total_tao_stake: z.number(),
    total_usd_stake: z.number(),
    identity: z.string(),
    realized_pnl_tao: z.number(),
    unrealized_pnl_tao: z.number(),
    net_volume_tao_1h: z.number(),
    net_volume_tao_24h: z.number(),
    net_volume_tao_7d: z.number(),
    net_volume_tao_1m: z.number(),
    net_volume_tao_3m: z.number(),
    /** Position by total_alpha_stake among all of the subnet's holders, whatever the sort. */
    rank: z.number(),
});

export const subnetHoldersPageSchema = z.object({
    data: z.array(subnetHolderSchema),
    total: z.number(),
    page: z.number(),
    page_size: z.number(),
    next_page: z.number().nullable(),
});

export const subnetHoldersSummarySchema = z.object({
    netuid: z.number(),
    holder_count: z.number(),
    total_alpha_stake: z.number(),
    total_tao_stake: z.number(),
    total_usd_stake: z.number(),
    by_identity: z.array(
        z.object({
            identity: z.string(),
            holder_count: z.number(),
            total_alpha_stake: z.number(),
            pct: z.number(),
        })
    ),
    top_holders: z.array(
        z.object({
            coldkey: z.string(),
            identity: z.string(),
            total_alpha_stake: z.number(),
            pct: z.number(),
        })
    ),
    others_alpha_stake: z.number(),
    others_pct: z.number(),
    /** Largest absolute value of each PnL and net volume column across the subnet. */
    abs_max: z.object({
        realized_pnl_tao: z.number(),
        unrealized_pnl_tao: z.number(),
        net_volume_tao_1h: z.number(),
        net_volume_tao_24h: z.number(),
        net_volume_tao_7d: z.number(),
        net_volume_tao_1m: z.number(),
        net_volume_tao_3m: z.number(),
    }),
});

export type SubnetHolder = z.infer<typeof subnetHolderSchema>;
export type SubnetHoldersPage = z.infer<typeof subnetHoldersPageSchema>;
export type SubnetHoldersSummary = z.infer<typeof subnetHoldersSummarySchema>;

export interface SubnetHoldersPageParams {
    netuid: number;
    page: number;
    pageSize: number;
    orderBy: HolderSortColumn;
    order: HolderSortDirection;
    /** Balances below this are left out of the rows and the total. */
    minAlphaStake: number;
}

export interface SubnetHoldersSummaryParams {
    netuid: number;
    minAlphaStake: number;
    top: number;
}

/**
 * Query parameters of the holders routes, in one place: the browser client and the
 * server read of the opening view must ask for the same thing under the same cache
 * key, so neither spells the names itself.
 */
export function subnetHoldersPageSearchParams(
    params: SubnetHoldersPageParams
): Record<string, string> {
    return {
        netuid: String(params.netuid),
        page: String(params.page),
        page_size: String(params.pageSize),
        order_by: params.orderBy,
        order: params.order,
        min_alpha_stake: String(params.minAlphaStake),
    };
}

export function subnetHoldersSummarySearchParams(
    params: SubnetHoldersSummaryParams
): Record<string, string> {
    return {
        netuid: String(params.netuid),
        min_alpha_stake: String(params.minAlphaStake),
        top: String(params.top),
    };
}

/**
 * What the tab shows before anyone sorts or pages: the biggest holders first,
 * balances that render as 0.00 hidden. A server render and a tab hover start
 * the same reads, so the click finds them already in flight.
 */
export function defaultSubnetHoldersPageParams(netuid: number): SubnetHoldersPageParams {
    return {
        netuid,
        page: 1,
        pageSize: SUBNET_HOLDERS_PAGE_SIZE,
        orderBy: 'total_alpha_stake',
        order: 'desc',
        minAlphaStake: MIN_HOLDER_ALPHA,
    };
}

export function defaultSubnetHoldersSummaryParams(netuid: number): SubnetHoldersSummaryParams {
    return { netuid, minAlphaStake: MIN_HOLDER_ALPHA, top: SUBNET_HOLDERS_TOP };
}

/** The Holders tab's opening view, read together on the server for a link that opens that tab. */
export interface SubnetHoldersOpening {
    page: SubnetHoldersPage;
    summary: SubnetHoldersSummary;
    /**
     * When the server finished reading, in ms since the epoch. The browser dates the
     * seeded data by it: a read that is old by the time it is used is stale, not fresh.
     */
    readAt: number;
}
