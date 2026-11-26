import type { ApiPromise } from '@polkadot/api';
import type { SubmittableExtrinsic } from '@polkadot/api/types';
import { u8aToHex } from '@polkadot/util';

import { createFormStateKey, shouldApplyFormRequest } from '@/lib/form-state-key';
import {
    gammaHashSchema,
    gammaNetuidSchema,
    MIN_GAMMA_OUT,
    normalizeGammaAddress,
    requireGammaU64,
} from '@/lib/gamma-amounts';

export type GammaCapChoice =
    | { kind: 'finite'; amount: bigint }
    | { kind: 'paused' }
    | { kind: 'uncapped' };

export type GammaDepositTerms = { spender: string; dailySpendCap: bigint | null };

type GammaSlot = { netuid: number; hotkey: string };
type GammaMintFunding = { source: 'tao' } | { source: 'stake'; sourceStakeHotkey: string };

export type GammaMintIntent = GammaSlot &
    GammaMintFunding & {
        kind: 'mint';
        amount: bigint;
        slippageBps: number;
        terms:
            | { kind: 'new'; spender: string; cap: GammaCapChoice }
            | ({ kind: 'existing' } & GammaDepositTerms);
    };

export type GammaIntent =
    | GammaMintIntent
    | (GammaSlot & { kind: 'setSpender'; spender: string })
    | (GammaSlot & { kind: 'setCap'; cap: GammaCapChoice })
    | (GammaSlot & { kind: 'move'; destinationHotkey: string; amount: bigint })
    | (GammaSlot & { kind: 'close' })
    | (GammaSlot & { kind: 'spend'; amount: bigint; reference: string })
    | { kind: 'setEnabled'; netuid: number; enabled: boolean }
    | (GammaSlot & { kind: 'publishService' | 'updateService'; url: string; spender: string })
    | (GammaSlot & { kind: 'removeService' });

export type GammaProxyGrant = { proxyType: string; delay: number };
export type GammaExecution = {
    genesisHash: string;
    effectiveAccount: string;
    signer: string;
    proxy: GammaProxyGrant | null;
} & (
    | { route: 'plain' | 'mev' }
    // Relay always includes MEV Shield. Relay-only is not a supported route.
    | { route: 'relay'; relay: { recipient: string; amountRao: bigint } }
);

export type GammaCall =
    | (GammaSlot &
          GammaMintFunding &
          GammaDepositTerms & {
              kind: 'mint';
              amount: bigint;
              minGammaOut: bigint;
          })
    | (GammaSlot & { kind: 'removeService'; spender: string })
    | Exclude<GammaIntent, GammaMintIntent | { kind: 'removeService' }>;

export function gammaCapAmount(cap: GammaCapChoice): bigint | null {
    switch (cap.kind) {
        case 'uncapped':
            return null;
        case 'paused':
            return BigInt(0);
        case 'finite':
            return requireGammaU64(cap.amount, BigInt(1));
    }
}

