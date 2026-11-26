import type { ApiPromise } from '@polkadot/api';
import type { ApiDecoration, SubmittableExtrinsic } from '@polkadot/api/types';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import {
    GAMMA_U64_MAX,
    minimumGammaOut,
    normalizeGammaAddress,
    requireGammaU64,
} from '@/lib/gamma-amounts';
import {
    checkGammaProxyPermission,
    checkGammaRouteCapability,
    checkGammaServiceAuthority,
    checkGammaSubnetEnable,
    readGammaDepositCount,
    readGammaHotkeyOwner,
    readGammaMintFlags,
    readGammaService,
    readGammaStakeAvailable,
    readGammaTaoAvailable,
} from '@/lib/gamma-chain';
import {
    GAMMA_QUERY_KEY,
    gammaDepositQuery,
    gammaQuoteQuery,
    type GammaDeposit,
    type GammaQuote,
} from '@/lib/gamma-client';
import {
    buildGammaCall,
    isGammaReviewCurrent,
    createGammaFormKey,
    gammaCapAmount,
    normalizeGammaExecution,
    normalizeGammaIntent,
    type GammaCall,
    type GammaDepositTerms,
    type GammaExecution,
    type GammaIntent,
    type GammaMintIntent,
} from '@/lib/gamma-operations';
import { callWithTimeout } from '@/lib/request-timeout';

type State = ApiDecoration<'promise'>;

const ZERO = BigInt(0);
const MAX_DEPOSITS_PER_SUBNET = 64;
const GAMMA_CHAIN_SOURCE = 'Gamma eligibility';

type GammaMintReview = {
    kind: 'mint';
    deposit: GammaDeposit | null;
    terms: GammaDepositTerms;
    quote: GammaQuote;
    maxTaoDebitRao: bigint;
    sourceStakeAvailable: bigint | null;
    /** SCALE None cannot assert that a raced deposit still has no cap. */
    existingCapUnguarded: boolean;
};

type GammaMoveReview = {
    kind: 'move';
    origin: GammaDeposit;
    destination: GammaDeposit | null;
    destinationTerms: GammaDepositTerms;
    estimatedAmount: bigint;
    estimatedOriginCloses: boolean;
};

type GammaReviewDetails =
    | GammaMintReview
    | GammaMoveReview
    | { kind: 'deposit'; deposit: GammaDeposit }
    | { kind: 'admin' }
    | { kind: 'service'; previous: Awaited<ReturnType<typeof readGammaService>> };

export type GammaReview = {
    formKey: string;
    execution: GammaExecution;
    intent: GammaIntent;
    call: GammaCall;
    tx: SubmittableExtrinsic<'promise'>;
    snapshot: { genesisHash: string; blockHash: string; blockNumber: bigint };
    runtime: { specVersion: number; transactionVersion: number };
    details: GammaReviewDetails;
    taoAvailableByPayer: ReadonlyMap<string, bigint>;
};

export type GammaFundingRequirement = { payer: string; amountRao: bigint };

function depositTerms(deposit: GammaDeposit): GammaDepositTerms {
    return {
        spender: deposit.spender,
        dailySpendCap: deposit.daily_spend_cap === null ? null : BigInt(deposit.daily_spend_cap),
    };
}

function requireOwnedDeposit(deposit: GammaDeposit | null, coldkey: string): GammaDeposit {
    if (!deposit) throw new Error('This Gamma deposit does not exist.');
    if (deposit.coldkey !== coldkey)
        throw new Error('This Gamma deposit belongs to another account.');
    return deposit;
}

async function ensureVacantSlotAccess(
    at: State,
    netuid: number,
    hotkey: string,
    coldkey: string,
    closesOrigin = false
) {
    const [stakingOwner, count] = await Promise.all([
        readGammaHotkeyOwner(at, hotkey),
        readGammaDepositCount(at, netuid, coldkey),
    ]);
    if (stakingOwner !== null && stakingOwner !== coldkey) {
        throw new Error('This hotkey is associated with another account.');
    }
    if (!closesOrigin && count >= MAX_DEPOSITS_PER_SUBNET) {
        throw new Error('This account has reached the Gamma deposit limit for this subnet.');
    }
}

function mintTerms(intent: GammaMintIntent, deposit: GammaDeposit | null): GammaDepositTerms {
    const { terms } = intent;
    if (deposit && terms.kind === 'existing') {
        const current = depositTerms(deposit);
        if (current.spender === terms.spender && current.dailySpendCap === terms.dailySpendCap) {
            return current;
        }
    }
    if (!deposit && terms.kind === 'new') {
        return { spender: terms.spender, dailySpendCap: gammaCapAmount(terms.cap) };
    }
    throw new Error('The deposit or its spending terms changed. Review them again.');
}

