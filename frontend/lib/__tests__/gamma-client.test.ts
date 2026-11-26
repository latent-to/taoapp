// @vitest-environment node
import { QueryClient } from '@tanstack/react-query';
import { encodeAddress } from '@polkadot/util-crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataError } from '../data-error';
import {
    gammaDepositQuery,
    gammaDepositsQuery,
    gammaHistoryQuery,
    gammaQuoteQuery,
    gammaServicesQuery,
} from '../gamma-client';

const A = encodeAddress(new Uint8Array(32).fill(10), 42);
const B = encodeAddress(new Uint8Array(32).fill(20), 42);
const genesisHash = `0x${'12'.repeat(32)}`;
const blockHash = `0x${'34'.repeat(32)}`;
const at = { genesisHash, blockHash };
const snapshot = {
    genesis_hash: genesisHash,
    block_hash: blockHash,
    block_number: 8_432_000,
    network: 'Bittensor',
};
const slot = {
    netuid: 594,
    hotkey: B,
    coldkey: A,
    spender: A,
    balance: '18446744073709551615',
    daily_spend_cap: '0',
    spendable: '0',
};
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const stub = (body: unknown) =>
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(body))
    );

afterEach(() => vi.unstubAllGlobals());

describe('Gamma read client', () => {
    it('validates exact values, paused cap and a genuinely vacant slot', async () => {
        const query = gammaDepositQuery(at, 594, B);
        stub({ snapshot, deposit: slot });
        await expect(client().fetchQuery(query)).resolves.toEqual({ snapshot, deposit: slot });
        for (const deposit of [
            { ...slot, balance: 3 },
            { ...slot, daily_spend_cap: 'invalid' },
            { ...slot, balance: '18446744073709551616' },
            { ...slot, spendable: '1' },
            { ...slot, hotkey: A },
        ]) {
            stub({ snapshot, deposit });
            await expect(client().fetchQuery(query)).rejects.toBeInstanceOf(DataError);
        }
        stub({ snapshot, deposit: null });
        await expect(client().fetchQuery(query)).resolves.toEqual({ snapshot, deposit: null });
    });

    it('checks requested network, block, and owner before accepting returned data', async () => {
        const query = gammaDepositsQuery(at, A);
        stub({ snapshot: { ...snapshot, genesis_hash: blockHash }, deposits: [] });
        await expect(client().fetchQuery(query)).rejects.toThrow(/requested state/);
        stub({ snapshot: { ...snapshot, block_hash: genesisHash }, deposits: [] });
        await expect(client().fetchQuery(query)).rejects.toThrow(/requested state/);
        stub({ snapshot, deposits: [{ ...slot, coldkey: B }] });
        await expect(client().fetchQuery(query)).rejects.toThrow(/requested state/);
    });

    it('includes source position, destination, owner and exact input in quote identity', async () => {
        const input = {
            netuid: 594,
            account: A,
            depositHotkey: A,
            source: 'stake' as const,
            sourceStakeHotkey: B,
            amount: BigInt('9223372036854775808'),
        };
        const query = gammaQuoteQuery(at, input);
        const response = {
            snapshot,
            netuid: 594,
            source: 'stake',
            amount: input.amount.toString(),
            alpha_burned: input.amount.toString(),
            valuation_rao: '101',
            gamma_out: '123',
        };
        stub(response);
        await expect(client().fetchQuery(query)).resolves.toEqual(response);
        const url = vi.mocked(fetch).mock.calls[0][0];
        expect(url).toBe(
            `/api/v1/gamma/quote?genesis_hash=${genesisHash}&netuid=594&source=stake&amount=9223372036854775808&block_hash=${blockHash}`
        );
        expect(query.queryKey).not.toEqual(
            gammaQuoteQuery(at, { ...input, depositHotkey: B }).queryKey
        );
        expect(query.queryKey).not.toEqual(
            gammaQuoteQuery(at, { ...input, sourceStakeHotkey: A }).queryKey
        );
        expect(query.queryKey).not.toEqual(gammaQuoteQuery(at, { ...input, account: B }).queryKey);
        expect(query.queryKey).not.toEqual(
            gammaQuoteQuery(at, { ...input, amount: input.amount + BigInt(1) }).queryKey
        );
        stub({ ...response, source: 'tao' });
        await expect(client().fetchQuery(query)).rejects.toThrow(/requested state/);
    });

    it('retains indexed history coverage and supports inbound Move and emission credits', async () => {
        const event = {
            block: snapshot.block_number,
            extrinsic_idx: 0,
            event_idx: 2,
            timestamp: '2026-11-13T10:00:00Z',
            netuid: 594,
            coldkey: A,
        };
        const response = {
            snapshot,
            coverage: { source: 'indexed', observed_through: 8_431_999 },
            next_cursor: 'page2',
            events: [
                {
                    ...event,
                    event_name: 'GammaMoved',
                    hotkey: A,
                    destination_hotkey: B,
                    gamma_amount: '1',
                },
                {
                    ...event,
                    event_name: 'GammaEmissionMinted',
                    source_netuid: 9,
                    hotkey: B,
                    spender: A,
                    alpha_sold: '4',
                    tao_rao: '3',
                    alpha_burned: '2',
                    valuation_rao: '1',
                    gamma_amount: '5',
                },
            ],
        };
        stub(response);
        const query = gammaHistoryQuery(at, { owner: A, netuid: 594, hotkey: B });
        await expect(client().fetchQuery(query)).resolves.toEqual(response);
        expect(gammaHistoryQuery(at, { owner: A, cursor: 'page2' }).queryKey).not.toEqual(
            query.queryKey
        );
        expect(() => gammaHistoryQuery({ genesisHash }, { owner: A, cursor: 'page2' })).toThrow(
            /snapshot/
        );
    });

    it('preserves untrusted service URL as data and represents outages separately', async () => {
        const query = gammaServicesQuery(at);
        const response = {
            snapshot,
            gamma_enabled: true,
            subnets: [{ netuid: 594, subnet_gamma_enabled: true }],
            services: [
                {
                    netuid: 594,
                    subnet_gamma_enabled: true,
                    hotkey: B,
                    spender: A,
                    url: 'javascript:alert(1)',
                },
            ],
        };
        stub(response);
        await expect(client().fetchQuery(query)).resolves.toEqual(response);
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response('', { status: 503 }))
        );
        await expect(client().fetchQuery(query)).rejects.toMatchObject({
            kind: 'http',
            status: 503,
        });
    });
});
