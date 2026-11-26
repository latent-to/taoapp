import type { ApiPromise } from '@polkadot/api';
import type { EventRecord } from '@polkadot/types/interfaces';
import { z } from 'zod';
import {
    gammaAddressSchema,
    gammaHashSchema,
    gammaNetuidSchema,
    gammaU64Schema,
    normalizeGammaAddress,
} from './gamma-amounts';
import { gammaCapAmount, type GammaIntent } from './gamma-operations';
import type { GammaReview } from './gamma-preflight';
import { toDataError } from './data-error';
import { fetchExtrinsicByHash } from './tao-api-service';
import type { SubtensorSignedStage } from './subtensor-utils';

const uint = gammaU64Schema;
const money = z.union([uint, z.bigint().nonnegative()]).transform(BigInt);
const cap = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('uncapped') }),
    z.object({ kind: z.literal('paused') }),
    z.object({ kind: z.literal('finite'), amount: money }),
]);
const slot = { netuid: gammaNetuidSchema, hotkey: gammaAddressSchema };
const mint = z.object({
    ...slot,
    kind: z.literal('mint'),
    amount: money,
    slippageBps: z.number().int().min(0).max(9999),
    terms: z.union([
        z.object({ kind: z.literal('new'), spender: gammaAddressSchema, cap }),
        z.object({
            kind: z.literal('existing'),
            spender: gammaAddressSchema,
            dailySpendCap: money.nullable(),
        }),
    ]),
});
const intentSchema = z.union([
    mint.extend({ source: z.literal('tao') }),
    mint.extend({ source: z.literal('stake'), sourceStakeHotkey: gammaAddressSchema }),
    z.object({ ...slot, kind: z.literal('setCap'), cap }),
    z.object({ ...slot, kind: z.literal('setSpender'), spender: gammaAddressSchema }),
    z.object({
        ...slot,
        kind: z.literal('move'),
        destinationHotkey: gammaAddressSchema,
        amount: money,
    }),
    z.object({ ...slot, kind: z.literal('close') }),
    z.object({ ...slot, kind: z.literal('spend'), amount: money, reference: gammaHashSchema }),
    z.object({ kind: z.literal('setEnabled'), netuid: gammaNetuidSchema, enabled: z.boolean() }),
    z.object({
        ...slot,
        kind: z.enum(['publishService', 'updateService']),
        url: z.string(),
        spender: gammaAddressSchema,
    }),
    z.object({ ...slot, kind: z.literal('removeService') }),
]) satisfies z.ZodType<GammaIntent>;
const executionBase = z.object({
    genesisHash: gammaHashSchema,
    effectiveAccount: gammaAddressSchema,
    signer: gammaAddressSchema,
    proxy: z.object({ proxyType: z.string(), delay: z.number().int().nonnegative() }).nullable(),
});
const executionSchema = z.union([
    executionBase.extend({ route: z.enum(['plain', 'mev']) }),
    executionBase.extend({
        route: z.literal('relay'),
        relay: z.object({ recipient: gammaAddressSchema, amountRao: money }),
    }),
]);
const eventSchema = z.object({
    section: z.string(),
    method: z.string(),
    fields: z.record(z.string(), z.string().nullable()),
});
export type GammaReceiptEvent = z.infer<typeof eventSchema>;
const stageSchema = z
    .object({
        stage: z.enum(['transaction', 'announcement', 'execution', 'mevInner', 'mevOuter']),
        hash: gammaHashSchema,
        nonce: uint,
        era: z.string().regex(/^0x[0-9a-f]{4}$/i),
        tip: uint,
        feeRao: uint,
        recoveryFrom: uint,
        recoveryThrough: uint,
        events: z.array(eventSchema).optional(),
        blockHash: gammaHashSchema.optional(),
        blockNumber: uint.optional(),
        extrinsicIndex: z.number().int().nonnegative().optional(),
    })
    .refine(
        row => BigInt(row.recoveryThrough) >= BigInt(row.recoveryFrom),
        'Invalid recovery range'
    );