async function prepareMint(
    at: State,
    client: QueryClient,
    snapshot: GammaReview['snapshot'],
    intent: GammaMintIntent,
    deposit: GammaDeposit | null,
    coldkey: string
): Promise<{ call: GammaCall; details: GammaMintReview }> {
    const { netuid, hotkey, amount, source, slippageBps } = intent;
    if (deposit) requireOwnedDeposit(deposit, coldkey);
    const terms = mintTerms(intent, deposit);
    const [flags, stakeAvailable] = await callWithTimeout(
        () =>
            Promise.all([
                readGammaMintFlags(at, netuid, snapshot.blockNumber),
                source === 'stake'
                    ? readGammaStakeAvailable(at, coldkey, intent.sourceStakeHotkey, netuid)
                    : Promise.resolve(null),
                deposit ? Promise.resolve() : ensureVacantSlotAccess(at, netuid, hotkey, coldkey),
            ]),
        { source: GAMMA_CHAIN_SOURCE }
    );
    if (!flags.gammaEnabled) throw new Error('Gamma minting is disabled on this network.');
    if (!flags.subnetGammaEnabled || !flags.subtoken) {
        throw new Error('Gamma minting is unavailable on this subnet.');
    }
    if (!flags.oracleFresh) throw new Error('The price feed is temporarily unavailable.');
    if (
        source === 'stake' &&
        (netuid === 0 || stakeAvailable === null || amount > stakeAvailable)
    ) {
        throw new Error('This position does not have enough unlocked alpha to mint Gamma.');
    }

    // The simulation determines price/liquidity and output. It has no
    // knowledge of the account, existing terms, spendable stake or fees.
    const quote = await client.fetchQuery(
        gammaQuoteQuery(snapshot, {
            account: coldkey,
            netuid,
            depositHotkey: hotkey,
            source,
            sourceStakeHotkey: intent.source === 'stake' ? intent.sourceStakeHotkey : undefined,
            amount,
        })
    );
    if (BigInt(quote.snapshot.block_number) !== snapshot.blockNumber) {
        throw new Error('The Gamma quote does not match the finalized block.');
    }
    const gammaOut = BigInt(quote.gamma_out);
    if (deposit && BigInt(deposit.balance) + gammaOut > GAMMA_U64_MAX) {
        throw new Error('This Mint may exceed the deposit’s maximum balance.');
    }
    const call = {
        kind: 'mint' as const,
        netuid,
        hotkey,
        amount,
        minGammaOut: minimumGammaOut(gammaOut, slippageBps),
        ...terms,
    };
    return {
        call:
            source === 'tao'
                ? { ...call, source }
                : { ...call, source, sourceStakeHotkey: intent.sourceStakeHotkey },
        details: {
            kind: 'mint',
            deposit,
            terms,
            quote,
            maxTaoDebitRao: source === 'tao' ? amount : ZERO,
            sourceStakeAvailable: stakeAvailable,
            existingCapUnguarded: deposit !== null && terms.dailySpendCap === null,
        },
    };
}

