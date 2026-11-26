// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TypeRegistry } from '@polkadot/types';
import { encodeAddress } from '@polkadot/util-crypto';
import type { ApiPromise } from '@polkadot/api';
import {
    createGammaReceipt,
    evaluateGammaEvents,
    gammaReceiptEvents,
    loadGammaReceipt,
    recordGammaSignedStage,
    recoverGammaReceipt,
    saveGammaReceipt,
    type GammaReceipt,
    type GammaReceiptEvent,
} from '../gamma-receipts';
import type { GammaIntent } from '../gamma-operations';
import type { GammaReview } from '../gamma-preflight';
import { fetchExtrinsicByHash } from '../tao-api-service';
vi.mock('../tao-api-service', () => ({ fetchExtrinsicByHash: vi.fn() }));
const A = encodeAddress(new Uint8Array(32).fill(1));
const B = encodeAddress(new Uint8Array(32).fill(2));
const C = encodeAddress(new Uint8Array(32).fill(3));
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const registry = new TypeRegistry();
const number = (n: number) => registry.createType('u32', n);
function store() {
    const data = new Map<string, string>();
    return {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => {
            data.set(k, v);
        },
        data,
    };
}
function receipt(): GammaReceipt {
    const r = createGammaReceipt({
        execution: {
            genesisHash: hash(0),
            effectiveAccount: A,
            signer: A,
            route: 'plain',
            proxy: null,
        },
        intent: {
            kind: 'spend',
            netuid: 1,
            hotkey: B,
            amount: BigInt('9007199254740993'),
            reference: hash(4),
        },
        call: { kind: 'spend' },
        tx: { method: { toHex: () => '0x0001', hash: { toHex: () => hash(5) } } },
        runtime: { specVersion: 490, transactionVersion: 1 },
        details: { kind: 'deposit', deposit: { coldkey: C, spender: A, daily_spend_cap: null } },
    } as unknown as GammaReview);
    recordGammaSignedStage(r, {
        stage: 'transaction',
        hash: hash(9),
        nonce: '8',
        era: '0x1500',
        tip: '0',
        feeRao: '10',
        recoveryFrom: '100',
        recoveryThrough: '108',
    });
    return r;
}
const success: GammaReceiptEvent = { section: 'system', method: 'ExtrinsicSuccess', fields: {} };
function spent(): GammaReceiptEvent {
    return {
        section: 'subtensorModule',
        method: 'GammaSpent',
        fields: {
            netuid: '1',
            hotkey: B,
            coldkey: C,
            spender: A,
            amount: '9007199254740993',
            reference: hash(4),
        },
    };
}
function chain(
    r: GammaReceipt,
    included?: number,
    final = 110,
    events: GammaReceiptEvent[] = [spent(), success]
) {
    const records = (events: GammaReceiptEvent[]) =>
        events.map(event => ({
            phase: { isApplyExtrinsic: true, asApplyExtrinsic: number(0) },
            event: {
                section: event.section,
                method: event.method,
                meta: {
                    fields: Object.keys(event.fields).map(name => ({
                        name: { isSome: true, unwrap: () => ({ toString: () => name }) },
                    })),
                },
                data: Object.values(event.fields).map(value => ({
                    toJSON: () => value,
                    toString: () => value,
                })),
            },
        }));
    const api = {
        genesisHash: { toHex: () => hash(0) },
        rpc: {
            chain: {
                getFinalizedHead: vi.fn(async () => hash(final)),
                getHeader: vi.fn(async (h: string) => ({ number: number(Number(BigInt(h))) })),
                getBlockHash: vi.fn(async (height: string | number) => ({
                    toHex: () => hash(Number(height)),
                })),
                getBlock: vi.fn(async (h: string) => ({
                    block: {
                        extrinsics:
                            Number(BigInt(h)) === included
                                ? [{ hash: { toHex: () => r.stages[0].hash } }]
                                : [],
                    },
                })),
            },
        },
        at: vi.fn(async () => ({
            query: { system: { events: async () => records(events) } },
        })),
    };
    return api;
}
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchExtrinsicByHash).mockRejectedValue(new Error('404'));
});
describe('Gamma durable receipts and canonical recovery', () => {
    it.each(['removed', 'rejected', 'executed elsewhere', 're-announced later'])(
        'keeps %s announcement outcomes unknown without causal evidence',
        async cause => {
            const r = receipt();
            r.execution.proxy = { proxyType: 'Any', delay: 3 };
            r.stages[0].stage = 'announcement';
            const announced = {
                section: 'proxy',
                method: 'Announced',
                fields: { real: A, proxy: A, callhash: r.callHash },
            };
            const api = chain(r, 102, 110, [announced, success]);
            const at = await api.at();
            let rows = [{ real: A, callHash: r.callHash, height: 102 }];
            const announcements = vi.fn(async () => ({ toJSON: () => [rows, '0'] }));
            api.at.mockResolvedValue({
                ...at,
                query: { ...at.query, proxy: { announcements } },
            } as never);
            const storage = store();
            await recoverGammaReceipt(api as never, r, storage);
            expect(r.status).toBe('announced');
            const evidence = structuredClone(r.stages);
            rows =
                cause === 're-announced later'
                    ? [{ real: A, callHash: r.callHash, height: 109 }]
                    : [];
            for (let i = 0; i < 2; i++) {
                await recoverGammaReceipt(api as never, r, storage);
                expect(r.status).toBe('unknown');
                expect(r.announcementState).toBe('missing');
                expect(r.stages).toEqual(evidence);
                expect(r.events).toEqual([announced, success]);
            }
            expect(announcements).toHaveBeenCalledTimes(3);
            expect(api.at).toHaveBeenLastCalledWith(hash(110));
            expect(loadGammaReceipt(r.operationId, storage)?.status).toBe('unknown');
        }
    );
    it('round trips exact amounts; strips unrelated and signed fields before storage', () => {
        const r = receipt();
        const storage = store();
        saveGammaReceipt(
            { ...r, signedBytes: 'never', ciphertext: 'never' } as GammaReceipt,
            storage
        );
        const saved = [...storage.data.values()][0];
        expect(saved).toContain('9007199254740993');
        expect(saved).not.toContain('never');
        expect(loadGammaReceipt(r.operationId, storage)?.intent).toEqual(r.intent);
    });
    it('fails closed on persistence rejection or missing readback', () => {
        expect(() =>
            saveGammaReceipt(receipt(), {
                setItem: () => {
                    throw new Error('quota');
                },
                getItem: () => null,
            })
        ).toThrow('quota');
        expect(() =>
            saveGammaReceipt(receipt(), { setItem: () => {}, getItem: () => null })
        ).toThrow('durably');
    });
    it('rejects a second signing attempt for an existing stage', () => {
        const r = receipt();
        expect(() => recordGammaSignedStage(r, r.stages[0])).toThrow('already');
    });
    it('requires exact owner, spender, reference and amount; SpendSkipped is separate', () => {
        const r = receipt();
        expect(evaluateGammaEvents(r, [spent(), success])).toBe('succeeded');
        for (const field of ['coldkey', 'hotkey', 'spender', 'reference', 'amount']) {
            expect(
                evaluateGammaEvents(r, [
                    { ...spent(), fields: { ...spent().fields, [field]: 'wrong' } },
                    success,
                ])
            ).toBe('unknown');
        }
        expect(evaluateGammaEvents(r, [{ ...spent(), method: 'GammaSpendSkipped' }, success])).toBe(
            'skipped'
        );
        expect(evaluateGammaEvents(r, [success])).toBe('unknown');
    });
    it.each([
        ['system', 'ExtrinsicFailed', {}],
        ['proxy', 'ProxyExecuted', { result: '{"err":{"module":{}}}' }],
        ['utility', 'BatchInterrupted', {}],
        ['utility', 'ItemFailed', {}],
        ['utility', 'BatchCompletedWithErrors', {}],
    ])('rejects nested failure %s.%s', (section, method, fields) => {
        expect(
            evaluateGammaEvents(receipt(), [spent(), success, { section, method, fields }])
        ).toBe('failed');
    });
    it.each([
        [{ kind: 'close', netuid: 1, hotkey: B }, 'GammaDepositClosed', { coldkey: A, hotkey: B }],
        [
            { kind: 'move', netuid: 1, hotkey: B, destinationHotkey: C, amount: BigInt(20) },
            'GammaMoved',
            { coldkey: A, originhotkey: B, destinationhotkey: C, amount: '12' },
        ],
        [
            { kind: 'setSpender', netuid: 1, hotkey: B, spender: C },
            'GammaDepositSpenderSet',
            { coldkey: A, hotkey: B, spender: C },
        ],
        [
            { kind: 'setCap', netuid: 1, hotkey: B, cap: { kind: 'uncapped' } },
            'GammaDepositDailySpendCapSet',
            { coldkey: A, hotkey: B, dailyspendcap: null },
        ],
        [
            { kind: 'setCap', netuid: 1, hotkey: B, cap: { kind: 'paused' } },
            'GammaDepositDailySpendCapSet',
            { coldkey: A, hotkey: B, dailyspendcap: '0' },
        ],
        [
            {
                kind: 'mint',
                netuid: 1,
                hotkey: B,
                source: 'tao',
                amount: BigInt(10),
                slippageBps: 50,
                terms: { kind: 'new', spender: C, cap: { kind: 'uncapped' } },
            },
            'GammaMinted',
            {
                coldkey: A,
                hotkey: B,
                spender: C,
                dailyspendcap: null,
                tao: '10',
                alpha: '11',
                gamma: '100000000',
            },
        ],
        [
            {
                kind: 'mint',
                netuid: 1,
                hotkey: B,
                source: 'stake',
                sourceStakeHotkey: C,
                amount: BigInt(10),
                slippageBps: 50,
                terms: { kind: 'existing', spender: C, dailySpendCap: BigInt(20) },
            },
            'GammaMinted',
            {
                coldkey: A,
                hotkey: B,
                spender: C,
                dailyspendcap: '20',
                tao: '0',
                alpha: '10',
                gamma: '100000000',
            },
        ],
        [
            { kind: 'publishService', netuid: 1, hotkey: B, url: 'https://a', spender: C },
            'ServiceSet',
            { hotkey: B, url: '0x68747470733a2f2f61', spender: C },
        ],
        [
            { kind: 'updateService', netuid: 1, hotkey: B, url: 'https://a', spender: C },
            'ServiceSet',
            { hotkey: B, url: '0x68747470733a2f2f61', spender: C },
        ],
        [{ kind: 'removeService', netuid: 1, hotkey: B }, 'ServiceRemoved', { hotkey: B }],
        [
            { kind: 'setEnabled', netuid: 1, enabled: true },
            'SubnetGammaEnabledSet',
            { enabled: 'true' },
        ],
    ] as const)('requires the exact event for %s', (intent, method, fields) => {
        const r = receipt();
        r.intent = intent as GammaIntent;
        r.minimumGammaOut = '100000000';
        const event = {
            section: method === 'SubnetGammaEnabledSet' ? 'adminUtils' : 'subtensorModule',
            method,
            fields: { netuid: '1', ...fields },
        };
        expect(evaluateGammaEvents(r, [event, success])).toBe('succeeded');
        expect(
            evaluateGammaEvents(r, [
                { ...event, fields: { ...event.fields, netuid: '2' } },
                success,
            ])
        ).toBe('unknown');
    });
    it.each(['tao', 'stake'] as const)(
        'recovers a partial %s Mint debit meeting the original minimum and retains actual amounts',
        async source => {
            const r = receipt();
            const amount = BigInt('9007199254740993');
            const base = {
                kind: 'mint' as const,
                netuid: 1,
                hotkey: B,
                amount,
                slippageBps: 50,
                terms: { kind: 'new' as const, spender: C, cap: { kind: 'uncapped' as const } },
            };
            r.intent =
                source === 'tao' ? { ...base, source } : { ...base, source, sourceStakeHotkey: C };
            r.minimumGammaOut = '100000000';
            const minted: GammaReceiptEvent = {
                section: 'subtensorModule',
                method: 'GammaMinted',
                fields: {
                    netuid: '1',
                    coldkey: A,
                    hotkey: B,
                    spender: C,
                    dailyspendcap: null,
                    tao: source === 'tao' ? '9007199254740992' : '0',
                    alpha: '9007199254740992',
                    gamma: '100000000',
                },
            };
            // Available source stake (or net TAO consumed) fell below the reviewed
            // maximum after Review, but the finalized mint still meets original min.
            await recoverGammaReceipt(
                chain(r, 102, 110, [minted, success]) as unknown as ApiPromise,
                r,
                store()
            );
            expect(r.status).toBe('succeeded');
            expect(r.events[0].fields).toEqual(minted.fields);
            expect(r.intent.amount).toBe(amount);
            const debit = source === 'tao' ? 'tao' : 'alpha';
            for (const invalid of [
                '0',
                '-1',
                '1e3',
                '18446744073709551616',
                (amount + BigInt(1)).toString(),
            ]) {
                expect(
                    evaluateGammaEvents(r, [
                        { ...minted, fields: { ...minted.fields, [debit]: invalid } },
                        success,
                    ])
                ).toBe('unknown');
            }
            expect(
                evaluateGammaEvents(r, [
                    { ...minted, fields: { ...minted.fields, gamma: '99999999' } },
                    success,
                ])
            ).toBe('unknown');
            expect(evaluateGammaEvents(r, [minted, minted, success])).toBe('unknown');
            if (source === 'stake')
                expect(
                    evaluateGammaEvents(r, [
                        { ...minted, fields: { ...minted.fields, tao: '1' } },
                        success,
                    ])
                ).toBe('unknown');
        }
    );
    it('matches a ServiceSet URL decoded from its runtime Bytes codec', () => {
        const r = receipt();
        r.intent = { kind: 'publishService', netuid: 1, hotkey: B, url: 'https://a', spender: C };
        const names = ['netuid', 'hotkey', 'url', 'spender'];
        const event = {
            section: 'subtensorModule',
            method: 'ServiceSet',
            meta: {
                fields: names.map(name => ({ name: registry.createType('Option<Text>', name) })),
            },
            data: [
                registry.createType('u16', 1),
                registry.createType('AccountId32', B),
                registry.createType('Bytes', 'https://a'),
                registry.createType('AccountId32', C),
            ],
        };
        const decoded = gammaReceiptEvents([{ event } as never]);
        expect(evaluateGammaEvents(r, [...decoded, success])).toBe('succeeded');
    });
    it('decodes actual result and large integer codecs without JSON rounding', () => {
        const event = {
            section: 'proxy',
            method: 'ProxyExecuted',
            meta: { fields: [{ name: registry.createType('Option<Text>', 'result') }] },
            data: [registry.createType('Result<Null, DispatchError>', { Ok: null })],
        };
        const result = gammaReceiptEvents([{ event } as never]);
        expect(evaluateGammaEvents(receipt(), [spent(), success, ...result])).toBe('succeeded');
    });
    it('finds a pre-send/reload receipt across its full saved range, even after HTTP 404', async () => {
        const r = receipt();
        const api = chain(r, 102);
        await recoverGammaReceipt(api as unknown as ApiPromise, r, store());
        expect(r.status).toBe('succeeded');
        expect(r.stages[0].blockNumber).toBe('102');
        expect(api.rpc.chain.getBlock).toHaveBeenCalledWith(hash(100));
    });
    it('uses saved inclusion before the HTTP hint', async () => {
        const r = receipt();
        r.stages[0].blockHash = hash(102);
        const api = chain(r, 102);
        await recoverGammaReceipt(api as unknown as ApiPromise, r, store());
        expect(r.status).toBe('succeeded');
        expect(fetchExtrinsicByHash).not.toHaveBeenCalled();
    });
    it('verifies the indexer hint against canonical exact hash instead of trusting its verdict', async () => {
        const r = receipt();
        const api = chain(r, 103);
        vi.mocked(fetchExtrinsicByHash).mockResolvedValue({
            block_number: 105,
            success: true,
        } as never);
        await recoverGammaReceipt(api as unknown as ApiPromise, r, store());
        expect(r.stages[0].blockNumber).toBe('103');
    });
    it('does not expire before upper boundary finality', async () => {
        const r = receipt();
        await recoverGammaReceipt(chain(r, undefined, 107) as unknown as ApiPromise, r, store());
        expect(r.status).toBe('pending');
    });
    it('expires only after a complete successful saved-range scan', async () => {
        const r = receipt();
        const api = chain(r);
        await recoverGammaReceipt(api as unknown as ApiPromise, r, store());
        expect(r.status).toBe('expired');
        expect(api.rpc.chain.getBlock).toHaveBeenCalledTimes(9);
    });
    it('RPC gaps remain unknown and a later recovery can succeed', async () => {
        const r = receipt();
        const api = chain(r, 106);
        api.rpc.chain.getBlock.mockRejectedValueOnce(new Error('offline'));
        await recoverGammaReceipt(api as unknown as ApiPromise, r, store());
        expect(r.status).toBe('unknown');
        await recoverGammaReceipt(api as unknown as ApiPromise, r, store());
        expect(r.status).toBe('succeeded');
    });
    it('rejects other networks without probing or resubmitting', async () => {
        const r = receipt();
        const api = chain(r);
        api.genesisHash.toHex = () => hash(999);
        await expect(recoverGammaReceipt(api as unknown as ApiPromise, r, store())).rejects.toThrow(
            'another network'
        );
        expect(api.rpc.chain.getBlock).not.toHaveBeenCalled();
    });
});