export const gammaReceiptSchema = z.object({
    version: z.literal(1),
    operationId: z.string().uuid(),
    execution: executionSchema,
    intent: intentSchema,
    callData: z.string().regex(/^0x(?:[0-9a-f]{2})+$/i),
    callHash: gammaHashSchema,
    runtime: z.object({
        specVersion: z.number().int().nonnegative(),
        transactionVersion: z.number().int().nonnegative(),
    }),
    minimumGammaOut: uint.nullable(),
    reviewFacts: z.string(),
    expectedOwner: gammaAddressSchema.nullable(),
    fees: z.array(
        z.object({
            stage: z.enum([
                'transaction',
                'announcement',
                'execution',
                'mevInner',
                'mevOuter',
                'announcementReserve',
                'relayPayment',
            ]),
            currency: z.literal('TAO'),
            payer: z.string(),
            amountRao: uint,
            userFunded: z.boolean(),
            estimate: z.enum(['fee', 'upperBound', 'reservation', 'payment']),
        })
    ),
    announcementState: z.enum(['present', 'missing']).optional(),
    stages: z.array(stageSchema).max(3),
    events: z.array(eventSchema),
    status: z.enum([
        'prepared',
        'pending',
        'announced',
        'succeeded',
        'skipped',
        'failed',
        'expired',
        'unknown',
    ]),
    error: z.string().optional(),
});
export type GammaReceipt = z.infer<typeof gammaReceiptSchema>;
export type GammaReceiptStore = Pick<Storage, 'getItem' | 'setItem'>;
const key = (id: string) => `gamma_receipt_v1:${id}`;
export function gammaPublicJson(value: unknown): string {
    return JSON.stringify(value, (_, item: unknown) =>
        typeof item === 'bigint' ? item.toString() : item
    );
}
export function saveGammaReceipt(
    receipt: GammaReceipt,
    storage: GammaReceiptStore = localStorage
): void {
    // Schema whitelisting ensures no signed bytes, ciphertext or wallet data is retained.
    const encoded = gammaPublicJson(gammaReceiptSchema.parse(receipt));
    storage.setItem(key(receipt.operationId), encoded);
    if (storage.getItem(key(receipt.operationId)) !== encoded)
        throw new Error('Could not durably save the Gamma receipt. Nothing further was submitted.');
}
export function loadGammaReceipt(
    id: string,
    storage: GammaReceiptStore = localStorage
): GammaReceipt | null {
    const data = storage.getItem(key(id));
    try {
        return data === null ? null : gammaReceiptSchema.parse(JSON.parse(data));
    } catch (error) {
        throw toDataError(error, 'Gamma receipt');
    }
}
/** Discover receipts after reload without relying on a component's memory. */
export function listGammaReceipts(storage: Storage = localStorage): GammaReceipt[] {
    const receipts: GammaReceipt[] = [];
    for (let i = 0; i < storage.length; i++) {
        const name = storage.key(i);
        if (!name?.startsWith('gamma_receipt_v1:')) continue;
        const receipt = loadGammaReceipt(name.slice('gamma_receipt_v1:'.length), storage);
        if (receipt) receipts.push(receipt);
    }
    return receipts;
}
export function gammaReviewFacts(review: GammaReview): string {
    const d = review.details;
    switch (d.kind) {
        case 'mint':
            return gammaPublicJson([d.kind, d.deposit !== null, d.terms]);
        case 'move':
            return gammaPublicJson([
                d.kind,
                d.destination !== null,
                d.destinationTerms,
                d.estimatedOriginCloses,
            ]);
        case 'deposit':
            return gammaPublicJson([
                d.kind,
                d.deposit.coldkey,
                d.deposit.spender,
                d.deposit.daily_spend_cap,
            ]);
        case 'service':
            return gammaPublicJson([d.kind, d.previous]);
        case 'admin':
            return d.kind;
    }
}
export function createGammaReceipt(review: GammaReview): GammaReceipt {
    return gammaReceiptSchema.parse({
        version: 1,
        operationId: crypto.randomUUID(),
        execution: review.execution,
        intent: review.intent,
        callData: review.tx.method.toHex(),
        callHash: review.tx.method.hash.toHex(),
        runtime: review.runtime,
        minimumGammaOut: review.call.kind === 'mint' ? review.call.minGammaOut.toString() : null,
        reviewFacts: gammaReviewFacts(review),
        expectedOwner:
            review.details.kind === 'deposit'
                ? review.details.deposit.coldkey
                : review.execution.effectiveAccount,
        fees: [],
        stages: [],
        events: [],
        status: 'prepared',
    });
}
export function recordGammaSignedStage(receipt: GammaReceipt, signed: SubtensorSignedStage): void {
    if (receipt.stages.some(row => row.stage === signed.stage))
        throw new Error(
            'This stage already has a signed receipt. Recover it before attempting anything else.'
        );
    receipt.stages.push(stageSchema.parse(signed));
    receipt.status = 'pending';
}

