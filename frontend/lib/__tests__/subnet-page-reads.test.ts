import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataError } from '@/lib/data-error';
import {
    fetchCurrentTaoMetricsClient,
    fetchSubnetAlphaApyClient,
    fetchSubnetHoldersPageClient,
    fetchSubnetHoldersSummaryClient,
} from '@/lib/explorer-client';
import { defaultSubnetHoldersPageParams } from '@/lib/subnet-holders';

afterEach(() => {
    vi.unstubAllGlobals();
});

const holdersPage = {
    data: [
        {
            coldkey: '5AAAA',
            total_alpha_stake: 100,
            pct: 50,
            total_tao_stake: 10,
            total_usd_stake: 4000,
            identity: 'Hodler',
            realized_pnl_tao: -1,
            unrealized_pnl_tao: 2,
            net_volume_tao_1h: 0,
            net_volume_tao_24h: 0,
            net_volume_tao_7d: 0,
            net_volume_tao_1m: 0,
            net_volume_tao_3m: 0,
            rank: 1,
        },
    ],
    total: 2,
    page: 1,
    page_size: 1,
    next_page: 2,
};

const holdersSummary = {
    netuid: 9,
    holder_count: 2,
    total_alpha_stake: 200,
    total_tao_stake: 20,
    total_usd_stake: 8000,
    by_identity: [{ identity: 'Hodler', holder_count: 2, total_alpha_stake: 200, pct: 100 }],
    top_holders: [{ coldkey: '5AAAA', identity: 'Hodler', total_alpha_stake: 100, pct: 50 }],
    others_alpha_stake: 100,
    others_pct: 50,
    abs_max: {
        realized_pnl_tao: 1,
        unrealized_pnl_tao: 2,
        net_volume_tao_1h: 0,
        net_volume_tao_24h: 0,
        net_volume_tao_7d: 0,
        net_volume_tao_1m: 0,
        net_volume_tao_3m: 0,
    },
};

describe('subnet page proxy reads', () => {
    it('keeps the status line and does not append the proxy error body', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response(JSON.stringify({ error: 'API error: Not Found' }), {
                    status: 404,
                    statusText: 'Not Found',
                })
            )
        );

        const error = await fetchCurrentTaoMetricsClient().then(
            () => null,
            (caught: unknown) => caught
        );

        expect(error).toBeInstanceOf(DataError);
        expect((error as DataError).message).toBe('Explorer client fetch failed: 404 Not Found');
        expect((error as DataError).message).not.toContain('API error:');
    });

    it('walks alpha APR pages and stops when next_page does not advance', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(
                Response.json({ data: [{ hotkey: 'a' }], next_page: 2 }, { status: 200 })
            )
            .mockResolvedValueOnce(
                Response.json({ data: [{ hotkey: 'b' }], next_page: 2 }, { status: 200 })
            );
        vi.stubGlobal('fetch', fetch);

        const rows = await fetchSubnetAlphaApyClient({
            netuid: 8,
            start: '2026-01-01 00:00',
            page_size: 1000,
        });

        expect(rows).toEqual([{ hotkey: 'a' }, { hotkey: 'b' }]);
        expect(fetch).toHaveBeenCalledTimes(2);
        const first = String(fetch.mock.calls[0][0]);
        const second = String(fetch.mock.calls[1][0]);
        expect(first).toContain('/api/beta/apy/alpha?');
        expect(first).toContain('netuid=8');
        expect(first).toContain('page_size=1000');
        expect(first).toContain('page=1');
        expect(second).toContain('page=2');
        expect(first).toContain('start=2026-01-01');
    });

    it('asks for one row per validator and does not send a start time', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValue(Response.json({ data: [{ hotkey: 'a' }], next_page: null }));
        vi.stubGlobal('fetch', fetch);

        await fetchSubnetAlphaApyClient({ netuid: 8, latest: true, page_size: 1000 });

        const url = String(fetch.mock.calls[0][0]);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(url).toContain('latest=true');
        expect(url).toContain('netuid=8');
        expect(url).toContain('page_size=1000');
        expect(url).not.toContain('start=');
    });

    it('rejects a TAO metrics payload that is missing its price fields', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({})));
        await expect(fetchCurrentTaoMetricsClient()).rejects.toThrow(
            'TAO metrics response did not match the expected shape'
        );
    });

    it('asks the v1 holders route for one page of a subnet', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json(holdersPage));
        vi.stubGlobal('fetch', fetch);

        const page = await fetchSubnetHoldersPageClient({
            ...defaultSubnetHoldersPageParams(9),
            page: 3,
            orderBy: 'realized_pnl_tao',
            order: 'asc',
            minAlphaStake: 0,
        });

        expect(page).toEqual(holdersPage);
        const url = new URL(String(fetch.mock.calls[0][0]), 'http://localhost');
        expect(url.pathname).toBe('/api/v1/analytics/subnets/holders');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            netuid: '9',
            page: '3',
            page_size: '100',
            order_by: 'realized_pnl_tao',
            order: 'asc',
            min_alpha_stake: '0',
        });
    });

    it('asks the v1 holders summary route for the whole subnet', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json(holdersSummary));
        vi.stubGlobal('fetch', fetch);

        const summary = await fetchSubnetHoldersSummaryClient({
            netuid: 9,
            minAlphaStake: 0.005,
            top: 20,
        });

        expect(summary).toEqual(holdersSummary);
        const url = new URL(String(fetch.mock.calls[0][0]), 'http://localhost');
        expect(url.pathname).toBe('/api/v1/analytics/subnets/holders/summary');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            netuid: '9',
            min_alpha_stake: '0.005',
            top: '20',
        });
    });

    it.each([
        ['a bare list, as the beta route returned', []],
        [
            'rows without a rank',
            { ...holdersPage, data: [{ ...holdersPage.data[0], rank: undefined }] },
        ],
        ['a total that is not a number', { ...holdersPage, total: '1' }],
    ])('rejects a holders page that is %s', async (_name, body) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
        const error = await fetchSubnetHoldersPageClient(defaultSubnetHoldersPageParams(9)).then(
            () => null,
            (caught: unknown) => caught
        );

        expect(error).toBeInstanceOf(DataError);
        expect((error as DataError).source).toBe('subnet holders');
    });

    it('rejects a holders summary without its aggregates', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ netuid: 9 })));
        await expect(
            fetchSubnetHoldersSummaryClient({ netuid: 9, minAlphaStake: 0, top: 20 })
        ).rejects.toBeInstanceOf(DataError);
    });
});