async function prepareCall(
    at: State,
    client: QueryClient,
    snapshot: GammaReview['snapshot'],
    execution: GammaExecution,
    intent: GammaIntent
): Promise<{ call: GammaCall; details: GammaReviewDetails }> {
    const { netuid } = intent;
    const { effectiveAccount } = execution;
    const subnetExists = await callWithTimeout(
        () => at.query.subtensorModule.networksAdded(netuid),
        { source: GAMMA_CHAIN_SOURCE }
    );
    if (!z.boolean().parse(subnetExists.toJSON())) throw new Error('This subnet does not exist.');

    if (intent.kind === 'setEnabled') {
        await callWithTimeout(
            () => checkGammaSubnetEnable(at, netuid, effectiveAccount, snapshot.blockNumber),
            { source: GAMMA_CHAIN_SOURCE }
        );
        return { call: intent, details: { kind: 'admin' } };
    }
    if (
        intent.kind === 'publishService' ||
        intent.kind === 'updateService' ||
        intent.kind === 'removeService'
    ) {
        const { hotkey, kind } = intent;
        const [previous] = await callWithTimeout(
            () =>
                Promise.all([
                    readGammaService(at, netuid, hotkey),
                    checkGammaServiceAuthority(
                        at,
                        netuid,
                        hotkey,
                        effectiveAccount,
                        kind === 'removeService'
                    ),
                ]),
            { source: GAMMA_CHAIN_SOURCE }
        );
        if ((kind === 'publishService') !== (previous === null)) {
            throw new Error('This service changed. Review the current service before continuing.');
        }
        const details = { kind: 'service' as const, previous };
        if (kind === 'removeService') {
            if (!previous) throw new Error('This service no longer exists.');
            return { call: { ...intent, spender: previous.spender }, details };
        }
        return { call: intent, details };
    }

    const slot = await client.fetchQuery(gammaDepositQuery(snapshot, netuid, intent.hotkey));
    if (BigInt(slot.snapshot.block_number) !== snapshot.blockNumber) {
        throw new Error('The Gamma deposit does not match the finalized block.');
    }
    const { deposit } = slot;
    if (intent.kind === 'mint')
        return prepareMint(at, client, snapshot, intent, deposit, effectiveAccount);
    if (intent.kind === 'spend') {
        if (!deposit || deposit.spender !== effectiveAccount) {
            throw new Error('Only this deposit’s named spender can spend its Gamma.');
        }
        if (intent.amount > BigInt(deposit.spendable)) {
            throw new Error('The amount exceeds the Gamma this deposit can spend now.');
        }
        return { call: intent, details: { kind: 'deposit', deposit } };
    }
    const origin = requireOwnedDeposit(deposit, effectiveAccount);
    if (intent.kind === 'move') {
        if (intent.hotkey === intent.destinationHotkey) {
            throw new Error('Choose a different destination hotkey.');
        }
        const balance = BigInt(origin.balance);
        if (balance === ZERO) throw new Error('This deposit has no Gamma to move.');
        const amount = intent.amount < balance ? intent.amount : balance;
        const destinationSlot = await client.fetchQuery(
            gammaDepositQuery(snapshot, netuid, intent.destinationHotkey)
        );
        if (BigInt(destinationSlot.snapshot.block_number) !== snapshot.blockNumber) {
            throw new Error('The Gamma destination does not match the finalized block.');
        }
        const { deposit: destination } = destinationSlot;
        if (destination) {
            requireOwnedDeposit(destination, effectiveAccount);
            if (BigInt(destination.balance) + amount > GAMMA_U64_MAX) {
                throw new Error('This Move may exceed the destination’s maximum balance.');
            }
        } else {
            await callWithTimeout(
                () =>
                    ensureVacantSlotAccess(
                        at,
                        netuid,
                        intent.destinationHotkey,
                        effectiveAccount,
                        amount === balance
                    ),
                { source: GAMMA_CHAIN_SOURCE }
            );
        }
        return {
            call: intent,
            details: {
                kind: 'move',
                origin,
                destination,
                destinationTerms: depositTerms(destination ?? origin),
                estimatedAmount: amount,
                estimatedOriginCloses: amount === balance,
            },
        };
    }
    if (intent.kind === 'close' && BigInt(origin.balance) !== ZERO) {
        throw new Error('Only an empty Gamma deposit can be closed.');
    }
    return { call: intent, details: { kind: 'deposit', deposit: origin } };
}

/**
 * Bind all reads to a finalized block on the same chain that will build the
 * wallet call. The read API must agree with that genesis and block hash.
 */
export async function prepareGammaReview(
    api: ApiPromise,
    client: QueryClient,
    draftExecution: GammaExecution,
    draftIntent: GammaIntent
): Promise<GammaReview> {
    const execution = normalizeGammaExecution(draftExecution);
    const intent = normalizeGammaIntent(draftIntent);
    const formKey = createGammaFormKey(execution, intent);
    if (api.genesisHash.toHex().toLowerCase() !== execution.genesisHash) {
        throw new Error('The connected network changed.');
    }
    const { snapshot, at, runtime } = await callWithTimeout(
        async () => {
            const hash = await api.rpc.chain.getFinalizedHead();
            const [header, state, version] = await Promise.all([
                api.rpc.chain.getHeader(hash),
                api.at(hash),
                api.rpc.state.getRuntimeVersion(hash),
            ]);
            return {
                snapshot: {
                    genesisHash: execution.genesisHash,
                    blockHash: hash.toHex(),
                    blockNumber: header.number.toBigInt(),
                },
                runtime: {
                    specVersion: version.specVersion.toNumber(),
                    transactionVersion: version.transactionVersion.toNumber(),
                },
                at: state,
            };
        },
        { source: 'Gamma finalized state' }
    );

    const payers = [...new Set([execution.effectiveAccount, execution.signer])];
    const [prepared, balances] = await Promise.all([
        prepareCall(at, client, snapshot, execution, intent),
        callWithTimeout(() => Promise.all(payers.map(payer => readGammaTaoAvailable(at, payer))), {
            source: 'Gamma funding balances',
        }),
        callWithTimeout(() => checkGammaRouteCapability(api, at, execution), {
            source: 'Gamma route',
        }),
    ]);
    const tx = buildGammaCall(api, prepared.call);
    await callWithTimeout(() => checkGammaProxyPermission(at, execution, tx), {
        source: 'Gamma proxy grant',
    });
    if (
        api.runtimeVersion.specVersion.toNumber() !== runtime.specVersion ||
        api.runtimeVersion.transactionVersion.toNumber() !== runtime.transactionVersion
    ) {
        throw new Error('The network runtime changed. Review the operation again.');
    }
    const review: GammaReview = {
        ...prepared,
        execution,
        intent,
        formKey,
        tx,
        snapshot,
        runtime,
        taoAvailableByPayer: new Map(payers.map((payer, i) => [payer, balances[i]])),
    };
    checkGammaFunding(review);
    return review;
}