export function newGammaSpendReference(): string {
    return u8aToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

const MAX_SERVICE_URL_BYTES = 256;

export function gammaServiceHref(input: string | null): string | null {
    if (!input) return null;
    try {
        const url = new URL(input);
        if (
            (url.protocol === 'https:' || url.protocol === 'http:') &&
            !url.username &&
            !url.password
        ) {
            return url.href;
        }
    } catch {
        // The service URL is untrusted on-chain text.
    }
    return null;
}

function serviceUrlBytes(input: string): Uint8Array {
    const bytes = new TextEncoder().encode(input);
    if (!gammaServiceHref(input) || bytes.length > MAX_SERVICE_URL_BYTES) {
        throw new Error('Enter an HTTP or HTTPS URL up to 256 bytes, without credentials.');
    }
    return bytes;
}

export function normalizeGammaExecution(execution: GammaExecution): GammaExecution {
    const normalized = {
        genesisHash: gammaHashSchema.parse(execution.genesisHash).toLowerCase(),
        effectiveAccount: normalizeGammaAddress(execution.effectiveAccount),
        signer: normalizeGammaAddress(execution.signer),
        proxy: execution.proxy && {
            proxyType: execution.proxy.proxyType,
            delay: execution.proxy.delay,
        },
    };
    if (normalized.proxy) {
        const { proxyType, delay } = normalized.proxy;
        if (!proxyType || !Number.isInteger(delay) || delay < 0 || delay > 0xffffffff) {
            throw new Error('Select an on-chain proxy grant.');
        }
        if (delay > 0 && execution.route !== 'plain') {
            throw new Error('A delayed proxy requires a plain announcement and execution.');
        }
    } else if (normalized.effectiveAccount !== normalized.signer) {
        throw new Error('Select a signer authorized for this account.');
    }
    return execution.route === 'relay'
        ? {
              ...normalized,
              route: 'relay',
              relay: {
                  recipient: normalizeGammaAddress(execution.relay.recipient),
                  amountRao: requireGammaU64(execution.relay.amountRao, BigInt(1)),
              },
          }
        : { ...normalized, route: execution.route };
}

export function normalizeGammaIntent(intent: GammaIntent): GammaIntent {
    gammaNetuidSchema.parse(intent.netuid);
    if (intent.kind === 'setEnabled') return { ...intent };
    const hotkey = normalizeGammaAddress(intent.hotkey);
    switch (intent.kind) {
        case 'mint': {
            requireGammaU64(intent.amount, BigInt(1));
            const terms = {
                ...intent.terms,
                spender: normalizeGammaAddress(intent.terms.spender),
            };
            if (terms.kind === 'new') {
                gammaCapAmount(terms.cap);
                terms.cap = { ...terms.cap };
            } else if (terms.dailySpendCap !== null) requireGammaU64(terms.dailySpendCap);
            return intent.source === 'stake'
                ? {
                      ...intent,
                      hotkey,
                      terms,
                      sourceStakeHotkey: normalizeGammaAddress(intent.sourceStakeHotkey),
                  }
                : { ...intent, hotkey, terms };
        }
        case 'setSpender':
            return { ...intent, hotkey, spender: normalizeGammaAddress(intent.spender) };
        case 'publishService':
        case 'updateService':
            serviceUrlBytes(intent.url);
            return { ...intent, hotkey, spender: normalizeGammaAddress(intent.spender) };
        case 'setCap':
            gammaCapAmount(intent.cap);
            return { ...intent, hotkey, cap: { ...intent.cap } };
        case 'move':
            return {
                ...intent,
                hotkey,
                destinationHotkey: normalizeGammaAddress(intent.destinationHotkey),
                amount: requireGammaU64(intent.amount, BigInt(1)),
            };
        case 'spend':
            return {
                ...intent,
                hotkey,
                amount: requireGammaU64(intent.amount, BigInt(1)),
                reference: gammaHashSchema.parse(intent.reference).toLowerCase(),
            };
        case 'removeService':
        case 'close':
            return { ...intent, hotkey };
    }
}

function keyTerms(terms: GammaMintIntent['terms']) {
    return [
        terms.kind,
        terms.spender,
        terms.kind === 'new'
            ? (gammaCapAmount(terms.cap)?.toString() ?? null)
            : (terms.dailySpendCap?.toString() ?? null),
    ];
}

function keyIntent(intent: GammaIntent): readonly unknown[] {
    switch (intent.kind) {
        case 'mint':
            return [
                intent.kind,
                intent.hotkey,
                intent.source,
                intent.source === 'stake' ? intent.sourceStakeHotkey : null,
                intent.amount.toString(),
                intent.slippageBps,
                ...keyTerms(intent.terms),
            ];
        case 'move':
            return [intent.kind, intent.hotkey, intent.destinationHotkey, intent.amount.toString()];
        case 'spend':
            return [intent.kind, intent.hotkey, intent.amount.toString(), intent.reference];
        case 'setSpender':
            return [intent.kind, intent.hotkey, intent.spender];
        case 'publishService':
        case 'updateService':
            return [intent.kind, intent.hotkey, intent.url, intent.spender];
        case 'setCap':
            return [intent.kind, intent.hotkey, gammaCapAmount(intent.cap)?.toString() ?? null];
        case 'setEnabled':
            return [intent.kind, intent.enabled];
        case 'removeService':
        case 'close':
            return [intent.kind, intent.hotkey];
    }
}

export function createGammaFormKey(execution: GammaExecution, intent: GammaIntent): string {
    const exec = normalizeGammaExecution(execution);
    const draft = normalizeGammaIntent(intent);
    return createFormStateKey(
        exec.effectiveAccount,
        draft.netuid,
        JSON.stringify([
            exec.genesisHash,
            exec.signer,
            exec.route,
            exec.proxy?.proxyType,
            exec.proxy?.delay,
            exec.route === 'relay' ? [exec.relay.recipient, exec.relay.amountRao.toString()] : null,
            keyIntent(draft),
        ])
    );
}

export function isGammaReviewCurrent(
    review: { formKey: string },
    execution: GammaExecution,
    intent: GammaIntent,
    cancelled = false
): boolean {
    try {
        return shouldApplyFormRequest(
            review.formKey,
            createGammaFormKey(execution, intent),
            cancelled
        );
    } catch {
        return false;
    }
}

/** Builds the metadata-decorated business call. The existing wallet flow supplies its wrapper. */
export function buildGammaCall(
    api: Pick<ApiPromise, 'tx'>,
    call: GammaCall
): SubmittableExtrinsic<'promise'> {
    const netuid = gammaNetuidSchema.parse(call.netuid);
    if (call.kind === 'setEnabled') {
        return api.tx.adminUtils.sudoSetSubnetGammaEnabled(netuid, call.enabled);
    }
    const hotkey = normalizeGammaAddress(call.hotkey);
    const tx = api.tx.subtensorModule;
    switch (call.kind) {
        case 'mint': {
            const amount = requireGammaU64(call.amount, BigInt(1)).toString();
            const min = requireGammaU64(call.minGammaOut, MIN_GAMMA_OUT).toString();
            const spender = normalizeGammaAddress(call.spender);
            const cap =
                call.dailySpendCap === null ? null : requireGammaU64(call.dailySpendCap).toString();
            return call.source === 'tao'
                ? tx.mintGamma(hotkey, netuid, amount, min, spender, cap)
                : tx.mintGammaWithStake(
                      normalizeGammaAddress(call.sourceStakeHotkey),
                      hotkey,
                      netuid,
                      amount,
                      min,
                      spender,
                      cap
                  );
        }
        case 'setSpender':
            return tx.setGammaDepositSpender(hotkey, netuid, normalizeGammaAddress(call.spender));
        case 'setCap':
            return tx.setGammaDepositDailySpendCap(
                hotkey,
                netuid,
                gammaCapAmount(call.cap)?.toString() ?? null
            );
        case 'move':
            return tx.moveGamma(
                hotkey,
                normalizeGammaAddress(call.destinationHotkey),
                netuid,
                requireGammaU64(call.amount, BigInt(1)).toString()
            );
        case 'close':
            return tx.closeGammaDeposit(hotkey, netuid);
        case 'spend':
            return tx.spendGamma(netuid, [
                [
                    hotkey,
                    requireGammaU64(call.amount, BigInt(1)).toString(),
                    gammaHashSchema.parse(call.reference),
                ],
            ]);
        case 'publishService':
        case 'updateService':
            return tx.setService(
                netuid,
                hotkey,
                u8aToHex(serviceUrlBytes(call.url)),
                normalizeGammaAddress(call.spender)
            );
        case 'removeService':
            return tx.setService(netuid, hotkey, '0x', normalizeGammaAddress(call.spender));
    }
}
