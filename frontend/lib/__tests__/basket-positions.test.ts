// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { TypeRegistry } from '@polkadot/types';
import type { ApiPromise } from '@polkadot/api';
import { getRootBasketPositions } from '../subtensor-utils';

const registry = new TypeRegistry();

// Raw 32-byte pubkeys (Alice, Bob) — hex avoids ss58 decode, which needs
// wasm-crypto initialization the vitest environment does not provide.
const PUBKEY_A = '0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d';
const PUBKEY_B = '0x8eaf04151687736326c9fea17e25fc5287613693c912909cb226aa4794f26a48';
const ss58 = (pubkey: string) => registry.createType('AccountId32', pubkey).toString();

// Build the wire shape the node returns: a Vec<u8> codec whose bytes are the
// SCALE encoding of Vec<(AccountId32, u64 shares, u64 payout rao)>.
function encodePositions(entries: Array<[string, bigint, bigint]>) {
    const inner = registry.createType('Vec<(AccountId32, u64, u64)>', entries);
    // The node serializes the SCALE bytes as a JSON number array; the RPC
    // decorator turns that into a Vec<u8> element-by-element (not by decoding).
    return registry.createType('Vec<u8>', Array.from(inner.toU8a()));
}

function mockApi(getStakerPositions?: () => Promise<unknown>): ApiPromise {
    return {
        rpc: getStakerPositions ? { betaBasket: { getStakerPositions } } : { betaBasket: {} },
        createType: (type: string, value: unknown) => registry.createType(type, value),
    } as unknown as ApiPromise;
}

describe('getRootBasketPositions', () => {
    it('decodes per-validator positions and sorts by payout descending', async () => {
        const raw = encodePositions([
            [PUBKEY_A, BigInt(10), BigInt(1_000_000_000)],
            [PUBKEY_B, BigInt(20), BigInt(5_000_000_000)],
        ]);
        const api = mockApi(vi.fn().mockResolvedValue(raw));

        const positions = await getRootBasketPositions(api, ss58(PUBKEY_A));

        expect(positions).toEqual([
            { hotkey: ss58(PUBKEY_B), shares: BigInt(20), payoutRao: BigInt(5_000_000_000) },
            { hotkey: ss58(PUBKEY_A), shares: BigInt(10), payoutRao: BigInt(1_000_000_000) },
        ]);
    });

    it('returns an empty array for an empty vec', async () => {
        const api = mockApi(vi.fn().mockResolvedValue(encodePositions([])));
        await expect(getRootBasketPositions(api, ss58(PUBKEY_A))).resolves.toEqual([]);
    });

    it('returns null when the node does not expose the RPC', async () => {
        await expect(getRootBasketPositions(mockApi(), ss58(PUBKEY_A))).resolves.toBeNull();
    });

    it('returns null when the RPC rejects', async () => {
        const api = mockApi(vi.fn().mockRejectedValue(new Error('node down')));
        await expect(getRootBasketPositions(api, ss58(PUBKEY_A))).resolves.toBeNull();
    });
});