/** Convert codecs directly to decimal text; codec toJSON may round u64 money. */
export function gammaReceiptEvents(records: readonly EventRecord[]): GammaReceiptEvent[] {
    return records.map(({ event }) => ({
        section: event.section,
        method: event.method,
        fields: Object.fromEntries(
            event.meta.fields.map((field, i) => [
                field.name.isSome
                    ? field.name.unwrap().toString().replace(/_/g, '').toLowerCase()
                    : String(i),
                event.data[i].toJSON() === null ? null : event.data[i].toString(),
            ])
        ),
    }));
}
function address(value: string | null | undefined, expected: string | null): boolean {
    if (!value || !expected) return false;
    try {
        return normalizeGammaAddress(value) === expected;
    } catch {
        return false;
    }
}
/** Only the exact business event in the matched signed extrinsic proves the result. */
export function evaluateGammaEvents(
    receipt: GammaReceipt,
    events: readonly GammaReceiptEvent[]
): 'succeeded' | 'skipped' | 'failed' | 'unknown' {
    const failed = events.some(
        e =>
            (e.section === 'system' && e.method === 'ExtrinsicFailed') ||
            (e.section === 'utility' &&
                ['BatchInterrupted', 'ItemFailed', 'BatchCompletedWithErrors'].includes(
                    e.method
                )) ||
            (e.section === 'proxy' &&
                e.method === 'ProxyExecuted' &&
                !/^(?:Ok|\{"ok":null\})$/i.test(
                    (e.fields.result ?? e.fields['0'] ?? '').replace(/\s/g, '')
                ))
    );
    if (failed) return 'failed';
    if (!events.some(e => e.section === 'system' && e.method === 'ExtrinsicSuccess'))
        return 'unknown';
    const i = receipt.intent;
    const expected = {
        mint: 'GammaMinted',
        move: 'GammaMoved',
        close: 'GammaDepositClosed',
        setCap: 'GammaDepositDailySpendCapSet',
        setSpender: 'GammaDepositSpenderSet',
        spend: 'GammaSpent',
        setEnabled: 'SubnetGammaEnabledSet',
        publishService: 'ServiceSet',
        updateService: 'ServiceSet',
        removeService: 'ServiceRemoved',
    }[i.kind];
    const matches = events.filter(e => {
        const f = e.fields;
        if (f.netuid !== String(i.netuid)) return false;
        if (i.kind === 'setEnabled')
            return (
                e.section === 'adminUtils' &&
                e.method === expected &&
                f.enabled === String(i.enabled)
            );
        if (
            e.section !== 'subtensorModule' ||
            !address(f[i.kind === 'move' ? 'originhotkey' : 'hotkey'], i.hotkey)
        )
            return false;
        if (i.kind === 'spend')
            return (
                [expected, 'GammaSpendSkipped'].includes(e.method) &&
                address(f.spender, receipt.execution.effectiveAccount) &&
                f.reference?.toLowerCase() === i.reference &&
                f.amount === i.amount.toString() &&
                (e.method === 'GammaSpendSkipped' || address(f.coldkey, receipt.expectedOwner))
            );
        if (e.method !== expected) return false;
        if (['publishService', 'updateService', 'removeService'].includes(i.kind)) {
            if (i.kind === 'removeService') return true;
            if (i.kind === 'publishService' || i.kind === 'updateService') {
                const url = `0x${Array.from(new TextEncoder().encode(i.url), b => b.toString(16).padStart(2, '0')).join('')}`;
                return address(f.spender, i.spender) && f.url === url;
            }
        }
        if (!address(f.coldkey, receipt.execution.effectiveAccount)) return false;
        if (i.kind === 'move')
            return (
                address(f.destinationhotkey, i.destinationHotkey) &&
                uint.safeParse(f.amount).success &&
                BigInt(f.amount!) <= i.amount
            );
        if (i.kind === 'setSpender') return address(f.spender, i.spender);
        if (i.kind === 'setCap')
            return f.dailyspendcap === (gammaCapAmount(i.cap)?.toString() ?? null);
        if (i.kind === 'mint') {
            // Mint burns/debits up to the signed amount. Refunds or a raced
            // stake reduction can lower the actual debit while preserving min-out.
            const debit = i.source === 'tao' ? f.tao : f.alpha;
            return (
                uint.safeParse(debit).success &&
                BigInt(debit!) > BigInt(0) &&
                BigInt(debit!) <= i.amount &&
                uint.safeParse(f.gamma).success &&
                BigInt(f.gamma!) >= BigInt(receipt.minimumGammaOut!) &&
                address(f.spender, i.terms.spender) &&
                f.dailyspendcap ===
                    (i.terms.kind === 'new'
                        ? (gammaCapAmount(i.terms.cap)?.toString() ?? null)
                        : (i.terms.dailySpendCap?.toString() ?? null)) &&
                (i.source === 'tao' || f.tao === '0')
            );
        }
        return true;
    });
    if (matches.length !== 1) return 'unknown';
    return matches[0].method === 'GammaSpendSkipped' ? 'skipped' : 'succeeded';
}

