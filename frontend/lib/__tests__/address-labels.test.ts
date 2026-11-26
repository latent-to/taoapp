import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAddressLabel, fetchAddressLabels } from '../address-labels';

afterEach(() => {
    vi.unstubAllGlobals();
});

const treasury = {
    address: 'a',
    label: 'Treasury',
    kind: 'system',
    slug: '',
    image: '',
    url: '',
    source: 'curated',
    netuid: -1,
};

describe('batched label lookups', () => {
    it('coalesces and deduplicates addresses, and preserves missing labels', async () => {
        const fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => [treasury],
        });
        vi.stubGlobal('fetch', fetch);
        expect(
            await Promise.all([
                fetchAddressLabel('a'),
                fetchAddressLabel('a'),
                fetchAddressLabel('b'),
            ])
        ).toEqual([treasury, treasury, null]);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls[0][0]).toBe('/api/beta/address/labels?addresses=a&addresses=b');
    });
    it('splits large tables into bounded requests', async () => {
        const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
        vi.stubGlobal('fetch', fetch);
        await Promise.all(Array.from({ length: 101 }, (_, i) => fetchAddressLabel(String(i))));
        expect(fetch).toHaveBeenCalledTimes(2);
    });
    it('rejects failures rather than caching them as missing labels', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
        await expect(fetchAddressLabel('a')).rejects.toThrow('Labels unavailable');
    });
});

describe('bulk label lookups', () => {
    const valid = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
    it('skips invalid addresses, deduplicates, and keys the result by address', async () => {
        const fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => [{ ...treasury, address: valid }],
        });
        vi.stubGlobal('fetch', fetch);
        const labels = await fetchAddressLabels([valid, valid, 'not-an-address']);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls[0][0]).toBe(`/api/beta/address/labels?addresses=${valid}`);
        expect(labels.get(valid)?.label).toBe('Treasury');
        expect(labels.size).toBe(1);
    });
    it('makes no request when nothing is valid', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        expect((await fetchAddressLabels(['x'])).size).toBe(0);
        expect(fetch).not.toHaveBeenCalled();
    });
});
