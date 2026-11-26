import { format } from 'date-fns';
import type { ChartDataPoint } from '@/types';
import { parseUtc } from '@/lib/format-date';

export interface TradePrint {
    id: string;
    time: number;
    price: number;
    isBuy: boolean;
    amountTao: number;
}

export interface TradeMarkerTooltipState {
    prints: TradePrint[];
    x: number;
    y: number;
}

/** Font Awesome 4 circle + arrows (TradingView icon drawings). */
export const TRADE_ICON_CIRCLE = 0xf111;
export const TRADE_ICON_ARROW_UP = 0xf062;
export const TRADE_ICON_ARROW_DOWN = 0xf063;
export const TRADE_ICON_SIZE = 32;
export const TRADE_ARROW_SIZE = 16;
export const TRADE_BG_BUY = '#163d2c';
export const TRADE_BG_SELL = '#3d1818';
export const TRADE_ARROW_BUY = '#3dd68c';
export const TRADE_ARROW_SELL = '#f14c4c';

export function toUnixSeconds(timestamp: Date | string | number): number | null {
    if (timestamp instanceof Date) {
        const ms = timestamp.getTime();
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    }
    if (typeof timestamp === 'number') {
        return Math.floor(timestamp > 1e12 ? timestamp / 1000 : timestamp);
    }
    const ms = parseUtc(timestamp).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function asString(value: Date | number | string | undefined): string {
    return typeof value === 'string' ? value : '';
}

function asNumber(value: Date | number | string | undefined): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

export function isChartTrade(tx: ChartDataPoint): boolean {
    const eventId = asString(tx.event_id);
    if (eventId !== 'StakeAdded' && eventId !== 'StakeRemoved') {
        return false;
    }
    return (asString(tx.op_type) || 'trade') === 'trade';
}

export function tradesToPrints(rows: ChartDataPoint[]): TradePrint[] {
    const prints: TradePrint[] = [];
    rows.forEach((tx, index) => {
        if (!isChartTrade(tx)) return;
        const time = toUnixSeconds(tx.timestamp);
        const price = asNumber(tx.price);
        if (time === null || price === null) return;
        prints.push({
            id: `${time}-${index}`,
            time,
            price,
            isBuy: asString(tx.event_id) === 'StakeAdded',
            amountTao: asNumber(tx.amount_in) ?? 0,
        });
    });
    return prints;
}

export function formatTaoAmount(amount: number): string {
    if (!Number.isFinite(amount)) return '0';
    const abs = Math.abs(amount);
    if (abs >= 0.01) return amount.toFixed(2);
    return amount.toPrecision(3);
}

export function formatTradeTooltip(print: TradePrint): string {
    const action = print.isBuy ? 'Bought' : 'Sold';
    const when = format(new Date(print.time * 1000), 'MMM d, h:mm a');
    return `${action} ${formatTaoAmount(print.amountTao)} τ on ${when}`;
}

export function resolutionToIntervalSeconds(resolution: string): number {
    const multiplier = parseInt(resolution, 10) || 1;
    if (resolution.includes('D')) return multiplier * 1440 * 60;
    if (resolution.includes('W')) return multiplier * 10080 * 60;
    if (resolution.includes('H')) return multiplier * 60 * 60;
    if (resolution.includes('M') && !/^\d+$/.test(resolution)) {
        return multiplier * 30 * 1440 * 60;
    }
    return multiplier * 60;
}

export function normalizeUnixSeconds(time: number): number {
    return time > 1e12 ? Math.floor(time / 1000) : Math.floor(time);
}

export function barStartSeconds(time: number, intervalSeconds: number): number {
    const safeInterval = intervalSeconds > 0 ? intervalSeconds : 60;
    return Math.floor(normalizeUnixSeconds(time) / safeInterval) * safeInterval;
}

/**
 * Trades on the same bar as the crosshair, close enough in price to the pointer.
 * Several prints on one candle are all returned when they sit near the cursor.
 */
export function findHoveredTrades(
    prints: TradePrint[],
    time: number,
    price: number,
    intervalSeconds: number,
    priceThreshold: number
): TradePrint[] {
    if (!Number.isFinite(time) || !Number.isFinite(price) || prints.length === 0) {
        return [];
    }
    const barStart = barStartSeconds(time, intervalSeconds);
    const onBar = prints.filter(print => barStartSeconds(print.time, intervalSeconds) === barStart);
    if (onBar.length === 0) return [];

    const threshold = Number.isFinite(priceThreshold) && priceThreshold > 0 ? priceThreshold : 0;
    const nearby = onBar.filter(print => Math.abs(print.price - price) <= threshold);
    if (nearby.length === 0) return [];

    return [...nearby].sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
}

export function priceHoverThreshold(visibleFrom: number, visibleTo: number, fallbackPrice: number) {
    const span = visibleTo - visibleFrom;
    if (Number.isFinite(span) && span > 0) return span * 0.04;
    const abs = Math.abs(fallbackPrice);
    return abs > 0 ? abs * 0.08 : 0.01;
}