async function inspectFinalizedBlock(
    api: ApiPromise,
    receipt: GammaReceipt,
    stage: GammaReceipt['stages'][number],
    blockHash: string,
    finalized: bigint
): Promise<boolean> {
    const header = await api.rpc.chain.getHeader(blockHash);
    const number = header.number.toBigInt();
    if (
        number > finalized ||
        (await api.rpc.chain.getBlockHash(header.number.toString())).toHex() !== blockHash
    )
        return false;
    const block = await api.rpc.chain.getBlock(blockHash);
    const index = block.block.extrinsics.findIndex(ext => ext.hash.toHex() === stage.hash);
    if (index < 0) return false;
    const at = await api.at(blockHash);
    const records = await at.query.system.events<EventRecord[]>();
    const events = gammaReceiptEvents(
        records.filter(row => row.phase.isApplyExtrinsic && row.phase.asApplyExtrinsic.eq(index))
    );
    stage.blockHash = blockHash;
    stage.blockNumber = number.toString();
    stage.extrinsicIndex = index;
    stage.events = events;
    if (stage.stage === 'mevOuter') {
        // Outer inclusion is transport evidence only, never a Gamma verdict.
        return events.some(e => e.section === 'system' && e.method === 'ExtrinsicSuccess');
    }
    receipt.events = events;
    if (stage.stage === 'announcement') {
        const announced = events.some(
            e =>
                e.section === 'proxy' &&
                e.method === 'Announced' &&
                address(e.fields.real, receipt.execution.effectiveAccount) &&
                address(e.fields.proxy, receipt.execution.signer) &&
                e.fields.callhash === receipt.callHash
        );
        receipt.status = events.some(e => e.section === 'system' && e.method === 'ExtrinsicFailed')
            ? 'failed'
            : announced
              ? 'announced'
              : 'unknown';
    } else {
        receipt.status = evaluateGammaEvents(receipt, events);
    }
    return true;
}

export async function verifyGammaFinalizedLocation(
    api: ApiPromise,
    receipt: GammaReceipt,
    stageName: SubtensorSignedStage['stage'],
    blockHash: string
): Promise<boolean> {
    if (api.genesisHash.toHex() !== receipt.execution.genesisHash)
        throw new Error('Gamma receipt belongs to another network.');
    const stage = receipt.stages.find(row => row.stage === stageName);
    if (!stage) throw new Error('Missing signed Gamma receipt.');
    const finalizedHash = await api.rpc.chain.getFinalizedHead();
    const finalized = (await api.rpc.chain.getHeader(finalizedHash)).number.toBigInt();
    return inspectFinalizedBlock(api, receipt, stage, blockHash, finalized);
}

