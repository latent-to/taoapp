import { beforeEach, expect, it, vi } from 'vitest';
import { fetchHistoricalTaoPrice, fetchSubnetOhlc } from '../tao-api-service';
import { formatUsd, getExtrinsicUsdRates } from '../extrinsic-fiat';
vi.mock('../tao-api-service', () => ({
    fetchHistoricalTaoPrice: vi.fn(),
    fetchSubnetOhlc: vi.fn(),
}));
beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchHistoricalTaoPrice).mockResolvedValue([
        { timestamp: '2026-10-10T11:55:00', price: 300 },
    ]);
    vi.mocked(fetchSubnetOhlc).mockResolvedValue({ data: [] });
});
it('queries only the preceding hour, deduplicates subnets, and uses the latest valid historical quote', async () => {
    vi.mocked(fetchHistoricalTaoPrice).mockResolvedValue([
        { timestamp: '2026-10-10T11:55:00Z', price: 300 },
        { timestamp: '2026-10-10T11:50:00Z', price: 299 },
        { timestamp: '2026-10-10T12:05:00Z', price: 999 },
    ]);
    vi.mocked(fetchSubnetOhlc).mockResolvedValue({
        data: [
            {
                time_window_unix_ms: Date.parse('2026-10-10T11:55:00Z'),
                close: 0.02,
                open: 0.02,
                high: 0.02,
                low: 0.02,
                volume: 0,
            },
        ],
    });
    const rates = await getExtrinsicUsdRates('2026-10-10 12:00:00 UTC', ['TAO', 'SN1', 'SN1']);
    expect(rates.get('TAO')).toBe(300);
    expect(rates.get('SN1')).toBe(6);
    expect(fetchSubnetOhlc).toHaveBeenCalledTimes(1);
    expect(fetchHistoricalTaoPrice).toHaveBeenCalledWith(
        expect.objectContaining({
            start: '2026-10-10T11:00:00.000Z',
            end: '2026-10-10T12:00:00.000Z',
        })
    );
    expect(formatUsd(125, rates.get('SN1'))).toBe('~$750.00');
    expect(formatUsd(0.022, rates.get('TAO'), 'SN1')).toBe('~$6.60/SN1');
});
it('keeps TAO values if subnet pricing is unavailable', async () => {
    vi.mocked(fetchSubnetOhlc).mockRejectedValue(new Error('Unavailable'));
    const rates = await getExtrinsicUsdRates('2026-10-10 12:00:00 UTC', ['TAO', 'SN1']);
    expect(rates.get('TAO')).toBe(300);
    expect(rates.has('SN1')).toBe(false);
});
it('does not invent USD values when historical TAO pricing fails or is stale', async () => {
    vi.mocked(fetchHistoricalTaoPrice).mockRejectedValueOnce(new Error('Unavailable'));
    expect((await getExtrinsicUsdRates('2026-10-10 12:00:00 UTC', ['TAO'])).size).toBe(0);
    vi.mocked(fetchHistoricalTaoPrice).mockResolvedValue([
        { timestamp: '2026-10-09T12:00:00Z', price: 300 },
    ]);
    expect((await getExtrinsicUsdRates('2026-10-10 12:00:00 UTC', ['TAO'])).size).toBe(0);
});
it('preserves small nonzero estimates without displaying a false zero', () => {
    expect(formatUsd(0.000000001, 300)).toBe('~<$0.001');
    expect(formatUsd(0.000001, 300, 'SN1')).toBe('~<$0.001/SN1');
    expect(formatUsd(1.23456, 1)).toBe('~$1.235');
    expect(formatUsd(1.23456, 1, 'SN1')).toBe('~$1.235/SN1');
    expect(formatUsd(10, undefined)).toBeUndefined();
    expect(formatUsd(10, NaN)).toBeUndefined();
});
