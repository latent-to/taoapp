import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheLife } from 'next/cache';
import {
    fetchAddressLabelsServer,
    fetchAllSubnetsIdentities,
    fetchColdkeyPortfolioAllocation,
    fetchCurrentTaoMetrics,
} from '@/lib/tao-api-service';
import {
    describePortfolio,
    formatPreviewValue,
    getPortfolioPreview,
    summarizePositions,
} from '../portfolio-preview';
import type { AddressLabel } from '@/lib/address-labels';
import type { AllocationPosition, PortfolioAllocationResponse, TaoMetrics } from '@/types';

vi.mock('next/cache', () => ({ cacheLife: vi.fn() }));
vi.mock('@/lib/tao-api-service', () => ({
    fetchAddressLabelsServer: vi.fn(),
    fetchAllSubnetsIdentities: vi.fn(),
    fetchColdkeyPortfolioAllocation: vi.fn(),
    fetchCurrentTaoMetrics: vi.fn(),
}));

const COLDKEY = '5CSMsdmTV2Sv518onwjc2rYD3DL8howvBNaSnXRJLSjTQrRs';

const label = (name: string): AddressLabel => ({
    address: COLDKEY,
    label: name,
    kind: 'exchange',
    slug: 'kraken',
    image: '',
    url: '',
    source: 'curated',
    netuid: -1,
});

const position = (
    netuid: number,
    taoStaked: number,
    hotkey = `hk${netuid}`
): AllocationPosition => ({
    coldkey: COLDKEY,
    hotkey,
    netuid,
    stake: taoStaked * 10,
    tao_staked: taoStaked,
    block_number: 0,
});

const allocation = (positions: AllocationPosition[]): PortfolioAllocationResponse => ({
    positions,
    totals_by_subnet: [],
    portfolio_total: {
        pnl_24h_tao: 0.25,
        realized_pnl_tao: 0,
        unrealized_pnl_tao: -1.5,
        reward_earnings_tao: 0,
        total_pnl_tao: 0,
        total_tao_spent: 0,
        total_tao_received: 0,
    },
});

const metrics = { price: 200, timestamp: '2026-11-03T15:49:16.871000Z' } as TaoMetrics;

describe('summarizePositions', () => {
    const names = new Map([[12, 'Compute Horde']]);

    it('totals every position, sets the free balance apart and ranks subnets by value', () => {
        const summary = summarizePositions(
            [
                position(-1, 2, 'free_balance'),
                position(12, 5, 'a'),
                position(12, 3, 'b'),
                position(0, 6),
                position(64, 1),
            ],
            names
        );
        expect(summary.totalTao).toBe(17);
        expect(summary.freeTao).toBe(2);
        expect(summary.positions).toBe(4);
        expect(summary.subnets).toBe(3);
        expect(summary.holdings.map(h => [h.netuid, h.name, h.taoValue])).toEqual([
            [12, 'Compute Horde', 8],
            [0, 'Root', 6],
            [64, 'Subnet 64', 1],
        ]);
        expect(summary.holdings[0].share).toBeCloseTo(8 / 17);
    });

    it('keeps only the largest holdings', () => {
        const summary = summarizePositions(
            [1, 2, 3, 4, 5, 6, 7].map(netuid => position(netuid, netuid)),
            names
        );
        expect(summary.holdings.map(h => h.netuid)).toEqual([7, 6, 5]);
        expect(summary.subnets).toBe(7);
    });

    it('gives an empty wallet zero shares instead of NaN', () => {
        expect(summarizePositions([], names)).toEqual({
            totalTao: 0,
            freeTao: 0,
            positions: 0,
            subnets: 0,
            holdings: [],
        });
    });
});

describe('formatPreviewValue', () => {
    it.each([
        [0.239275, {}, '0.24'],
        [45.91, {}, '45.91'],
        [10414.2, { prefix: '$' }, '$10,414'],
        [1234567, {}, '1.23M'],
        [-1992.4, { prefix: '$' }, '-$1,992'],
        [0.04, { signed: true }, '+0.04'],
        [-0.5, { signed: true, prefix: '$' }, '-$0.5'],
        [0, { signed: true }, '+0'],
    ])('formats %s as %s', (value, options, expected) => {
        expect(formatPreviewValue(value, options)).toBe(expected);
    });
});

