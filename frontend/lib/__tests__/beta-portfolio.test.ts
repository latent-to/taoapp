// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { TypeRegistry } from '@polkadot/types';
import type { ApiPromise } from '@polkadot/api';
import { getBetaPortfolio } from '../subtensor-utils';

const registry = new TypeRegistry();

// Captured from mainnet (spec 459, 2026-09-17) with
//   state_call BetaBasketRuntimeApi_get_beta_portfolio <coldkey>
// for a coldkey holding one position on tao.bot's basket. The node decodes it as
//   beta=16717944, display_beta bits=127300264729986124221579264,
//   display_price bits=19618716258637429201, value_tao=7259505,
//   spot_value_tao=7339398, provisional=false
const MAINNET_PORTFOLIO_HEX =
    '0x0456a9aee6291bd03ab6d36d4d13e2bebae7cd403518066c72fba1b417d6ddd7487818ff00000000000000d18a8b25cd2de14c690000000000d1b943297eae4310010000000000000071c56e000000000086fd6f000000000000';
const HOTKEY_PUBKEY = '0x56a9aee6291bd03ab6d36d4d13e2bebae7cd403518066c72fba1b417d6ddd748';
const COLDKEY_PUBKEY = '0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d';
const ss58 = (pubkey: string) => registry.createType('AccountId32', pubkey).toString();
const TWO_POW_64 = 18446744073709551616;

function mockApi(call?: (method: string, data: string) => Promise<unknown>): ApiPromise {
    return {
        rpc: call ? { state: { call } } : { state: {} },
        registry,
        createType: (type: string, value: unknown) => registry.createType(type, value),
    } as unknown as ApiPromise;
}

describe('getBetaPortfolio', () => {
    it('decodes the mainnet Vec<BetaPosition> payload into display units', async () => {
        const call = vi.fn().mockResolvedValue(registry.createType('Bytes', MAINNET_PORTFOLIO_HEX));
        const api = mockApi(call);

        const positions = await getBetaPortfolio(api, ss58(COLDKEY_PUBKEY));

        expect(call).toHaveBeenCalledWith(
            'BetaBasketRuntimeApi_get_beta_portfolio',
            COLDKEY_PUBKEY
        );
        expect(positions).toHaveLength(1);
        const p = positions![0];
        expect(p.hotkey).toBe(ss58(HOTKEY_PUBKEY));
        expect(p.beta).toBe(BigInt(16717944));
        expect(p.valueRao).toBe(BigInt(7259505));
        expect(p.spotValueRao).toBe(BigInt(7339398));
        expect(p.provisional).toBe(false);
        // chain display_beta is rao-scaled; the UI's β is 1e9 of those units
        expect(p.displayBeta).toBeCloseTo(127300264729986124221579264 / TWO_POW_64 / 1e9, 6);
        expect(p.displayPrice).toBeCloseTo(19618716258637429201 / TWO_POW_64, 9);
        // β × display_price (TAO per β) ≈ spot value in TAO (0.00734)
        expect(p.displayBeta * p.displayPrice).toBeCloseTo(Number(p.spotValueRao) / 1e9, 6);
    });

    it('returns an empty array for an empty vec', async () => {
        const api = mockApi(vi.fn().mockResolvedValue(registry.createType('Bytes', '0x00')));
        await expect(getBetaPortfolio(api, ss58(COLDKEY_PUBKEY))).resolves.toEqual([]);
    });

    it('returns null when state_call is unavailable', async () => {
        await expect(getBetaPortfolio(mockApi(), ss58(COLDKEY_PUBKEY))).resolves.toBeNull();
    });

    it('throws when the call rejects (callers keep their last good result)', async () => {
        const api = mockApi(vi.fn().mockRejectedValue(new Error('node down')));
        await expect(getBetaPortfolio(api, ss58(COLDKEY_PUBKEY))).rejects.toThrow('node down');
    });
});