export function gammaReviewQuery(
    api: ApiPromise,
    client: QueryClient,
    execution: GammaExecution,
    intent: GammaIntent
) {
    const normalized = normalizeGammaExecution(execution);
    const draft = normalizeGammaIntent(intent);
    return queryOptions({
        queryKey: [
            GAMMA_QUERY_KEY,
            normalized.genesisHash,
            'review',
            createGammaFormKey(normalized, draft),
        ],
        queryFn: () => prepareGammaReview(api, client, normalized, draft),
    });
}

/**
 * Add route-stage protocol fees and required reservations to the payer who
 * actually needs them. The reviewed relay transfer is already included here.
 */
export function checkGammaFunding(
    review: Pick<GammaReview, 'execution' | 'details' | 'taoAvailableByPayer'>,
    feesAndReservations: readonly GammaFundingRequirement[] = []
): void {
    const { execution, details, taoAvailableByPayer } = review;
    const required = new Map<string, bigint>();
    const add = (address: string, amount: bigint) => {
        const payer = normalizeGammaAddress(address);
        required.set(payer, (required.get(payer) ?? ZERO) + requireGammaU64(amount));
    };
    if (details.kind === 'mint') add(execution.effectiveAccount, details.maxTaoDebitRao);
    if (execution.route === 'relay') add(execution.signer, execution.relay.amountRao);
    for (const { payer, amountRao } of feesAndReservations) add(payer, amountRao);
    for (const [payer, amount] of required) {
        const available = taoAvailableByPayer.get(payer);
        if (available === undefined || available < amount) {
            throw new Error(`The paying account ${payer} does not have enough available TAO.`);
        }
    }
}

function sameTerms(left: GammaDepositTerms, right: GammaDepositTerms): boolean {
    return left.spender === right.spender && left.dailySpendCap === right.dailySpendCap;
}

/** Revalidate the reviewed call against fresh successful preflight before signing it. */
export function checkGammaReviewStillValid(
    reviewed: GammaReview,
    fresh: GammaReview,
    feesAndReservations: readonly GammaFundingRequirement[] = []
): void {
    const changed = () => new Error('Gamma details changed. Review the operation again.');
    if (
        !isGammaReviewCurrent(reviewed, fresh.execution, fresh.intent) ||
        reviewed.snapshot.genesisHash !== fresh.snapshot.genesisHash ||
        fresh.snapshot.blockNumber < reviewed.snapshot.blockNumber ||
        reviewed.runtime.specVersion !== fresh.runtime.specVersion ||
        reviewed.runtime.transactionVersion !== fresh.runtime.transactionVersion ||
        reviewed.tx.method.callIndex.toString() !== fresh.tx.method.callIndex.toString()
    ) {
        throw changed();
    }

    const before = reviewed.details;
    const after = fresh.details;
    if (before.kind === 'mint' && after.kind === 'mint' && reviewed.call.kind === 'mint') {
        if (
            (before.deposit === null) !== (after.deposit === null) ||
            !sameTerms(before.terms, after.terms) ||
            BigInt(after.quote.gamma_out) < reviewed.call.minGammaOut
        ) {
            throw changed();
        }
    } else if (before.kind === 'move' && after.kind === 'move') {
        if (
            (before.destination === null) !== (after.destination === null) ||
            !sameTerms(before.destinationTerms, after.destinationTerms) ||
            before.estimatedOriginCloses !== after.estimatedOriginCloses
        ) {
            throw changed();
        }
    } else if (before.kind === 'deposit' && after.kind === 'deposit') {
        if (
            before.deposit.coldkey !== after.deposit.coldkey ||
            !sameTerms(depositTerms(before.deposit), depositTerms(after.deposit))
        ) {
            throw changed();
        }
    } else if (before.kind === 'service' && after.kind === 'service') {
        if (
            before.previous?.spender !== after.previous?.spender ||
            before.previous?.urlHex !== after.previous?.urlHex
        ) {
            throw changed();
        }
    } else if (before.kind !== 'admin' || after.kind !== 'admin') {
        throw changed();
    }
    checkGammaFunding(fresh, feesAndReservations);
}
