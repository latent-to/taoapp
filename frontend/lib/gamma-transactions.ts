import type { Codec } from '@polkadot/types/types';
import type { ApiPromise } from '@polkadot/api';
import type { ApiDecoration, SubmittableExtrinsic } from '@polkadot/api/types';
import type { QueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import type { WalletAccount } from '@/types/wallet';
import type { ProxyAnnouncement } from './proxy-announcement-storage';
import { GAMMA_QUERY_KEY } from './gamma-client';
import { DEFAULT_REQUEST_TIMEOUT_MS, isDataError, toDataError } from './data-error';
import { normalizeGammaAddress } from './gamma-amounts';
import { buildGammaCall } from './gamma-operations';
import {
    checkGammaReviewStillValid,
    prepareGammaReview,
    type GammaReview,
} from './gamma-preflight';
import {
    createGammaReceipt,
    gammaReviewFacts,
    loadGammaReceipt,
    recordGammaSignedStage,
    readGammaAnnouncement,
    recoverGammaReceipt,
    saveGammaReceipt,
    verifyGammaFinalizedLocation,
    type GammaReceipt,
    type GammaReceiptStore,
} from './gamma-receipts';
import {
    executeProxyAnnounced,
    signAndSendTransaction,
    type SubtensorTxLifecycle,
    type SubtensorTxOptions,
    type SubtensorTxStage,
} from './subtensor-utils';

export const GAMMA_DELAYED_ROUTE_EXPLANATION =
    'Delayed proxies require a plain announcement, a wait for the on-chain delay, then plain execution. MEV Shield and relay are unavailable for this route.';
export type GammaFeeRow = {
    stage: SubtensorTxStage | 'announcementReserve' | 'relayPayment';
    currency: 'TAO';
    payer: string;
    amountRao: bigint;
    userFunded: boolean;
    estimate: 'fee' | 'upperBound' | 'reservation' | 'payment';
};

export function gammaWrappedCall(
    api: ApiPromise,
    review: GammaReview
): SubmittableExtrinsic<'promise'> {
    const e = review.execution;
    let tx = e.proxy
        ? api.tx.proxy.proxy(e.effectiveAccount, e.proxy.proxyType, review.tx)
        : review.tx;
    if (e.route === 'relay')
        tx = api.tx.utility.batchAll([
            tx,
            api.tx.balances.transferKeepAlive(e.relay.recipient, e.relay.amountRao.toString()),
        ]);
    return tx;
}

const feeConsentStorage = z.object({
    modifier: z.object({ isOptional: z.literal(true) }),
    type: z.object({
        isMap: z.literal(true),
        asMap: z.object({
            hashers: z.tuple([
                z.object({ isTwox64Concat: z.literal(true) }),
                z.object({ isTwox64Concat: z.literal(true) }),
            ]),
        }),
    }),
});
const feeConsentOption = z.discriminatedUnion('isSome', [
    z.object({ isSome: z.literal(true), isNone: z.literal(false) }),
    z.object({ isSome: z.literal(false), isNone: z.literal(true) }),
]);

async function readGammaProxyFeeConsent(
    at: ApiDecoration<'promise'>,
    real: string,
    delegate: string
): Promise<boolean> {
    const query = at.query.proxy?.realPaysFeeConsentV1;
    if (typeof query !== 'function')
        throw toDataError(new Error('Proxy.RealPaysFeeConsentV1 is unavailable.'), 'Gamma fees');
    const meta = query.creator?.meta;
    feeConsentStorage.parse(meta);
    // Polkadot.js decodes the fallback when the key is absent. It must encode None.
    z.literal('0x00').parse(meta.fallback?.toHex?.());
    z.literal('(AccountId32,AccountId32)').parse(
        at.registry.lookup.getTypeDef(meta.type.asMap.key).type
    );
    const consent = await query(real, delegate);
    z.literal('Option<Null>').parse(consent.toRawType());
    // The runtime checks key presence. Both Some(()) and None serialize to JSON null.
    return feeConsentOption.parse(consent).isSome;
}

/** Every row keeps its payer and stage. Gamma operations at this pin pay TAO. */
export async function estimateGammaFees(
    api: ApiPromise,
    review: GammaReview,
    executionOnly = false
): Promise<GammaFeeRow[]> {
    try {
        const e = review.execution;
        const at = await api.at(review.snapshot.blockHash);
        const rows: GammaFeeRow[] = [];
        const estimate = async (
            tx: SubmittableExtrinsic<'promise'>,
            stage: GammaFeeRow['stage'],
            payer: string,
            upper = false,
            userFunded = true
        ) => {
            const result = await tx.paymentInfo(e.signer, { tip: 0 });
            rows.push({
                stage,
                currency: 'TAO',
                payer,
                amountRao: result.partialFee.toBigInt(),
                userFunded,
                estimate: upper ? 'upperBound' : 'fee',
            });
        };
        if (e.proxy?.delay) {
            if (e.route !== 'plain') throw new Error(GAMMA_DELAYED_ROUTE_EXPLANATION);
            if (!executionOnly) {
                await estimate(
                    api.tx.proxy.announce(e.effectiveAccount, review.tx.method.hash.toHex()),
                    'announcement',
                    e.signer
                );
                const pending = await at.query.proxy.announcements(e.signer);
                const tuple = z.tuple([z.array(z.unknown()), z.unknown()]).parse(pending.toJSON());
                // Reserve codecs stay exact; do not use numeric JSON balance values.
                const raw = z
                    .tuple([
                        z.unknown(),
                        z.custom<Codec>(
                            value => typeof value === 'object' && value !== null && 'toU8a' in value
                        ),
                    ])
                    .parse(pending);
                const required =
                    BigInt(at.consts.proxy.announcementDepositBase.toString()) +
                    BigInt(at.consts.proxy.announcementDepositFactor.toString()) *
                        BigInt(tuple[0].length + 1);
                const reserved = BigInt(raw[1].toString());
                rows.push({
                    stage: 'announcementReserve',
                    currency: 'TAO',
                    payer: e.signer,
                    amountRao: required > reserved ? required - reserved : BigInt(0),
                    userFunded: true,
                    estimate: 'reservation',
                });
            }
            await estimate(
                api.tx.proxy.proxyAnnounced(
                    e.signer,
                    e.effectiveAccount,
                    e.proxy.proxyType,
                    review.tx
                ),
                'execution',
                e.signer
            );
            return rows;
        }
        // RealPaysFee applies to an ordinary top-level proxy only. The relay's
        // mixed batch and the encrypted outer wrapper always use their own signer.
        const realPays =
            e.proxy &&
            e.route !== 'relay' &&
            (await readGammaProxyFeeConsent(at, e.effectiveAccount, e.signer));
        await estimate(
            gammaWrappedCall(api, review),
            e.route === 'plain' ? 'transaction' : 'mevInner',
            realPays ? e.effectiveAccount : e.signer
        );
        if (e.route !== 'plain') {
            // Ciphertext does not exist until the user signs. Price the largest
            // supported carrier so Review has an explicit conservative outer bound.
            await estimate(
                api.tx.mevShield.submitEncrypted(`0x${'00'.repeat(32768)}`),
                'mevOuter',
                e.route === 'relay' ? 'Relay service' : e.signer,
                true,
                e.route !== 'relay'
            );
        }
        if (e.route === 'relay')
            rows.push({
                stage: 'relayPayment',
                currency: 'TAO',
                payer: e.signer,
                amountRao: e.relay.amountRao,
                userFunded: true,
                estimate: 'payment',
            });
        return rows;
    } catch (error) {
        if (error instanceof z.ZodError) throw toDataError(error, 'Gamma fees');
        throw error;
    }
}

function sameFeeBinding(left: GammaFeeRow, right: GammaFeeRow) {
    return (
        left.stage === right.stage &&
        left.payer === right.payer &&
        left.currency === right.currency &&
        left.userFunded === right.userFunded &&
        left.estimate === right.estimate
    );
}

/** Public review facts only: rejected signed bytes never leave the signing helper. */
export class GammaFeeReviewRequired extends Error {
    constructor(
        readonly review: GammaReview,
        readonly fees: GammaFeeRow[],
        readonly operationId: string,
        readonly stage: SubtensorTxStage
    ) {
        super('Fee estimate changed; review the updated amount before signing again.');
        this.name = 'GammaFeeReviewRequired';
    }
}

export function checkGammaFeeReview(
    reviewed: readonly GammaFeeRow[],
    fresh: readonly GammaFeeRow[]
): void {
    if (
        fresh.some(
            row => !reviewed.some(old => sameFeeBinding(old, row) && old.amountRao >= row.amountRao)
        )
    ) {
        throw new Error('Gamma fees or their payer changed. Review the operation again.');
    }
}

function checkGammaFeeIncrease(
    reviewed: GammaReview,
    accepted: readonly GammaFeeRow[],
    fresh: readonly GammaFeeRow[],
    operationId: string,
    stage: SubtensorTxStage
) {
    const updated = accepted.map(old => {
        const amount = fresh.find(row => sameFeeBinding(old, row))?.amountRao;
        return amount !== undefined && amount > old.amountRao ? { ...old, amountRao: amount } : old;
    });
    // An estimate with a different binding still invalidates the review.
    checkGammaFeeReview(updated, fresh);
    if (updated.some((row, index) => row !== accepted[index])) {
        throw new GammaFeeReviewRequired(reviewed, updated, operationId, stage);
    }
}

function requirements(rows: readonly GammaFeeRow[]) {
    // Task 3 already counts the exact relay transfer as part of funding.
    return rows
        .filter(row => row.userFunded && row.stage !== 'relayPayment')
        .map(row => ({ payer: row.payer, amountRao: row.amountRao }));
}
function bindWallet(receipt: GammaReceipt, account: WalletAccount) {
    const e = receipt.execution;
    if (
        normalizeGammaAddress(account.address) !== e.effectiveAccount ||
        normalizeGammaAddress(account.signer.address) !== e.signer ||
        (account.proxy?.forceProxyType ?? null) !== (e.proxy?.proxyType ?? null) ||
        (account.proxy?.delay ?? 0) !== (e.proxy?.delay ?? 0)
    ) {
        throw new Error('The selected account or proxy grant changed. Review Gamma again.');
    }
}
async function guardRuntime(api: ApiPromise, receipt: GammaReceipt) {
    const version = await api.rpc.state.getRuntimeVersion();
    if (
        api.genesisHash.toHex() !== receipt.execution.genesisHash ||
        version.specVersion.toNumber() !== receipt.runtime.specVersion ||
        version.transactionVersion.toNumber() !== receipt.runtime.transactionVersion ||
        api.runtimeVersion.specVersion.toNumber() !== receipt.runtime.specVersion ||
        api.runtimeVersion.transactionVersion.toNumber() !== receipt.runtime.transactionVersion
    ) {
        throw new Error('Network or runtime changed. Review Gamma again.');
    }
}
async function checkAnnouncement(api: ApiPromise, receipt: GammaReceipt) {
    const e = receipt.execution;
    if (!e.proxy?.delay || e.route !== 'plain')
        throw new Error('This is not a delayed Gamma operation.');
    const { announcement, block } = await readGammaAnnouncement(api, receipt);
    if (!announcement || BigInt(announcement.height) + BigInt(e.proxy.delay) > block)
        throw new Error(
            'The Gamma announcement is missing or its finalized delay has not elapsed.'
        );
    if (api.createType('Call', receipt.callData).hash.toHex() !== receipt.callHash)
        throw new Error('The saved Gamma call does not match its announcement.');
}
function ensureOutcome(receipt: GammaReceipt) {
    if (receipt.status === 'succeeded' || receipt.status === 'announced') return;
    if (receipt.status === 'skipped')
        throw new Error('Gamma Spend was skipped; no Gamma was spent. See the finalized receipt.');
    if (receipt.status === 'failed')
        throw new Error('Gamma failed on the finalized chain. See the receipt.');
    if (receipt.status === 'expired')
        throw new Error(
            'The complete saved lifetime was checked; this Gamma transaction was not included.'
        );
    throw new Error('Gamma outcome is unknown. Recover the saved receipt before trying again.');
}
export type GammaSubmitOptions = Pick<
    SubtensorTxOptions,
    'account' | 'allAccounts' | 'onStatusChange'
> & {
    storage?: GammaReceiptStore;
    onReceipt?: (receipt: GammaReceipt) => void;
};
function lifecycleFor(
    api: ApiPromise,
    queryClient: QueryClient,
    reviewed: GammaReview,
    receipt: GammaReceipt,
    options: GammaSubmitOptions
): SubtensorTxLifecycle {
    const persist = () => {
        saveGammaReceipt(receipt, options.storage);
        options.onReceipt?.(receipt);
    };
    const check = async (stage: SubtensorTxStage, signedFeeRao?: string) => {
        bindWallet(receipt, options.account);
        await guardRuntime(api, receipt);
        const fresh = await prepareGammaReview(api, queryClient, receipt.execution, receipt.intent);
        const fees = await estimateGammaFees(api, fresh, stage === 'execution');
        for (const row of fees) {
            const actual =
                row.stage === stage && signedFeeRao !== undefined
                    ? signedFeeRao
                    : receipt.stages.find(saved => saved.stage === row.stage)?.feeRao;
            if (actual !== undefined && BigInt(actual) > row.amountRao)
                row.amountRao = BigInt(actual);
        }
        const accepted = receipt.fees.map(row => ({ ...row, amountRao: BigInt(row.amountRao) }));
        checkGammaReviewStillValid(reviewed, fresh);
        if (stage === 'execution') await checkAnnouncement(api, receipt);
        checkGammaFeeIncrease(reviewed, accepted, fees, receipt.operationId, stage);
        checkGammaReviewStillValid(
            reviewed,
            fresh,
            requirements(
                stage === 'execution' ? accepted.filter(row => row.stage === 'execution') : accepted
            )
        );
    };
    return {
        beforeSign: check,
        beforeBroadcast: async signed => {
            await check(signed.stage, signed.feeRao);
            const budget = receipt.fees.find(row => row.stage === signed.stage);
            if (!budget || BigInt(signed.feeRao) > BigInt(budget.amountRao)) {
                throw new Error(
                    'The signed transaction fee exceeds the reviewed amount. Review again.'
                );
            }
            recordGammaSignedStage(receipt, signed);
            persist();
        },
        onInclusion: async (stage, hash, blockHash) => {
            const row = receipt.stages.find(row => row.stage === stage && row.hash === hash);
            if (!row) throw new Error('Missing signed Gamma stage.');
            row.blockHash = blockHash;
            persist();
        },
        onFinalized: async (stage, _hash, blockHash, signal) => {
            const queryKey = [
                GAMMA_QUERY_KEY,
                receipt.execution.genesisHash,
                'confirm',
                receipt.operationId,
                stage,
                blockHash,
            ];
            const deadline = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
            const active = AbortSignal.any([signal, deadline]);
            const cancel = () => {
                void queryClient.cancelQueries({ queryKey, exact: true });
            };
            if (signal.aborted) return;
            active.addEventListener('abort', cancel, { once: true });
            try {
                const checked = await queryClient.fetchQuery({
                    queryKey,
                    staleTime: 0,
                    // Give a one-block-lagging node time to catch up (17 seconds of backoff).
                    retry: (failures, error) =>
                        failures < 5 && !(isDataError(error) && error.kind === 'timeout'),
                    queryFn: async () => {
                        // An incomplete RPC read must not mutate the live receipt.
                        const candidate = structuredClone(receipt);
                        const found = await verifyGammaFinalizedLocation(
                            api,
                            candidate,
                            stage,
                            blockHash
                        );
                        if (!found)
                            throw new Error('Canonical Gamma inclusion is not yet verified.');
                        return candidate;
                    },
                });
                active.throwIfAborted();
                Object.assign(receipt, checked);
            } catch {
                // A superseded callback cannot overwrite a receipt loaded by manual recovery.
                if (signal.aborted) return;
                receipt.status = 'unknown';
                persist();
                throw new Error('Gamma outcome is unknown. Check the saved transaction status.');
            } finally {
                active.removeEventListener('abort', cancel);
            }
            persist();
            if (stage !== 'mevOuter') ensureOutcome(receipt);
        },
        waitForInnerFinalized: async () => {
            const deadline = Date.now() + 180_000;
            do {
                await recoverGammaReceipt(api, receipt, options.storage);
                options.onReceipt?.(receipt);
                if (!['pending', 'unknown'].includes(receipt.status)) {
                    ensureOutcome(receipt);
                    return receipt.stages.find(row => row.stage === 'mevInner')!.blockHash!;
                }
                await new Promise(resolve => setTimeout(resolve, 4000));
            } while (Date.now() < deadline);
            ensureOutcome(receipt);
            throw new Error('Gamma confirmation timed out. Recover the saved receipt.');
        },
    };
}
function signingOptions(
    receipt: GammaReceipt,
    lifecycle: SubtensorTxLifecycle,
    options: GammaSubmitOptions
): SubtensorTxOptions {
    const e = receipt.execution;
    return {
        ...options,
        lifecycle,
        mevShield: e.route !== 'plain',
        useRelay: e.route === 'relay',
        reviewedRelayPayment:
            e.route === 'relay'
                ? { dest: e.relay.recipient, amount: e.relay.amountRao }
                : undefined,
        gammaReceiptId: receipt.operationId,
    };
}
export async function submitGammaReview(
    api: ApiPromise,
    queryClient: QueryClient,
    reviewed: GammaReview,
    options: GammaSubmitOptions & { reviewedFees: readonly GammaFeeRow[] }
): Promise<GammaReceipt> {
    const fresh = await prepareGammaReview(api, queryClient, reviewed.execution, reviewed.intent);
    const fees = await estimateGammaFees(api, fresh);
    checkGammaReviewStillValid(reviewed, fresh, requirements(options.reviewedFees));
    checkGammaFeeReview(options.reviewedFees, fees);
    const receipt = createGammaReceipt(reviewed);
    receipt.fees = options.reviewedFees.map(row => ({
        ...row,
        amountRao: row.amountRao.toString(),
    }));
    bindWallet(receipt, options.account);
    saveGammaReceipt(receipt, options.storage);
    options.onReceipt?.(receipt);
    const tx = api.tx(reviewed.tx.toU8a());
    if (tx.method.toHex() !== receipt.callData) throw new Error('The reviewed Gamma call changed.');
    await signAndSendTransaction(
        api,
        tx,
        options.account,
        signingOptions(receipt, lifecycleFor(api, queryClient, reviewed, receipt, options), options)
    );
    return receipt;
}

/** Existing announcement UI calls this for saved Gamma announcements. No re-announcement. */
export async function resumeGammaAnnouncement(
    api: ApiPromise,
    queryClient: QueryClient,
    operationId: string,
    options: GammaSubmitOptions & {
        announcement?: ProxyAnnouncement;
        feeReview?: GammaFeeReviewRequired;
    }
): Promise<GammaReceipt> {
    const receipt = loadGammaReceipt(operationId, options.storage);
    if (!receipt) throw new Error('The Gamma receipt is missing.');
    const announcement = options.announcement;
    if (
        announcement &&
        (normalizeGammaAddress(announcement.real) !== receipt.execution.effectiveAccount ||
            normalizeGammaAddress(announcement.signerAddress) !== receipt.execution.signer ||
            announcement.callHash !== receipt.callHash ||
            announcement.callData !== receipt.callData ||
            announcement.proxyType !== receipt.execution.proxy?.proxyType)
    ) {
        throw new Error('The saved announcement does not match its Gamma receipt.');
    }
    // The existing announcement panel lists all reals for this signing wallet.
    // The clicked receipt supplies the reviewed real and forced grant; preflight
    // independently verifies that grant on-chain before any signature.
    options = {
        ...options,
        account: {
            ...options.account,
            address: receipt.execution.effectiveAccount,
            proxy: receipt.execution.proxy
                ? {
                      forceProxyType: receipt.execution.proxy.proxyType,
                      delay: receipt.execution.proxy.delay,
                  }
                : undefined,
        },
    };
    bindWallet(receipt, options.account);
    await guardRuntime(api, receipt);
    if (receipt.stages.some(row => row.stage === 'execution')) {
        await recoverGammaReceipt(api, receipt, options.storage);
        options.onReceipt?.(receipt);
        ensureOutcome(receipt);
        return receipt;
    }
    await recoverGammaReceipt(api, receipt, options.storage);
    options.onReceipt?.(receipt);
    if (receipt.status !== 'announced') {
        ensureOutcome(receipt);
        throw new Error('The original Gamma announcement is not ready to resume.');
    }
    await checkAnnouncement(api, receipt);
    const fresh = await prepareGammaReview(api, queryClient, receipt.execution, receipt.intent);
    if (gammaReviewFacts(fresh) !== receipt.reviewFacts)
        throw new Error('Gamma details changed. Review the operation again.');
    const call =
        fresh.call.kind === 'mint'
            ? { ...fresh.call, minGammaOut: BigInt(receipt.minimumGammaOut!) }
            : fresh.call;
    const tx = buildGammaCall(api, call);
    if (tx.method.toHex() !== receipt.callData)
        throw new Error('The runtime or Gamma call changed. Review again.');
    const reviewed = options.feeReview?.review ?? { ...fresh, call, tx, runtime: receipt.runtime };
    if (options.feeReview) {
        const update = options.feeReview;
        const old = receipt.fees.map(row => ({ ...row, amountRao: BigInt(row.amountRao) }));
        if (
            update.operationId !== receipt.operationId ||
            update.stage !== 'execution' ||
            update.review.tx.method.toHex() !== receipt.callData ||
            gammaReviewFacts(update.review) !== receipt.reviewFacts ||
            update.fees.length !== old.length ||
            !update.fees.every(row => old.some(previous => sameFeeBinding(previous, row)))
        )
            throw new Error('The fee review does not match this Gamma announcement.');
        checkGammaFeeReview(update.fees, old);
        receipt.fees = update.fees.map(row => ({ ...row, amountRao: row.amountRao.toString() }));
    }
    const accepted = receipt.fees.map(row => ({ ...row, amountRao: BigInt(row.amountRao) }));
    checkGammaReviewStillValid(
        reviewed,
        fresh,
        requirements(accepted.filter(row => row.stage === 'execution'))
    );
    const fees = await estimateGammaFees(api, fresh, true);
    checkGammaFeeIncrease(reviewed, accepted, fees, receipt.operationId, 'execution');
    saveGammaReceipt(receipt, options.storage);
    await executeProxyAnnounced(
        api,
        receipt.execution.effectiveAccount,
        receipt.callData,
        receipt.execution.proxy!.proxyType,
        signingOptions(receipt, lifecycleFor(api, queryClient, reviewed, receipt, options), options)
    );
    return receipt;
}
