import { describe, expect, it } from 'vitest';
import {
    barStartSeconds,
    findHoveredTrades,
    formatTaoAmount,
    formatTradeTooltip,
    priceHoverThreshold,
    resolutionToIntervalSeconds,
    tradesToPrints,
    type TradePrint,
} from '../trade-marks';

const buy: TradePrint = {
    id: 'buy-1',
    time: 1_704_067_200,
    price: 1.5,
    isBuy: true,
    amountTao: 2.1,
};

const sell: TradePrint = {
    id: 'sell-1',
    time: 1_704_067_400,
    price: 1.52,
    isBuy: false,
    amountTao: 0.5,
};

describe('tradesToPrints', () => {
    it('keeps stake/unstake prints and skips same-netuid moves', () => {
        const prints = tradesToPrints([
            {
                timestamp: '2024-01-01T00:00:00Z',
                price: 1.5,
                event_id: 'StakeAdded',
                amount_in: 2,
            },
            {
                timestamp: '2024-01-01T00:00:00Z',
                price: 1.5,
                event_id: 'StakeAdded',
                amount_in: 9,
                op_type: 'move',
            },
            {
                timestamp: '2024-01-01T00:00:00Z',
                price: 1.2,
                event_id: 'StakeRemoved',
                amount_in: 0.5,
            },
        ] as never);

        expect(prints).toHaveLength(2);
        expect(prints[0]).toMatchObject({ isBuy: true, amountTao: 2, price: 1.5 });
        expect(prints[1]).toMatchObject({ isBuy: false, amountTao: 0.5, price: 1.2 });
    });
});

describe('formatTradeTooltip', () => {
    it('reads like a DexScreener print', () => {
        expect(formatTradeTooltip(buy)).toMatch(/^Bought 2\.10 τ on /);
        expect(formatTradeTooltip(sell)).toMatch(/^Sold 0\.50 τ on /);
    });
});

describe('formatTaoAmount', () => {
    it('keeps small prints readable', () => {
        expect(formatTaoAmount(12.345)).toBe('12.35');
        expect(formatTaoAmount(0.5)).toBe('0.50');
        expect(formatTaoAmount(0.000456)).toBe('0.000456');
    });
});

describe('findHoveredTrades', () => {
    it('returns same-bar prints near the pointer price', () => {
        const matches = findHoveredTrades([buy, sell], buy.time, 1.505, 900, 0.05);
        expect(matches.map(print => print.id)).toEqual(['buy-1', 'sell-1']);
    });

    it('ignores prints on another bar or too far in price', () => {
        expect(findHoveredTrades([buy], buy.time + 3600, 1.5, 900, 0.05)).toEqual([]);
        expect(findHoveredTrades([buy], buy.time, 3, 900, 0.05)).toEqual([]);
    });
});

describe('resolutionToIntervalSeconds', () => {
    it('maps TradingView resolutions to seconds', () => {
        expect(resolutionToIntervalSeconds('15')).toBe(900);
        expect(resolutionToIntervalSeconds('1H')).toBe(3600);
        expect(resolutionToIntervalSeconds('1M')).toBe(30 * 1440 * 60);
        expect(resolutionToIntervalSeconds('1D')).toBe(86400);
    });
});

describe('barStartSeconds', () => {
    it('snaps unix seconds onto the bar open', () => {
        expect(barStartSeconds(1_704_067_400, 900)).toBe(1_704_067_200);
    });
});

describe('priceHoverThreshold', () => {
    it('uses a slice of the visible range when available', () => {
        expect(priceHoverThreshold(1, 2, 1.5)).toBeCloseTo(0.04);
        expect(priceHoverThreshold(NaN, NaN, 2)).toBeCloseTo(0.16);
    });
});