describe('getPortfolioPreview', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([]);
        vi.mocked(fetchAllSubnetsIdentities).mockResolvedValue([
            { netuid: 12, subnet_name: 'Compute Horde' },
            { netuid: 64, subnet_name: '' },
        ] as never);
        vi.mocked(fetchCurrentTaoMetrics).mockResolvedValue(metrics);
        vi.mocked(fetchColdkeyPortfolioAllocation).mockResolvedValue(
            allocation([position(-1, 2, 'free_balance'), position(12, 5), position(64, 3)])
        );
    });

    it('does not call the API for a malformed coldkey', async () => {
        await expect(getPortfolioPreview('not-a-coldkey')).resolves.toEqual({
            coldkey: 'not-a-coldkey',
        });
        expect(fetchColdkeyPortfolioAllocation).not.toHaveBeenCalled();
    });

    it('prices the totals and names the wallet and its subnets', async () => {
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([label(' Kraken ')]);
        const preview = await getPortfolioPreview(COLDKEY);
        expect(preview.name).toBe('Kraken');
        expect(preview.stats).toMatchObject({
            totalTao: 10,
            totalUsd: 2000,
            freeTao: 2,
            pnl24hTao: 0.25,
            unrealizedPnlTao: -1.5,
            positions: 2,
            subnets: 2,
            price: 200,
        });
        expect(preview.stats?.holdings.map(h => h.name)).toEqual(['Compute Horde', 'Subnet 64']);
        expect(cacheLife).toHaveBeenCalledWith({ revalidate: 60, expire: 300 });
        expect(cacheLife).not.toHaveBeenCalledWith({ revalidate: 15, expire: 60 });
    });

    it('drops the figures when the allocation has an unexpected shape', async () => {
        vi.mocked(fetchColdkeyPortfolioAllocation).mockResolvedValue({} as never);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect(getPortfolioPreview(COLDKEY)).resolves.toEqual({ coldkey: COLDKEY });
        expect(cacheLife).toHaveBeenLastCalledWith({ revalidate: 15, expire: 60 });
        warn.mockRestore();
    });

    it.each([
        [
            'unavailable',
            () => vi.mocked(fetchCurrentTaoMetrics).mockRejectedValue(new Error('down')),
        ],
        [
            'zero',
            () => vi.mocked(fetchCurrentTaoMetrics).mockResolvedValue({ ...metrics, price: 0 }),
        ],
    ])('leaves USD out when the price is %s', async (_case, arrange) => {
        arrange();
        const preview = await getPortfolioPreview(COLDKEY);
        expect(preview.stats).toMatchObject({
            totalTao: 10,
            totalUsd: undefined,
            price: undefined,
        });
    });

    it('keeps the name and drops the figures when the allocation fails, briefly cached', async () => {
        vi.mocked(fetchColdkeyPortfolioAllocation).mockRejectedValue(new Error('API down'));
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([label('Kraken')]);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect(getPortfolioPreview(COLDKEY)).resolves.toEqual({
            coldkey: COLDKEY,
            name: 'Kraken',
        });
        expect(cacheLife).toHaveBeenLastCalledWith({ revalidate: 15, expire: 60 });
        warn.mockRestore();
    });
});

describe('describePortfolio', () => {
    it('leads with the figures and names the largest holdings', () => {
        const description = describePortfolio(
            {
                coldkey: COLDKEY,
                stats: {
                    totalTao: 45.91,
                    totalUsd: 10414,
                    pnl24hTao: 0.04,
                    unrealizedPnlTao: 8.76,
                    freeTao: 0.24,
                    positions: 41,
                    subnets: 39,
                    price: 226,
                    holdings: ['Compute Horde', 'Root', 'Swarm', 'Chutes', 'Targon'].map(
                        (name, index) => ({ netuid: index, name, taoValue: 1, share: 0.1 })
                    ),
                },
            },
            'Trades'
        );
        expect(description).toBe(
            `Trades of Bittensor wallet ${COLDKEY}: 45.91 TAO ($10,414) total value, +0.04 TAO 24h, 41 positions in 39 subnets, top Compute Horde, Root, Swarm. Stake positions, trades, transfers, extrinsics and P&L on TAOApp.`
        );
    });

    it('describes a single position and an unpriced total in the singular and without USD', () => {
        const description = describePortfolio(
            {
                coldkey: COLDKEY,
                name: 'Kraken',
                stats: {
                    totalTao: 3,
                    pnl24hTao: -0.5,
                    unrealizedPnlTao: 0,
                    freeTao: 0,
                    positions: 1,
                    subnets: 1,
                    holdings: [{ netuid: 64, name: 'Chutes', taoValue: 3, share: 1 }],
                },
            },
            'Positions'
        );
        expect(description).toBe(
            `Positions of Bittensor wallet Kraken (${COLDKEY}): 3 TAO total value, -0.5 TAO 24h, 1 position in 1 subnet, top Chutes. Stake positions, trades, transfers, extrinsics and P&L on TAOApp.`
        );
    });

    it('falls back to the tab copy without figures', () => {
        expect(describePortfolio({ coldkey: COLDKEY }, 'Positions')).toBe(
            `Positions of Bittensor wallet ${COLDKEY}: Stake positions, trades, transfers, extrinsics and P&L on TAOApp.`
        );
    });
});
