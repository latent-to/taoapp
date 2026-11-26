import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataError } from '@/lib/data-error';
import { loadSubnetHoldersOpening } from '@/lib/subnet-holders-opening';

vi.mock('@/lib/api-utils', () => ({ fetchFromApi: vi.fn() }));

import { fetchFromApi } from '@/lib/api-utils';

const page = {
    data: [
        {
            coldkey: '5AAAA',
            total_alpha_stake: 100,
            pct: 50,
            total_tao_stake: 10,
            total_usd_stake: 4000,
            identity: 'Hodler',
            realized_pnl_tao: 0,
            unrealized_pnl_tao: 0,
            net_volume_tao_1h: 0,
            net_volume_tao_24h: 0,
            net_volume_tao_7d: 0,
            net_volume_tao_1m: 0,
            net_volume_tao_3m: 0,
            rank: 1,
        },
    ],
    total: 1,
    page: 1,
    page_size: 100,
    next_page: null,
};

const summary = {
    netuid: 9,
    holder_count: 1,
    total_alpha_stake: 100,
    total_tao_stake: 10,
    total_usd_stake: 4000,
    by_identity: [{ identity: 'Hodler', holder_count: 1, total_alpha_stake: 100, pct: 100 }],
    top_holders: [{ coldkey: '5AAAA', identity: 'Hodler', total_alpha_stake: 100, pct: 100 }],
    others_alpha_stake: 0,
    others_pct: 0,
    abs_max: {
        realized_pnl_tao: 0,
        unrealized_pnl_tao: 0,
        net_volume_tao_1h: 0,
        net_volume_tao_24h: 0,
        net_volume_tao_7d: 0,
        net_volume_tao_1m: 0,
        net_volume_tao_3m: 0,
    },
};

beforeEach(() => {
    vi.mocked(fetchFromApi).mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('loadSubnetHoldersOpening', () => {
    it('reads the opening page and summary together from the v1 routes', async () => {
        vi.mocked(fetchFromApi).mockImplementation(async endpoint =>
            endpoint.endsWith('/summary') ? summary : page
        );

        vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);

        const read = await loadSubnetHoldersOpening(9);

        // Dated when the read finished, so the browser can tell how old it is.
        expect(read).toEqual({
            status: 'ready',
            data: { page, summary, readAt: 1_800_000_000_000 },
        });
        expect(fetchFromApi).toHaveBeenCalledWith('/api/v1/analytics/subnets/holders', {
            netuid: '9',
            page: '1',
            page_size: '100',
            order_by: 'total_alpha_stake',
            order: 'desc',
            min_alpha_stake: '0.005',
        });
        expect(fetchFromApi).toHaveBeenCalledWith('/api/v1/analytics/subnets/holders/summary', {
            netuid: '9',
            min_alpha_stake: '0.005',
            top: '20',
        });
    });

    it.each([0, -1, 1.5, Number.NaN])('reads nothing for netuid %s', async netuid => {
        expect(await loadSubnetHoldersOpening(netuid)).toEqual({ status: 'ready', data: null });
        expect(fetchFromApi).not.toHaveBeenCalled();
    });

    it('turns a failed read into an error status with plain copy', async () => {
        vi.mocked(fetchFromApi).mockRejectedValue(
            new DataError('API request failed: 500 boom', {
                kind: 'http',
                source: 'subnet holders',
                status: 500,
            })
        );

        const read = await loadSubnetHoldersOpening(9);

        expect(read).toEqual({ status: 'error', message: 'Something went wrong.' });
    });

    it('does not accept a page that does not match its schema', async () => {
        vi.mocked(fetchFromApi).mockImplementation(async endpoint =>
            endpoint.endsWith('/summary') ? summary : []
        );

        const read = await loadSubnetHoldersOpening(9);

        expect(read.status).toBe('error');
    });

    it('does not accept a summary that does not match its schema', async () => {
        vi.mocked(fetchFromApi).mockImplementation(async endpoint =>
            endpoint.endsWith('/summary') ? { netuid: 9 } : page
        );

        const read = await loadSubnetHoldersOpening(9);

        expect(read.status).toBe('error');
    });
});
