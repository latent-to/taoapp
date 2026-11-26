import { fetchHistoricalTaoPrice, fetchSubnetOhlc } from './tao-api-service';

export function parseDisplayAmount(
    value?: string
): { quantity: number; token: string } | undefined {
    const match = value?.match(/^(?:≈ )?([\d,.]+) (TAO|SN\d+)(?:\b|\/)/);
    return match ? { quantity: Number(match[1].replace(/,/g, '')), token: match[2] } : undefined;
}

export function formatUsd(quantity: number, rate?: number, perToken?: string): string | undefined {
    if (rate === undefined || !Number.isFinite(rate) || rate <= 0 || !Number.isFinite(quantity))
        return undefined;
    const value = quantity * rate;
    if (!Number.isFinite(value)) return undefined;
    const decimals = 3;
    const formatted =
        value > 0 && value < 10 ** -decimals
            ? `<$${(10 ** -decimals).toFixed(decimals)}`
            : `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: decimals })}`;
    return `~${formatted}${perToken ? `/${perToken}` : ''}`;
}

/** Historical estimates only: never silently value an old transaction at today's price. */
export async function getExtrinsicUsdRates(
    timestamp: string | undefined,
    tokens: string[]
): Promise<Map<string, number>> {
    const rates = new Map<string, number>();
    if (!timestamp || !tokens.length) return rates;
    const endMs = new Date(timestamp.replace(' UTC', 'Z').replace(' ', 'T')).getTime();
    if (!Number.isFinite(endMs)) return rates;
    const startMs = endMs - 60 * 60 * 1000;
    const start = new Date(startMs).toISOString();
    const end = new Date(endMs).toISOString();
    const subnets = Array.from(new Set(tokens)).filter(token => /^SN\d+$/.test(token));
    const [tao, ...alpha] = await Promise.all([
        fetchHistoricalTaoPrice({ start, end, frequency_min: 5, page_size: 20 }).catch(() => []),
        ...subnets.map(token =>
            fetchSubnetOhlc({ netuid: Number(token.slice(2)), start, end, interval_minutes: 5 })
                .then(response => response.data)
                .catch(() => [])
        ),
    ]);
    // Buckets are bounded to the preceding hour; API timestamps without a zone are UTC.
    const taoRows = (tao as { timestamp: string; price: number }[])
        .map(row => ({
            ...row,
            time: new Date(
                /(?:Z|[+-]\d{2}:?\d{2})$/i.test(row.timestamp) ? row.timestamp : `${row.timestamp}Z`
            ).getTime(),
        }))
        .filter(
            row =>
                row.time >= startMs &&
                row.time <= endMs &&
                row.price > 0 &&
                Number.isFinite(row.price)
        )
        .sort((a, b) => b.time - a.time);
    const taoRate = taoRows[0]?.price;
    if (!taoRate) return rates;
    rates.set('TAO', taoRate);
    alpha.forEach((rows, index) => {
        const row = (rows as { time_window_unix_ms: number; close: number }[])
            .filter(
                row =>
                    row.time_window_unix_ms >= startMs &&
                    row.time_window_unix_ms <= endMs &&
                    row.close > 0 &&
                    Number.isFinite(row.close)
            )
            .sort((a, b) => b.time_window_unix_ms - a.time_window_unix_ms)[0];
        if (row) rates.set(subnets[index], row.close * taoRate);
    });
    return rates;
}