/** Match the original finalized announcement generation, not a later identical call. */
export async function readGammaAnnouncement(api: ApiPromise, receipt: GammaReceipt) {
    const e = receipt.execution;
    const generation = receipt.stages.find(row => row.stage === 'announcement')?.blockNumber;
    const hash = await api.rpc.chain.getFinalizedHead();
    const [at, header] = await Promise.all([api.at(hash), api.rpc.chain.getHeader(hash)]);
    const raw = await at.query.proxy.announcements(e.signer);
    const parsed = z
        .tuple([
            z.array(
                z.object({
                    real: gammaAddressSchema,
                    callHash: gammaHashSchema,
                    height: z.number().int().nonnegative(),
                })
            ),
            z.unknown(),
        ])
        .safeParse(raw.toJSON());
    if (!parsed.success) throw toDataError(parsed.error, 'Gamma announcement');
    const announcement = parsed.data[0].find(
        row =>
            row.real === e.effectiveAccount &&
            row.callHash === receipt.callHash &&
            generation !== undefined &&
            BigInt(row.height) === BigInt(generation)
    );
    return { announcement, block: header.number.toBigInt() };
}

async function refreshGammaAnnouncement(api: ApiPromise, receipt: GammaReceipt) {
    const { announcement } = await readGammaAnnouncement(api, receipt);
    receipt.announcementState = announcement ? 'present' : 'missing';
    receipt.status = announcement ? 'announced' : 'unknown';
}

/** Read only. Missing HTTP data is a hint miss, never proof of failure. */
export async function recoverGammaReceipt(
    api: ApiPromise,
    receipt: GammaReceipt,
    storage: GammaReceiptStore = localStorage
): Promise<GammaReceipt> {
    if (api.genesisHash.toHex() !== receipt.execution.genesisHash)
        throw new Error('Gamma receipt belongs to another network.');
    const stage =
        receipt.stages.find(row => row.stage === 'execution') ??
        receipt.stages.find(row => row.stage === 'mevInner') ??
        receipt.stages.find(row => row.stage === 'transaction') ??
        receipt.stages.find(row => row.stage === 'announcement');
    if (!stage) return receipt;
    const finish = async () => {
        if (stage.stage === 'announcement' && receipt.status === 'announced')
            await refreshGammaAnnouncement(api, receipt);
        saveGammaReceipt(receipt, storage);
        return receipt;
    };
    try {
        // A previously verified announcement outlives the announcing extrinsic's era.
        if (
            stage.stage === 'announcement' &&
            stage.blockNumber &&
            stage.events?.some(
                event =>
                    event.section === 'proxy' &&
                    event.method === 'Announced' &&
                    address(event.fields.real, receipt.execution.effectiveAccount) &&
                    address(event.fields.proxy, receipt.execution.signer) &&
                    event.fields.callhash === receipt.callHash
            )
        ) {
            await refreshGammaAnnouncement(api, receipt);
            saveGammaReceipt(receipt, storage);
            return receipt;
        }
        const finalizedHash = await api.rpc.chain.getFinalizedHead();
        const finalized = (await api.rpc.chain.getHeader(finalizedHash)).number.toBigInt();
        try {
            if (
                stage.blockHash &&
                (await inspectFinalizedBlock(api, receipt, stage, stage.blockHash, finalized))
            ) {
                return await finish();
            }
        } catch {
            /* A saved noncanonical/pruned location is only a hint. */
        }
        try {
            const hint = z
                .object({ block_number: z.number().int().nonnegative() })
                .parse(await fetchExtrinsicByHash(stage.hash));
            const hash = (await api.rpc.chain.getBlockHash(hint.block_number)).toHex();
            if (await inspectFinalizedBlock(api, receipt, stage, hash, finalized)) {
                return await finish();
            }
        } catch {
            /* Indexer lag or a different configured network: verify the stored range. */
        }
        const through = BigInt(stage.recoveryThrough);
        for (
            let height = BigInt(stage.recoveryFrom);
            height <= through && height <= finalized;
            height++
        ) {
            const hash = (await api.rpc.chain.getBlockHash(height.toString())).toHex();
            if (await inspectFinalizedBlock(api, receipt, stage, hash, finalized)) {
                return await finish();
            }
        }
        receipt.status = finalized >= through ? 'expired' : 'pending';
    } catch {
        receipt.status = 'unknown';
    }
    saveGammaReceipt(receipt, storage);
    return receipt;
}
