import { describe, expect, it } from 'vitest';
import { chainFundToDetail, chainFundToListItem } from '@/lib/basket-chain';
import type { BasketFund } from '@/types';

const FUND: BasketFund = {
    timestamp: '2026-09-22T10:00:00.000Z',
    hotkey: 'HOT',
    name: '',
    shares: 1_000,
    nav_tao: 100,
    realizable_nav_tao: 95,
    share_price: 0.1,
    deposited_tao: 120,
    redeemed_tao: 30,
    num_holdings: 4,
    chain_holdings: [
        { netuid: 0, alpha: 10, tao_value: 10, realizable_tao: 10 },
        { netuid: 64, alpha: 500, tao_value: 50, realizable_tao: 48 },
        { netuid: 3, alpha: 200, tao_value: 30, realizable_tao: 29 },
        { netuid: 8, alpha: 100, tao_value: 10, realizable_tao: 9 },
    ],
};

describe('chainFundToListItem', () => {
    it('keeps the top-3 holdings and the cash share from the chain payload', () => {
        const row = chainFundToListItem(FUND);
        expect(row.top_holdings.map(h => h.netuid)).toEqual([64, 3, 0]);
        expect(row.top_holdings[0].pct_of_nav).toBeCloseTo(50);
        expect(row.holding_netuids).toEqual([3, 8, 64]);
        expect(row.cash_pct).toBeCloseTo(10);
        expect(row.num_holdings).toBe(4);
        expect(row.num_subnets).toBe(3);
        expect(row.display_price).toBeNull();
        expect(row.fund_apy).toBeNull();
    });
});

describe('chainFundToDetail', () => {
    it('builds holdings with NAV shares and no API-only fields', () => {
        const detail = chainFundToDetail(FUND);
        expect(detail.holdings).toHaveLength(4);
        expect(detail.holdings.find(h => h.netuid === 64)?.pct_of_nav).toBeCloseTo(50);
        expect(detail.pricing).toBeNull();
        expect(detail.index).toBeNull();
        expect(detail.fund.top_holdings).toHaveLength(3);
    });
});
