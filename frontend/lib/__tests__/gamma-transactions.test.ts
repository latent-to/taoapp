// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiPromise } from '@polkadot/api';
import { encodeAddress } from '@polkadot/util-crypto';
import { Metadata, TypeRegistry } from '@polkadot/types';
import { decorateExtrinsics } from '@polkadot/types/metadata';
import substrateMetadata from '@polkadot/types-support/metadata/v14/substrate-hex';
import { focusManager, QueryClient } from '@tanstack/react-query';
import {
    GammaFeeReviewRequired,
    checkGammaFeeReview,
    estimateGammaFees,
    resumeGammaAnnouncement,
    submitGammaReview,
} from '../gamma-transactions';
import {
    prepareGammaReview,
    checkGammaReviewStillValid,
    type GammaReview,
} from '../gamma-preflight';
import {
    createGammaReceipt,
    loadGammaReceipt,
    saveGammaReceipt,
    type GammaReceipt,
} from '../gamma-receipts';
import { executeProxyAnnounced, signAndSendTransaction } from '../subtensor-utils';
vi.mock('../gamma-preflight', () => ({
    prepareGammaReview: vi.fn(),
    checkGammaReviewStillValid: vi.fn(),
}));
vi.mock('../subtensor-utils', () => ({
    signAndSendTransaction: vi.fn(async () => '0x1'),
    executeProxyAnnounced: vi.fn(async () => '0x1'),
}));
vi.mock('../tao-api-service', () => ({ fetchExtrinsicByHash: vi.fn() }));
const registry = new TypeRegistry();
const A = encodeAddress(new Uint8Array(32).fill(1));
const B = encodeAddress(new Uint8Array(32).fill(2));
const H = `0x${'12'.repeat(32)}`;
const uint = (n: number) => registry.createType('u64', n);
function fixture(
    route: 'plain' | 'mev' | 'relay' = 'plain',
    delay: number | null = null,
    realPaysFeeConsent = false
) {
    const tx = {
        method: { toHex: () => '0x0102', hash: { toHex: () => H }, callIndex: [1, 2] },
        toU8a: () => new Uint8Array([1, 2]),
        paymentInfo: vi.fn(async () => ({ partialFee: uint(10) })),
    };
    const proxy = delay === null ? null : { proxyType: 'Any', delay };
    const review = {
        execution: {
            genesisHash: H,
            effectiveAccount: proxy ? B : A,
            signer: A,
            proxy,
            route,
            ...(route === 'relay' ? { relay: { recipient: B, amountRao: BigInt(30) } } : {}),
        },
        intent: { kind: 'close', netuid: 1, hotkey: B },
        call: { kind: 'close', netuid: 1, hotkey: B },
        tx,
        runtime: { specVersion: 490, transactionVersion: 1 },
        snapshot: { genesisHash: H, blockHash: H, blockNumber: BigInt(200) },
        details: {
            kind: 'deposit',
            deposit: { coldkey: proxy ? B : A, spender: A, daily_spend_cap: null },
        },
    } as unknown as GammaReview;
    const announcements = Object.assign([[], uint(0)], {
        toJSON: () => [[{ real: B, callHash: H, height: 100 }], 0],
    });
    // Polkadot.js serializes both Some(()) and None as JSON null for this storage type.
    const consent = registry.createType('Option<Null>', Uint8Array.of(realPaysFeeConsent ? 1 : 0));
    const feeConsentQuery = vi.fn(async () => consent);
    const feeConsentStorage = {
        fallback: registry.createType('Bytes', '0x00'),
        modifier: { isOptional: true },
        type: {
            isMap: true,
            asMap: {
                key: uint(197),
                hashers: [{ isTwox64Concat: true }, { isTwox64Concat: true }],
            },
        },
    };
    const lookupFeeConsentKey = vi.fn(() => ({ type: '(AccountId32,AccountId32)' }));
    const proxyQueries = {
        realPaysFee: vi.fn(async () => registry.createType('Option<Null>', Uint8Array.of(1))),
        realPaysFeeConsentV1: Object.assign(feeConsentQuery, {
            creator: { meta: feeConsentStorage },
        }),
        announcements: vi.fn(async () => announcements),
    };
    const api = {
        genesisHash: { toHex: () => H },
        runtimeVersion: {
            specVersion: { toNumber: (): number => 490 },
            transactionVersion: { toNumber: () => 1 },
        },
        tx: Object.assign(
            vi.fn(() => tx),
            {
                proxy: {
                    proxy: vi.fn(() => tx),
                    announce: vi.fn(() => tx),
                    proxyAnnounced: vi.fn(() => tx),
                },
                utility: { batchAll: vi.fn(() => tx) },
                balances: { transferKeepAlive: vi.fn(() => tx) },
                mevShield: { submitEncrypted: vi.fn(() => tx) },
                subtensorModule: { closeGammaDeposit: vi.fn(() => tx) },
            }
        ),
        at: vi.fn(async () => ({
            query: { proxy: proxyQueries },
            registry: { lookup: { getTypeDef: lookupFeeConsentKey } },
            consts: {
                proxy: { announcementDepositBase: uint(20), announcementDepositFactor: uint(3) },
            },
        })),
        createType: vi.fn(() => ({ hash: { toHex: () => H } })),
        rpc: {
            chain: {
                getFinalizedHead: vi.fn(async () => H),
                getHeader: vi.fn(async () => ({ number: uint(200) })),
            },
            state: {
                getRuntimeVersion: vi.fn(async () => ({
                    specVersion: { toNumber: (): number => 490 },
                    transactionVersion: { toNumber: () => 1 },
                })),
            },
        },
    };
    vi.mocked(prepareGammaReview).mockResolvedValue(review);
    const data = new Map<string, string>();
    const options = {
        account: {
            address: proxy ? B : A,
            signer: { address: A, meta: { source: 'test' } },
            ...(proxy ? { proxy: { delay: proxy.delay, forceProxyType: proxy.proxyType } } : {}),
        },
        storage: {
            getItem: (key: string) => data.get(key) ?? null,
            setItem: (key: string, value: string) => {
                data.set(key, value);
            },
        },
    };
    return {
        api: api as unknown as ApiPromise,
        rawApi: api,
        review,
        tx,
        feeConsentQuery,
        feeConsentStorage,
        lookupFeeConsentKey,
        options,
        data,
        client: new QueryClient(),
    };
}
function announcedReceipt(review: GammaReview) {
    const receipt = createGammaReceipt(review);
    receipt.status = 'announced';
    receipt.stages = [
        {
            stage: 'announcement',
            hash: H,
            nonce: '1',
            era: '0x1500',
            tip: '0',
            feeRao: '10',
            recoveryFrom: '100',
            recoveryThrough: '108',
            blockNumber: '100',
            blockHash: H,
            events: [
                {
                    section: 'proxy',
                    method: 'Announced',
                    fields: {
                        real: review.execution.effectiveAccount,
                        proxy: A,
                        callhash: H,
                    },
                },
            ],
        },
    ];
    return receipt;
}
beforeEach(() => vi.clearAllMocks());
describe('Gamma fees, immutable review and resume', () => {
    it('prices a full 32 KiB MEV carrier through the real SCALE Bytes call encoder', async () => {
        const f = fixture('mev');
        const callRegistry = new TypeRegistry();
        const metadata = new Metadata(callRegistry, substrateMetadata);
        callRegistry.setMetadata(metadata);
        // System.remark has the same single Vec<u8> argument as submitEncrypted.
        const remark = decorateExtrinsics(callRegistry, metadata.asLatest, metadata.version).system
            .remark;
        f.rawApi.tx.mevShield.submitEncrypted.mockImplementation((...args: unknown[]) => {
            const method = remark(...args);
            return {
                ...f.tx,
                paymentInfo: vi.fn(async () => ({ partialFee: uint(method.toU8a().length) })),
            };
        });
        const rows = await estimateGammaFees(f.api, f.review);
        expect(rows.find(row => row.stage === 'mevOuter')).toMatchObject({
            estimate: 'upperBound',
            // 2-byte call index + 4-byte compact length + 32768-byte payload.
            amountRao: BigInt(32774),
        });
    });
    it.each([
        ['plain', null, false, A],
        ['plain', 0, false, A],
        ['plain', 0, true, B],
        ['mev', 0, true, B],
        ['relay', 0, true, A],
    ] as const)(
        'resolves %s delay %s consent %s actual fee payer',
        async (route, delay, consent, payer) => {
            const f = fixture(route, delay, consent);
            const rows = await estimateGammaFees(f.api, f.review);
            expect(rows[0].payer).toBe(payer);
            if (delay === 0 && route !== 'relay') {
                expect(f.rawApi.at).toHaveBeenCalledWith(f.review.snapshot.blockHash);
                expect(f.feeConsentQuery).toHaveBeenCalledExactlyOnceWith(B, A);
            } else {
                expect(f.feeConsentQuery).not.toHaveBeenCalled();
            }
            if (route === 'mev') {
                expect(rows[1].payer).toBe(A);
                expect(rows[1].estimate).toBe('upperBound');
            }
            if (route === 'relay') {
                expect(rows[1].userFunded).toBe(false);
                expect(rows[2].amountRao).toBe(BigInt(30));
            }
        }
    );
    it('rejects a runtime exposing only legacy fee storage', async () => {
        const f = fixture('plain', 0);
        const at = await f.rawApi.at();
        Reflect.deleteProperty(at.query.proxy, 'realPaysFeeConsentV1');

        await expect(estimateGammaFees(f.api, f.review)).rejects.toMatchObject({
            source: 'Gamma fees',
        });
        expect(at.query.proxy.realPaysFee).not.toHaveBeenCalled();
        expect(f.tx.paymentInfo).not.toHaveBeenCalled();
    });
    it('rejects fee-consent storage without the optional modifier', async () => {
        const f = fixture('plain', 0);
        f.feeConsentStorage.modifier.isOptional = false;

        await expect(estimateGammaFees(f.api, f.review)).rejects.toMatchObject({
            source: 'Gamma fees',
        });
        expect(f.feeConsentQuery).not.toHaveBeenCalled();
        expect(f.tx.paymentInfo).not.toHaveBeenCalled();
    });
    it('rejects a fallback that would decode a missing key as consent', async () => {
        const f = fixture('plain', 0);
        const fallback = registry.createType('Bytes', '0x01');
        f.feeConsentStorage.fallback = fallback;
        f.feeConsentQuery.mockResolvedValueOnce(
            registry.createType('Option<Null>', fallback.toU8a(true))
        );

        await expect(estimateGammaFees(f.api, f.review)).rejects.toMatchObject({
            source: 'Gamma fees',
        });
        expect(f.feeConsentQuery).not.toHaveBeenCalled();
        expect(f.tx.paymentInfo).not.toHaveBeenCalled();
    });
    it('rejects a fee-consent map with unexpected key types', async () => {
        const f = fixture('plain', 0);
        f.lookupFeeConsentKey.mockReturnValueOnce({ type: '(AccountId32,Text)' });

        await expect(estimateGammaFees(f.api, f.review)).rejects.toMatchObject({
            source: 'Gamma fees',
        });
        expect(f.feeConsentQuery).not.toHaveBeenCalled();
        expect(f.tx.paymentInfo).not.toHaveBeenCalled();
    });
    it('rejects a non-unit option before estimating fees', async () => {
        const f = fixture('plain', 0);
        f.feeConsentQuery.mockResolvedValueOnce(registry.createType('Option<bool>', null));

        await expect(estimateGammaFees(f.api, f.review)).rejects.toMatchObject({
            source: 'Gamma fees',
        });
        expect(f.tx.paymentInfo).not.toHaveBeenCalled();
    });
    it('delayed announcement reserve and execution charge delegate even with fee consent', async () => {
        const f = fixture('plain', 3, true);
        const rows = await estimateGammaFees(f.api, f.review);
        expect(rows.map(r => [r.stage, r.payer, r.amountRao])).toEqual([
            ['announcement', A, BigInt(10)],
            ['announcementReserve', A, BigInt(26)],
            ['execution', A, BigInt(10)],
        ]);
        expect((await estimateGammaFees(f.api, f.review, true)).map(r => r.stage)).toEqual([
            'execution',
        ]);
        expect(f.feeConsentQuery).not.toHaveBeenCalled();
    });
    it('rejects changed payer and a fee above the reviewed amount', async () => {
        const f = fixture();
        const rows = await estimateGammaFees(f.api, f.review);
        expect(() => checkGammaFeeReview(rows, [{ ...rows[0], payer: B }])).toThrow(
            'payer changed'
        );
        expect(() => checkGammaFeeReview(rows, [{ ...rows[0], amountRao: BigInt(11) }])).toThrow(
            'changed'
        );
        expect(() =>
            checkGammaFeeReview(rows, [{ ...rows[0], amountRao: BigInt(9) }])
        ).not.toThrow();
    });
    it('fresh preflight precedes submission, binds wallet and preserves reviewed call', async () => {
        const f = fixture();
        const fees = await estimateGammaFees(f.api, f.review);
        await submitGammaReview(f.api, f.client, f.review, { ...f.options, reviewedFees: fees });
        expect(checkGammaReviewStillValid).toHaveBeenCalledWith(f.review, f.review, [
            { payer: A, amountRao: BigInt(10) },
        ]);
        expect(signAndSendTransaction).toHaveBeenCalledWith(
            f.api,
            f.tx,
            f.options.account,
            expect.objectContaining({ lifecycle: expect.any(Object) })
        );
        expect(f.data.size).toBe(1);
    });
    it.each([false, true])(
        'keeps one submission when finalized-head reads lag (persistently: %s)',
        async persistent => {
            const f = fixture();
            const fees = await estimateGammaFees(f.api, f.review);
            f.client.setDefaultOptions({ queries: { retryDelay: 0 } });
            const oldHead = `0x${'13'.repeat(32)}`;
            const getFinalizedHead = f.rawApi.rpc.chain.getFinalizedHead
                .mockResolvedValue(persistent ? oldHead : H)
                .mockResolvedValueOnce(oldHead)
                .mockResolvedValueOnce(oldHead)
                .mockResolvedValueOnce(oldHead);
            f.rawApi.rpc.chain.getHeader = vi.fn(async (...args: unknown[]) => ({
                number: uint(args[0] === oldHead ? 199 : 200),
            }));
            Object.assign(f.rawApi.rpc.chain, {
                getBlockHash: async () => ({ toHex: () => H }),
                getBlock: async () => ({ block: { extrinsics: [{ hash: { toHex: () => H } }] } }),
            });
            function event(section: string, method: string, fields: Record<string, string>) {
                return {
                    phase: { isApplyExtrinsic: true, asApplyExtrinsic: uint(0) },
                    event: {
                        section,
                        method,
                        meta: {
                            fields: Object.keys(fields).map(name => ({
                                name: { isSome: true, unwrap: () => ({ toString: () => name }) },
                            })),
                        },
                        data: Object.values(fields).map(value => ({
                            toJSON: () => value,
                            toString: () => value,
                        })),
                    },
                };
            }
            const originalAt = await f.rawApi.at();
            const records = vi.fn(async () => [
                event('subtensorModule', 'GammaDepositClosed', {
                    netuid: '1',
                    coldkey: A,
                    hotkey: B,
                }),
                event('system', 'ExtrinsicSuccess', {}),
            ]);
            f.rawApi.at.mockResolvedValue({
                ...originalAt,
                query: { ...originalAt.query, system: { events: records } },
            } as typeof originalAt);
            vi.mocked(signAndSendTransaction).mockImplementationOnce(
                async (_api, _tx, _account, options) => {
                    const lifecycle = options.lifecycle!;
                    await lifecycle.beforeBroadcast({
                        stage: 'transaction',
                        hash: H,
                        nonce: '1',
                        era: '0x1100',
                        tip: '0',
                        feeRao: '8',
                        recoveryFrom: '199',
                        recoveryThrough: '208',
                    });
                    await lifecycle.onInclusion('transaction', H, H);
                    await lifecycle.onFinalized('transaction', H, H, new AbortController().signal);
                    return H;
                }
            );
            const statuses: GammaReceipt['status'][] = [];
            const operation = submitGammaReview(f.api, f.client, f.review, {
                ...f.options,
                reviewedFees: fees,
                onReceipt: receipt => statuses.push(receipt.status),
            });
            if (persistent) {
                await expect(operation).rejects.toThrow('outcome is unknown');
                expect(statuses).not.toContain('succeeded');
                expect(records).not.toHaveBeenCalled();
                expect(getFinalizedHead).toHaveBeenCalledTimes(6);
            } else {
                await expect(operation).resolves.toMatchObject({ status: 'succeeded' });
                expect(statuses).toContain('pending');
                expect(records).toHaveBeenCalledTimes(1);
                expect(getFinalizedHead).toHaveBeenCalledTimes(4);
            }
            expect(signAndSendTransaction).toHaveBeenCalledOnce();
            const id = [...f.data.keys()][0].split(':')[1];
            expect(loadGammaReceipt(id, f.options.storage)?.status).toBe(
                persistent ? 'unknown' : 'succeeded'
            );
        }
    );
    it('cancels confirmation paused by focus when the sender expires and keeps the recovered receipt', async () => {
        const f = fixture();
        const sender = new AbortController();
        const confirmationDeadline = new AbortController();
        const deadline = vi
            .spyOn(AbortSignal, 'timeout')
            .mockReturnValue(confirmationDeadline.signal);
        const getFinalizedHead = f.rawApi.rpc.chain.getFinalizedHead.mockResolvedValue(
            `0x${'13'.repeat(32)}`
        );
        f.rawApi.rpc.chain.getHeader = vi.fn(async (...args: unknown[]) => ({
            number: uint(args[0] === H ? 200 : 199),
        }));
        f.client.setDefaultOptions({ queries: { retryDelay: 0 } });
        f.client.mount();
        focusManager.setFocused(false);
        let confirming: Promise<void> | undefined;
        vi.mocked(signAndSendTransaction).mockImplementationOnce(
            async (_api, _tx, _account, options) => {
                const lifecycle = options.lifecycle!;
                await lifecycle.beforeBroadcast({
                    stage: 'transaction',
                    hash: H,
                    nonce: '1',
                    era: '0x1100',
                    tip: '0',
                    feeRao: '8',
                    recoveryFrom: '199',
                    recoveryThrough: '208',
                });
                await lifecycle.onInclusion('transaction', H, H);
                confirming = lifecycle.onFinalized('transaction', H, H, sender.signal);
                await vi.waitFor(() =>
                    expect(
                        f.client
                            .getQueryCache()
                            .getAll()
                            .some(query => query.state.fetchStatus === 'paused')
                    ).toBe(true)
                );
                sender.abort();
                throw new Error('Sender deadline elapsed');
            }
        );
        try {
            const fees = await estimateGammaFees(f.api, f.review);
            await expect(
                submitGammaReview(f.api, f.client, f.review, { ...f.options, reviewedFees: fees })
            ).rejects.toThrow('Sender deadline');
            const id = [...f.data.keys()][0].split(':')[1];
            const recovered = loadGammaReceipt(id, f.options.storage)!;
            expect(recovered.status).toBe('pending');
            // Simulate a distinct read-only recovery that verifies the receipt before focus returns.
            saveGammaReceipt({ ...recovered, status: 'succeeded' }, f.options.storage);
            focusManager.setFocused(true);
            await expect(confirming).resolves.toBeUndefined();
            expect(getFinalizedHead).toHaveBeenCalledOnce();
            expect(loadGammaReceipt(id, f.options.storage)?.status).toBe('succeeded');
            expect(signAndSendTransaction).toHaveBeenCalledOnce();
        } finally {
            f.client.unmount();
            focusManager.setFocused(undefined);
            deadline.mockRestore();
        }
    });

    it('stale review and wallet changes prevent any signing helper call', async () => {
        const f = fixture();
        const fees = await estimateGammaFees(f.api, f.review);
        vi.mocked(checkGammaReviewStillValid).mockImplementationOnce(() => {
            throw new Error('Review again');
        });
        await expect(
            submitGammaReview(f.api, f.client, f.review, { ...f.options, reviewedFees: fees })
        ).rejects.toThrow('Review');
        f.options.account.signer.address = B;
        await expect(
            submitGammaReview(f.api, f.client, f.review, { ...f.options, reviewedFees: fees })
        ).rejects.toThrow('selected account');
        expect(signAndSendTransaction).not.toHaveBeenCalled();
    });
    it('funding uses the actual signed envelope fee and rejects fees over the reviewed budget', async () => {
        const f = fixture();
        const fees = await estimateGammaFees(f.api, f.review);
        fees[0].amountRao = BigInt(20);
        await submitGammaReview(f.api, f.client, f.review, { ...f.options, reviewedFees: fees });
        const lifecycle = vi.mocked(signAndSendTransaction).mock.calls[0][3].lifecycle!;
        const signed = {
            stage: 'transaction' as const,
            hash: H,
            nonce: '1',
            era: '0x1500',
            tip: '0',
            feeRao: '21',
            recoveryFrom: '200',
            recoveryThrough: '208',
        };
        await expect(lifecycle.beforeBroadcast(signed)).rejects.toBeInstanceOf(
            GammaFeeReviewRequired
        );
        await lifecycle.beforeBroadcast({ ...signed, feeRao: '12' });
        expect(checkGammaReviewStillValid).toHaveBeenLastCalledWith(f.review, f.review, [
            { payer: A, amountRao: BigInt(20) },
        ]);
        expect([...f.data.values()][0]).toContain('"feeRao":"12"');
    });
    it('runtime change during wallet approval stops the durable broadcast barrier', async () => {
        const f = fixture();
        const fees = await estimateGammaFees(f.api, f.review);
        await submitGammaReview(f.api, f.client, f.review, { ...f.options, reviewedFees: fees });
        const lifecycle = vi.mocked(signAndSendTransaction).mock.calls[0][3].lifecycle!;
        f.rawApi.rpc.state.getRuntimeVersion.mockResolvedValueOnce({
            specVersion: { toNumber: () => 491 },
            transactionVersion: { toNumber: () => 1 },
        });
        await expect(lifecycle.beforeSign('transaction')).rejects.toThrow('runtime changed');
    });
    it('resumes through existing helper using saved real/grant even from the signer panel', async () => {
        const f = fixture('plain', 3, true);
        const r = announcedReceipt(f.review);
        r.fees = (await estimateGammaFees(f.api, f.review)).map(row => ({
            ...row,
            amountRao: row.amountRao.toString(),
        }));
        saveGammaReceipt(r, f.options.storage);
        await resumeGammaAnnouncement(f.api, f.client, r.operationId, {
            ...f.options,
            account: { ...f.options.account, address: A, proxy: undefined },
        });
        expect(executeProxyAnnounced).toHaveBeenCalledWith(
            f.api,
            B,
            r.callData,
            'Any',
            expect.objectContaining({
                account: expect.objectContaining({
                    address: B,
                    proxy: { forceProxyType: 'Any', delay: 3 },
                }),
            })
        );
    });
    it('re-reviews fresh execution estimate increases before invoking the saved announcement helper', async () => {
        const f = fixture('plain', 3);
        const receipt = announcedReceipt(f.review);
        const fees = await estimateGammaFees(f.api, f.review);
        receipt.fees = fees.map(row => ({ ...row, amountRao: row.amountRao.toString() }));
        saveGammaReceipt(receipt, f.options.storage);

        const sign = vi.fn();
        const broadcast = vi.fn();
        vi.mocked(executeProxyAnnounced).mockImplementationOnce(
            async (_api, _real, _data, _type, options) => {
                await options.lifecycle!.beforeSign('execution');
                sign();
                await options.lifecycle!.beforeBroadcast({
                    stage: 'execution',
                    hash: H,
                    nonce: '2',
                    era: '0x1500',
                    tip: '0',
                    feeRao: '12',
                    recoveryFrom: '200',
                    recoveryThrough: '208',
                });
                broadcast();
                return H;
            }
        );
        const resume = (feeReview?: GammaFeeReviewRequired) =>
            resumeGammaAnnouncement(f.api, f.client, receipt.operationId, {
                ...f.options,
                feeReview,
            });
        const revisedFees = (amountRao: bigint) =>
            fees.map(row => (row.stage === 'execution' ? { ...row, amountRao } : row));

        f.tx.paymentInfo.mockResolvedValue({ partialFee: uint(11) });
        const first = await resume().catch((error: unknown) => error);
        if (!(first instanceof GammaFeeReviewRequired)) throw first;
        expect(first).toMatchObject({
            stage: 'execution',
            operationId: receipt.operationId,
            fees: revisedFees(BigInt(11)),
            review: { execution: f.review.execution, call: f.review.call },
        });
        expect(first.review.tx.method.toHex()).toBe(receipt.callData);
        expect(executeProxyAnnounced).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
        expect(broadcast).not.toHaveBeenCalled();

        f.tx.paymentInfo.mockResolvedValue({ partialFee: uint(12) });
        const second = await resume(first).catch((error: unknown) => error);
        if (!(second instanceof GammaFeeReviewRequired)) throw second;
        expect(second).toMatchObject({
            stage: 'execution',
            operationId: receipt.operationId,
            fees: revisedFees(BigInt(12)),
        });
        expect(second.review).toBe(first.review);
        expect(executeProxyAnnounced).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
        expect(broadcast).not.toHaveBeenCalled();
        expect(loadGammaReceipt(receipt.operationId, f.options.storage)).toMatchObject({
            fees: receipt.fees,
            stages: receipt.stages,
        });

        const result = await resume(second);
        expect(executeProxyAnnounced).toHaveBeenCalledExactlyOnceWith(
            f.api,
            B,
            receipt.callData,
            'Any',
            expect.objectContaining({ gammaReceiptId: receipt.operationId })
        );
        expect(sign).toHaveBeenCalledOnce();
        expect(broadcast).toHaveBeenCalledOnce();
        expect(result.stages[0]).toEqual(receipt.stages[0]);
        expect(result.stages[1]).toMatchObject({ stage: 'execution', feeRao: '12' });
        expect(result.fees).toEqual(
            revisedFees(BigInt(12)).map(row => ({ ...row, amountRao: row.amountRao.toString() }))
        );
        expect(checkGammaReviewStillValid).toHaveBeenLastCalledWith(second.review, f.review, [
            { payer: A, amountRao: BigInt(12) },
        ]);
        expect(signAndSendTransaction).not.toHaveBeenCalled();
        expect(f.rawApi.tx.proxy.announce).toHaveBeenCalledTimes(1); // Original estimate only.
    });
    it('accepts updated execution fees on the same finalized announcement without paying completed stages again', async () => {
        const f = fixture('plain', 3);
        const r = announcedReceipt(f.review);
        r.fees = (await estimateGammaFees(f.api, f.review)).map(row => ({
            ...row,
            amountRao: row.amountRao.toString(),
        }));
        saveGammaReceipt(r, f.options.storage);
        const original = structuredClone(r.stages);
        const signed = {
            stage: 'execution' as const,
            hash: H,
            nonce: '2',
            era: '0x1500',
            tip: '0',
            feeRao: '48',
            recoveryFrom: '200',
            recoveryThrough: '208',
        };
        const broadcast = vi.fn();
        vi.mocked(executeProxyAnnounced).mockImplementation(
            async (_api, _real, _data, _type, options) => {
                await options.lifecycle!.beforeSign('execution');
                await options.lifecycle!.beforeBroadcast(signed);
                broadcast();
                return H;
            }
        );
        let update: GammaFeeReviewRequired | undefined;
        try {
            await resumeGammaAnnouncement(f.api, f.client, r.operationId, f.options);
        } catch (error) {
            if (!(error instanceof GammaFeeReviewRequired)) throw error;
            update = error;
        }
        expect(update?.fees.find(row => row.stage === 'execution')?.amountRao).toBe(BigInt(48));
        expect(executeProxyAnnounced).toHaveBeenCalledTimes(1);
        expect(broadcast).not.toHaveBeenCalled();
        expect(loadGammaReceipt(r.operationId, f.options.storage)?.stages).toEqual(original);
        const actualPreflight =
            await vi.importActual<typeof import('../gamma-preflight')>('../gamma-preflight');
        f.review.taoAvailableByPayer = new Map([[A, BigInt(47)]]);
        vi.mocked(checkGammaReviewStillValid).mockImplementation((_reviewed, fresh, requirements) =>
            actualPreflight.checkGammaFunding(fresh, requirements)
        );
        await expect(
            resumeGammaAnnouncement(f.api, f.client, r.operationId, {
                ...f.options,
                feeReview: update,
            })
        ).rejects.toThrow('enough available TAO');
        expect(executeProxyAnnounced).toHaveBeenCalledTimes(1);
        f.review.taoAvailableByPayer = new Map([[A, BigInt(48)]]);
        const result = await resumeGammaAnnouncement(f.api, f.client, r.operationId, {
            ...f.options,
            feeReview: update,
        });
        expect(executeProxyAnnounced).toHaveBeenCalledTimes(2);
        expect(broadcast).toHaveBeenCalledTimes(1);
        expect(result.stages[0]).toEqual(original[0]);
        expect(result.stages[1].feeRao).toBe('48');
        expect(result.fees.filter(row => row.stage !== 'execution')).toEqual(
            r.fees.filter(row => row.stage !== 'execution')
        );
        expect(checkGammaReviewStillValid).toHaveBeenLastCalledWith(expect.anything(), f.review, [
            { payer: A, amountRao: BigInt(48) },
        ]);
        expect(signAndSendTransaction).not.toHaveBeenCalled();
        expect(f.rawApi.tx.proxy.announce).toHaveBeenCalledTimes(1); // Original estimate only.
        vi.mocked(checkGammaReviewStillValid).mockReset();
        vi.mocked(executeProxyAnnounced).mockResolvedValue('0x1');
    });
    it('stops another excess above the newly accepted ceiling before recording or broadcasting', async () => {
        const f = fixture();
        const fees = await estimateGammaFees(f.api, f.review);
        fees[0].amountRao = BigInt(48);
        await submitGammaReview(f.api, f.client, f.review, { ...f.options, reviewedFees: fees });
        const lifecycle = vi.mocked(signAndSendTransaction).mock.calls[0][3].lifecycle!;
        await expect(
            lifecycle.beforeBroadcast({
                stage: 'transaction',
                hash: H,
                nonce: '1',
                era: '0x1500',
                tip: '0',
                feeRao: '49',
                recoveryFrom: '200',
                recoveryThrough: '208',
            })
        ).rejects.toMatchObject({ fees: [expect.objectContaining({ amountRao: BigInt(49) })] });
        expect([...f.data.values()].every(value => JSON.parse(value).stages.length === 0)).toBe(
            true
        );
    });
    it('missing announcement or mismatched stored call blocks delayed execution', async () => {
        const f = fixture('plain', 3);
        const r = announcedReceipt(f.review);
        saveGammaReceipt(r, f.options.storage);
        await expect(
            resumeGammaAnnouncement(f.api, f.client, r.operationId, {
                ...f.options,
                announcement: {
                    real: A,
                    signerAddress: A,
                    callHash: H,
                    callData: r.callData,
                    proxyType: 'Any',
                } as never,
            })
        ).rejects.toThrow('does not match');
        f.rawApi.rpc.chain.getHeader.mockResolvedValue({ number: uint(101) });
        await expect(
            resumeGammaAnnouncement(f.api, f.client, r.operationId, f.options)
        ).rejects.toThrow('delay has not elapsed');
        expect(executeProxyAnnounced).not.toHaveBeenCalled();
    });
});
