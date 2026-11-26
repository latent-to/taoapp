import { z } from 'zod';

/** Widest candle the API serves, in minutes: one day. */
export const OHLC_MAX_MINUTES = 1440;

/** Most candles one request returns; the API rejects a larger `limit`. */
export const OHLC_MAX_LIMIT = 2000;

/**
 * Candle counts a chart asks for. Visitors' charts differ in width, so an exact count would
 * give each its own API cache key; rounding up to a step lets them share one.
 */
const OHLC_LIMIT_STEPS = [300, 500, 1000, OHLC_MAX_LIMIT] as const;

/** Smallest step holding `candles`, capped at what one request can return. */
export function ohlcLimit(candles: number): number {
    return OHLC_LIMIT_STEPS.find(step => step >= candles) ?? OHLC_MAX_LIMIT;
}

/** The API's candle width: a number and m, h or d, such as 45m, 2h or 1d. */
export type OhlcInterval = `${number}${'m' | 'h' | 'd'}`;

const MINUTES_PER_UNIT = { '': 1, H: 60, D: 1440 } as const;

/**
 * Minutes in a TradingView resolution the chart can ask for: digits are minutes ('45'), 'nH'
 * hours, 'nD' days. TradingView has no obligation to stay within a list, so any width up to a
 * day works. Weeks and months never reach the datafeed (the library builds them from daily
 * bars); seconds and ticks are not served, and neither is anything wider than a day.
 */
export function resolutionToMinutes(resolution: string): number {
    const match = /^(\d*)([HD]?)$/.exec(resolution);
    if (match && (match[1] || match[2])) {
        const unit = match[2] as keyof typeof MINUTES_PER_UNIT;
        const minutes = (match[1] === '' ? 1 : Number(match[1])) * MINUTES_PER_UNIT[unit];
        if (minutes >= 1 && minutes <= OHLC_MAX_MINUTES) {
            return minutes;
        }
    }
    throw new Error(`Unsupported chart resolution: ${resolution}`);
}

/** The API's canonical interval for a width: 60 is '1h' and 1440 is '1d'. */
export function formatInterval(minutes: number): OhlcInterval {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > OHLC_MAX_MINUTES) {
        throw new Error(`Unsupported candle width: ${minutes} minutes`);
    }
    if (minutes % 1440 === 0) return `${minutes / 1440}d`;
    if (minutes % 60 === 0) return `${minutes / 60}h`;
    return `${minutes}m`;
}

/** Start of the candle after the one containing `ms`; `ms` itself when it is on the grid. */
export function alignUpToInterval(ms: number, intervalMinutes: number): number {
    const stepMs = intervalMinutes * 60_000;
    return Math.ceil(ms / stepMs) * stepMs;
}

export const subnetOhlcBarSchema = z.object({
    time_window_unix_ms: z.number(),
    open: z.number(),
    high: z.number(),
    low: z.number(),
    close: z.number(),
    volume: z.number(),
});

export const subnetOhlcPageSchema = z.object({
    netuid: z.number(),
    interval: z.string(),
    interval_minutes: z.number(),
    /** Unix ms to pass as `end` for the page before this one; null when nothing older exists. */
    next_end: z.number().nullable(),
    data: z.array(subnetOhlcBarSchema),
});

export type SubnetOhlcBar = z.infer<typeof subnetOhlcBarSchema>;
export type SubnetOhlcPage = z.infer<typeof subnetOhlcPageSchema>;

export interface SubnetOhlcParams {
    netuid: number;
    interval: OhlcInterval;
    /** Unix ms, exclusive. Left out, the window ends with the open candle. */
    end?: number;
    limit: number;
}

export function subnetOhlcSearchParams(params: SubnetOhlcParams): Record<string, string> {
    return {
        netuid: String(params.netuid),
        interval: params.interval,
        limit: String(params.limit),
        ...(params.end === undefined ? {} : { end: String(params.end) }),
    };
}
