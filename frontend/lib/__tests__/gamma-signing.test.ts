// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Metadata, TypeRegistry } from '@polkadot/types';
import { decorateExtrinsics } from '@polkadot/types/metadata';
import substrateMetadata from '@polkadot/types-support/metadata/v14/substrate-hex';
import { QueryClient } from '@tanstack/react-query';
import {
    GammaFeeReviewRequired,
    estimateGammaFees,
    submitGammaReview,
} from '../gamma-transactions';
import { prepareGammaReview, type GammaReview } from '../gamma-preflight';
import { createGammaFormKey } from '../gamma-operations';
vi.mock('../gamma-preflight', async importOriginal => ({
    ...(await importOriginal<typeof import('../gamma-preflight')>()),
    prepareGammaReview: vi.fn(),
}));
import { encodeAddress } from '@polkadot/util-crypto';
import {
    signAndSendTransaction,
    executeProxyAnnounced,
    type SubtensorTxLifecycle,
    type SubtensorSignedStage,
} from '../subtensor-utils';
import { getSigner } from '../wallet-utils';
import { submitViaRelay } from '../relay-client';
import { queryClient } from '../query-client';
import type { ApiPromise } from '@polkadot/api';
vi.mock('../wallet-utils', () => ({ getSigner: vi.fn() }));
vi.mock('../mev-shield', () => ({
    getMevShieldPayload: () => new Uint8Array([1]),
    getMevShieldCipherText: vi.fn(async () => ({
        ciphertext: new Uint8Array([2]),
        encryptionBlock: 100,
    })),
}));
vi.mock('../relay-client', () => ({
    relayConfigQuery: { queryKey: ['relay'], queryFn: async () => ({}) },
    requireRelayPayment: (v: unknown) => v,
    submitViaRelay: vi.fn(async () => ({ success: true, submissionId: 'relay' })),
}));
vi.mock('../query-client', () => ({ queryClient: { fetchQuery: vi.fn() } }));
const registry = new TypeRegistry();
const A = encodeAddress(new Uint8Array(32).fill(1));
const B = encodeAddress(new Uint8Array(32).fill(2));
const H = `0x${'12'.repeat(32)}`;
const integer = (v: string | number | bigint) => registry.createType('u32', v);
function fixture(proxy = false, route: 'plain' | 'mev' | 'relay' = 'plain') {
    const order: string[] = [];
    const signer = {
        signPayload: vi.fn(async () => ({ id: 9, signature: `0x${'11'.repeat(64)}` })),
        update: vi.fn(),
    };
    vi.mocked(getSigner).mockResolvedValue(signer as never);
    const stages: SubtensorSignedStage[] = [];
    const lifecycle: SubtensorTxLifecycle = {
        beforeSign: vi.fn(async stage => {
            order.push(`before:${stage}`);
        }),
        beforeBroadcast: vi.fn(async stage => {
            order.push(`save:${stage.stage}`);
            stages.push(stage);
        }),
        onInclusion: vi.fn(async stage => {
            order.push(`included:${stage}`);
        }),
        onFinalized: vi.fn(async stage => {
            order.push(`verified:${stage}`);
        }),
        waitForInnerFinalized: vi.fn(async () => {
            order.push('innerVerified');
            return H;
        }),
    };
    const made: any[] = [];
    let alter = (tx: any) => {
        void tx;
    };
    function make(name: string): any {
        const method = {
            toHex: () => `0x${Buffer.from(name).toString('hex')}`,
            hash: { toHex: () => H },
        };
        const tx = {
            method,
            toHex: () => '0x1234',
            toU8a: () => new Uint8Array([0x12, 0x34]),
            encodedLength: 2,
            hash: { toHex: () => H },
            isSigned: false,
            paymentInfo: vi.fn(async () => ({ partialFee: integer(10) })),
            era: registry.createType('ExtrinsicEra', { current: 100, period: 8 }),
            nonce: integer(0),
            tip: integer(0),
            signer: registry.createType('AccountId32', A),
            signAsync: vi.fn(async (_address: string, options: any) => {
                order.push(`sign:${name}`);
                tx.era = registry.createType('ExtrinsicEra', { current: 100, period: options.era });
                tx.nonce = integer(options.nonce);
                const payload = {
                    method: method.toHex(),
                    nonce: tx.nonce.toHex(),
                    era: tx.era.toHex(),
                    tip: '0x00',
                };
                await options.signer.signPayload(payload);
                tx.isSigned = true;
                alter(tx);
                return tx;
            }),
            send: vi.fn(async (callback: (v: unknown) => void) => {
                order.push(`send:${name}`);
                callback({ status: { isInBlock: true, asInBlock: { toHex: () => H } } });
                return vi.fn();
            }),
            signAndSend: vi.fn(
                async (_address: string, _options: unknown, callback: (v: unknown) => void) => {
                    callback({
                        status: { isInBlock: true, asInBlock: { toString: () => H } },
                        events: [],
                        txHash: { toString: () => H },
                    });
                    return vi.fn();
                }
            ),
        };
        made.push(tx);
        return tx;
    }
    const txApi = Object.assign(
        vi.fn(() => made[0]),
        {
            proxy: {
                proxy: vi.fn(() => make('proxy')),
                announce: vi.fn(() => make('announce')),
                proxyAnnounced: vi.fn(() => make('execute')),
            },
            utility: { batchAll: vi.fn(() => make('batch')) },
            balances: { transferKeepAlive: vi.fn(() => make('payment')) },
            mevShield: { submitEncrypted: vi.fn(() => make('outer')) },
        }
    );
    const api = {
        isConnected: true,
        call: {
            transactionPaymentApi: {
                queryInfo: vi.fn(async (_bytes: Uint8Array, _length: number) => ({
                    partialFee: integer(10),
                })),
            },
        },
        tx: txApi,
        setSigner: vi.fn(),
        createType: registry.createType.bind(registry),
        rpc: {
            chain: {
                getFinalizedHead: vi.fn(async () => H),
                getHeader: vi.fn(async () => ({ number: integer(100), hash: { toHex: () => H } })),
                getBlockHash: vi.fn(async () => ({ toHex: () => H })),
                subscribeFinalizedHeads: vi.fn(async (fn: (h: unknown) => void) => {
                    fn({ number: integer(100) });
                    return vi.fn();
                }),
            },
            system: { accountNextIndex: vi.fn(async () => integer(7)) },
        },
    };
    const options = {
        account: {
            address: proxy ? B : A,
            signer: { address: A, meta: { source: 'test' } },
            ...(proxy ? { proxy: { forceProxyType: 'Any', delay: 0 } } : {}),
        },
        lifecycle,
        mevShield: route !== 'plain',
        useRelay: route === 'relay',
        reviewedRelayPayment: { dest: B, amount: BigInt(19) },
        onStatusChange: vi.fn(),
    };
    const tx = make('business');
    return {
        api,
        tx,
        options,
        stages,
        signer,
        lifecycle,
        order,
        made,
        setAlter: (fn: typeof alter) => {
            alter = fn;
        },
        run: () =>
            signAndSendTransaction(
                api as unknown as ApiPromise,
                tx as never,
                options.account,
                options
            ),
    };
}
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(queryClient.fetchQuery).mockResolvedValue({ dest: B, amount: '19' } as never);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});
describe('optional durable Subtensor transaction lifecycle', () => {
    it('re-reviews a larger real SCALE Raw envelope and requires newly confirmed exact funding', async () => {
        const f = fixture();
        const codec = new TypeRegistry();
        const metadata = new Metadata(codec, substrateMetadata);
        codec.setMetadata(metadata);
        const call = decorateExtrinsics(codec, metadata.asLatest, metadata.version).system.remark(
            '0x1234'
        );
        const payload = {
            method: call.toHex(),
            era: f.tx.era.toHex(),
            nonce: 7,
            tip: 0,
            specVersion: 490,
            transactionVersion: 1,
            genesisHash: H,
            blockHash: H,
        };
        function envelope(raw: boolean, values = payload) {
            const tx = codec.createType('Extrinsic', { method: call }, { version: 4 });
            tx.addSignature(
                (raw ? { Raw: `0x${'01'.repeat(32)}${'00'.repeat(74)}` } : { Id: A }) as never,
                `0x01${'11'.repeat(64)}`,
                values
            );
            return tx;
        }
        const ordinary = envelope(false);
        let returned = envelope(true);
        expect(returned.toU8a().length - ordinary.toU8a().length).toBe(76);
        const estimate = BigInt(ordinary.toU8a().length) / BigInt(2);
        const actual = BigInt(returned.toU8a().length) / BigInt(2);
        Object.assign(f.tx.method, {
            toHex: () => call.toHex(),
            hash: call.hash,
            callIndex: call.callIndex,
        });
        f.tx.paymentInfo.mockResolvedValue({ partialFee: integer(estimate) });
        const send = vi.fn(async (callback: (value: unknown) => void) => {
            callback({ status: { isInBlock: true, asInBlock: { toHex: () => H } } });
            return vi.fn();
        });
        f.signer.signPayload.mockImplementation(async (...args: unknown[]) => {
            returned = envelope(true, args[0] as typeof payload);
            return {
                id: 9,
                signature: `0x${'11'.repeat(64)}`,
                signedTransaction: returned.toHex(),
            };
        });
        f.api.tx.mockImplementation((...args: unknown[]) =>
            typeof args[0] === 'string' ? Object.assign(returned, { send }) : f.tx
        );
        f.api.call.transactionPaymentApi.queryInfo.mockImplementation(async (bytes, length) => {
            expect(bytes).toBeInstanceOf(Uint8Array);
            expect(length).toBe(bytes.length);
            expect(bytes).toEqual(returned.toU8a());
            return { partialFee: integer(BigInt(length) / BigInt(2)) };
        });
        const version = { specVersion: integer(490), transactionVersion: integer(1) };
        const events = [
            { section: 'system', method: 'ExtrinsicSuccess', fields: {} },
            {
                section: 'subtensorModule',
                method: 'GammaDepositClosed',
                fields: { netuid: '1', hotkey: B, coldkey: A },
            },
        ].map(event => ({
            phase: { isApplyExtrinsic: true, asApplyExtrinsic: integer(0) },
            event: {
                ...event,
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
        Object.assign(f.api, {
            genesisHash: { toHex: () => H },
            runtimeVersion: version,
            at: async () => ({ query: { system: { events: async () => events } } }),
        });
        Object.assign(f.api.rpc, { state: { getRuntimeVersion: async () => version } });
        Object.assign(f.api.rpc.chain, {
            getBlock: async () => ({ block: { extrinsics: [returned] } }),
        });
        const execution = {
            genesisHash: H,
            effectiveAccount: A,
            signer: A,
            proxy: null,
            route: 'plain' as const,
        };
        const intent = { kind: 'close' as const, netuid: 1, hotkey: B };
        const review = {
            execution,
            intent,
            call: intent,
            tx: f.tx,
            formKey: createGammaFormKey(execution, intent),
            runtime: { specVersion: 490, transactionVersion: 1 },
            snapshot: { genesisHash: H, blockHash: H, blockNumber: BigInt(100) },
            details: {
                kind: 'deposit',
                deposit: {
                    coldkey: A,
                    spender: A,
                    daily_spend_cap: null,
                    netuid: 1,
                    hotkey: B,
                    balance: '0',
                    spendable: '0',
                },
            },
            taoAvailableByPayer: new Map([[A, actual]]),
        } as GammaReview;
        vi.mocked(prepareGammaReview).mockResolvedValue(review);
        const data = new Map<string, string>();
        const options = {
            account: f.options.account,
            storage: {
                getItem: (key: string) => data.get(key) ?? null,
                setItem: (key: string, value: string) => {
                    data.set(key, value);
                },
            },
            reviewedFees: await estimateGammaFees(f.api as never, review),
        };
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        expect(options.reviewedFees[0].amountRao).toBe(estimate);
        let update: GammaFeeReviewRequired | undefined;
        try {
            await submitGammaReview(f.api as never, client, review, options);
        } catch (error) {
            expect(error).toMatchObject({ name: 'GammaFeeReviewRequired' });
            if (!(error instanceof GammaFeeReviewRequired)) throw error;
            update = error;
        }
        expect(update).toBeInstanceOf(GammaFeeReviewRequired);
        expect(update!.fees[0].amountRao).toBe(actual);
        expect(f.signer.signPayload).toHaveBeenCalledTimes(1);
        expect(send).not.toHaveBeenCalled();
        expect([...data.values()].every(value => JSON.parse(value).stages.length === 0)).toBe(true);
        expect([...data.values()].join('')).not.toContain(returned.toHex());
        review.taoAvailableByPayer = new Map([[A, actual - BigInt(1)]]);
        await expect(
            submitGammaReview(f.api as never, client, review, {
                ...options,
                reviewedFees: update!.fees,
            })
        ).rejects.toThrow('enough available TAO');
        expect(f.signer.signPayload).toHaveBeenCalledTimes(1);
        review.taoAvailableByPayer = new Map([[A, actual]]);
        const result = await submitGammaReview(f.api as never, client, review, {
            ...options,
            reviewedFees: update!.fees,
        });
        expect(f.signer.signPayload).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenCalledTimes(1);
        expect(result.status).toBe('succeeded');
        expect(result.fees[0].amountRao).toBe(actual.toString());
        expect(result.stages[0].feeRao).toBe(actual.toString());
        expect([...data.values()].join('')).not.toContain(returned.toHex());
        client.clear();
    });
    it.each([
        [false, 'plain'],
        [true, 'plain'],
        [false, 'mev'],
        [true, 'mev'],
        [false, 'relay'],
        [true, 'relay'],
    ] as const)('supports proxy=%s route=%s with barriers before sends', async (proxy, route) => {
        const f = fixture(proxy, route);
        await expect(f.run()).resolves.toBe(H);
        for (const stage of f.stages) {
            expect(stage.nonce).not.toBe('-1');
            expect(stage.recoveryFrom).toBe('100');
            expect(stage.recoveryThrough).toBe(stage.stage === 'mevInner' ? '116' : '108');
        }
        if (route === 'plain')
            expect(f.order.indexOf('save:transaction')).toBeLessThan(
                f.order.findIndex(s => s.startsWith('send:'))
            );
        if (route === 'mev') {
            expect(f.order.indexOf('save:mevInner')).toBeLessThan(f.order.indexOf('sign:outer'));
            expect(f.order.indexOf('save:mevOuter')).toBeLessThan(f.order.indexOf('send:outer'));
            expect(f.stages.map(s => s.nonce)).toEqual(['8', '7']);
        }
        if (route === 'relay') {
            expect(f.stages[0].nonce).toBe('7');
            expect(submitViaRelay).toHaveBeenCalledTimes(1);
        }
        expect(f.signer.update).toHaveBeenCalled();
        expect(f.options.onStatusChange).toHaveBeenLastCalledWith(
            'finalized',
            'Gamma result verified on the finalized chain.'
        );
    });
    it.each(['method', 'nonce', 'era', 'tip', 'signer', 'immortal'] as const)(
        'rejects wallet alteration of %s before durable persistence/send',
        async field => {
            const f = fixture();
            f.setAlter(tx => {
                if (field === 'method') tx.method = { ...tx.method, toHex: () => '0xff' };
                if (field === 'nonce') tx.nonce = integer(99);
                if (field === 'era')
                    tx.era = registry.createType('ExtrinsicEra', { current: 100, period: 32 });
                if (field === 'tip') tx.tip = integer(9);
                if (field === 'signer') tx.signer = registry.createType('AccountId32', B);
                if (field === 'immortal') tx.era = registry.createType('ExtrinsicEra', 0);
            });
            await expect(f.run()).rejects.toThrow('wallet changed');
            expect(f.tx.send).not.toHaveBeenCalled();
            expect(f.stages).toHaveLength(0);
        }
    );
    it('wallet rejection sends nothing and preserves the cancellation message', async () => {
        const f = fixture();
        f.signer.signPayload.mockRejectedValue(new Error('User rejected'));
        await expect(f.run()).rejects.toThrow('cancelled');
        expect(f.tx.send).not.toHaveBeenCalled();
    });
    it.each(['plain', 'mev', 'relay'] as const)(
        'storage failure blocks %s broadcast, outer signing and relay POST',
        async route => {
            const f = fixture(false, route);
            vi.mocked(f.lifecycle.beforeBroadcast).mockRejectedValue(
                new Error('storage unavailable')
            );
            await expect(f.run()).rejects.toThrow('storage');
            expect(f.order.some(s => s.startsWith('send:'))).toBe(false);
            expect(f.order).not.toContain('sign:outer');
            expect(submitViaRelay).not.toHaveBeenCalled();
        }
    );
    it('aborts a pending confirmation when the send deadline elapses', async () => {
        vi.useFakeTimers();
        const f = fixture();
        let signal: AbortSignal | undefined;
        vi.mocked(f.lifecycle.onFinalized).mockImplementation(
            async (_stage, _hash, _blockHash, abort) => {
                signal = abort;
                await new Promise<void>(resolve =>
                    abort.addEventListener('abort', () => resolve(), { once: true })
                );
            }
        );
        const rejected = expect(f.run()).rejects.toThrow('Confirmation is unknown');
        await vi.advanceTimersByTimeAsync(1);
        expect(signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(180_000);
        await rejected;
        expect(signal?.aborted).toBe(true);
        expect(f.tx.send).toHaveBeenCalledOnce();
        expect(f.options.onStatusChange.mock.calls.some(call => call[0] === 'finalized')).toBe(
            false
        );
    });

    it('does not emit financial success when domain verification rejects', async () => {
        const f = fixture();
        vi.mocked(f.lifecycle.onFinalized).mockRejectedValue(new Error('nested failure'));
        await expect(f.run()).rejects.toThrow('nested');
        expect(f.options.onStatusChange.mock.calls.some(c => c[0] === 'finalized')).toBe(false);
    });
    it('fails before signing when the reviewed relay payment changes', async () => {
        const f = fixture(false, 'relay');
        vi.mocked(queryClient.fetchQuery).mockResolvedValue({ dest: B, amount: '20' } as never);
        await expect(f.run()).rejects.toThrow('payment changed');
        expect(f.signer.signPayload).not.toHaveBeenCalled();
    });
    it('rechecks relay payment after wallet approval, before POST', async () => {
        const f = fixture(false, 'relay');
        vi.mocked(queryClient.fetchQuery)
            .mockResolvedValueOnce({ dest: B, amount: '19' } as never)
            .mockResolvedValueOnce({ dest: B, amount: '20' } as never);
        await expect(f.run()).rejects.toThrow('payment changed');
        expect(submitViaRelay).not.toHaveBeenCalled();
        expect(f.stages).toHaveLength(1);
    });
    it('rejects relay-only and delayed encrypted routes visibly', async () => {
        const f = fixture();
        f.options.useRelay = true;
        await expect(f.run()).rejects.toThrow('requires MEV');
        const delayed = fixture(true, 'mev');
        delayed.options.account.proxy!.delay = 3;
        await expect(delayed.run()).rejects.toThrow('plain announcement');
    });
    it('resumed announcement executes the provided real and uses the same barrier and era', async () => {
        const f = fixture(true);
        f.api.createType = vi.fn(() => ({})) as never;
        await executeProxyAnnounced(f.api as unknown as ApiPromise, B, '0x00', 'Any', f.options);
        expect(f.api.tx.proxy.proxyAnnounced).toHaveBeenCalledWith(A, B, 'Any', {});
        expect(f.stages[0].stage).toBe('execution');
        expect(f.stages[0].recoveryThrough).toBe('108');
        expect(f.order.indexOf('save:execution')).toBeLessThan(f.order.indexOf('send:execute'));
    });
    it('accepts the same AccountId in a protected-account Raw signer envelope', async () => {
        const f = fixture();
        f.setAlter(tx => {
            tx.signer = registry.createType('Address', {
                Raw: `0x${'01'.repeat(32)}090807`,
            });
        });
        await expect(f.run()).resolves.toBe(H);
    });
    it('rejects a protected-account Raw envelope for another signer', async () => {
        const f = fixture();
        f.setAlter(tx => {
            tx.signer = registry.createType('Address', {
                Raw: `0x${'02'.repeat(32)}090807`,
            });
        });
        await expect(f.run()).rejects.toThrow('wallet changed');
    });
    it('checks actual wallet-returned signedTransaction rather than the reconstructed object', async () => {
        const f = fixture();
        f.signer.signPayload.mockResolvedValue({
            id: 9,
            signature: '0x11',
            signedTransaction: '0x1234',
        } as never);
        f.api.tx.mockReturnValue({ ...f.tx, isSigned: true, nonce: integer(99) });
        await expect(f.run()).rejects.toThrow('wallet changed');
        expect(f.tx.send).not.toHaveBeenCalled();
    });
    it.each([false, true])(
        'prices the exact signed SCALE bytes (wallet envelope: %s)',
        async walletEnvelope => {
            const f = fixture();
            // SCALE length-prefix + payload, matching the runtime API argument shape.
            const actualBytes = registry.createType('Bytes', '0x84010c0203').toU8a();
            const rebuiltBytes = registry.createType('Bytes', '0x8404').toU8a();
            f.tx.toU8a = () => (walletEnvelope ? rebuiltBytes : actualBytes);
            const returned = {
                ...f.tx,
                send: vi.fn(f.tx.send),
                toU8a: () => actualBytes,
                toHex: () => '0x1484010c0203',
                encodedLength: rebuiltBytes.length,
                isSigned: true,
                nonce: integer(7),
            };
            if (walletEnvelope) {
                f.signer.signPayload.mockResolvedValue({
                    id: 9,
                    signature: '0x11',
                    signedTransaction: returned.toHex(),
                } as never);
                f.api.tx.mockImplementation(() => returned);
            }
            const queryInfo = f.api.call.transactionPaymentApi.queryInfo;
            queryInfo.mockImplementation(async (...args) => {
                expect(args).toEqual([actualBytes, actualBytes.length]);
                return { partialFee: integer(10) };
            });
            await expect(f.run()).resolves.toBe(H);
            expect(queryInfo).toHaveBeenCalledOnce();
            expect(f.stages[0].feeRao).toBe('10');
            if (walletEnvelope) {
                expect(returned.send).toHaveBeenCalledOnce();
            }
        }
    );
    it('inline delayed flow persists both stages and never emits success for the announcement', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
        const f = fixture(true);
        f.options.account.proxy!.delay = 3;
        Object.assign(f.api.rpc.chain, {
            subscribeNewHeads: vi.fn(async callback => {
                callback({ number: integer(200) });
                return vi.fn();
            }),
        });
        f.api.createType = vi.fn(() => ({})) as never;
        await f.run();
        expect(f.stages.map(row => row.stage)).toEqual(['announcement', 'execution']);
        expect(
            f.options.onStatusChange.mock.calls.filter(call => call[0] === 'finalized')
        ).toHaveLength(1);
        expect(f.order.indexOf('verified:announcement')).toBeLessThan(
            f.order.indexOf('before:execution')
        );
        vi.clearAllTimers();
    });
    it('rejects a localnet era override that violates the shield outer cap before signing', async () => {
        vi.stubEnv('NEXT_PUBLIC_TX_ERA_BLOCKS', '16');
        vi.resetModules();
        const helper = await import('../subtensor-utils');
        const f = fixture(false, 'mev');
        await expect(
            helper.signAndSendTransaction(
                f.api as unknown as ApiPromise,
                f.tx,
                f.options.account,
                f.options
            )
        ).rejects.toThrow('at most 8 blocks');
        expect(f.signer.signPayload).not.toHaveBeenCalled();
        vi.resetModules();
    });
    it('legacy callers still use signAndSend and retain Promise<string>', async () => {
        const f = fixture();
        const { lifecycle: _lifecycle, ...options } = f.options;
        await expect(
            signAndSendTransaction(
                f.api as unknown as ApiPromise,
                f.tx as never,
                options.account,
                options
            )
        ).resolves.toBe(H);
        expect(f.tx.signAndSend).toHaveBeenCalledTimes(1);
        expect(f.tx.signAsync).not.toHaveBeenCalled();
    });
});
