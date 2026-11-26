'use client';

import type { WalletAccount } from '@/types/wallet';
import type { BasketFund, BlockDetailedInfo, Extrinsic } from '@/types';
import { getSigner } from './wallet-utils';
import { fixedToFloat, u64ToFloat } from './data-utils';
import { ApiPromise, WsProvider, SubmittableResult } from '@polkadot/api';
import type { Signer, SignerPayloadJSON } from '@polkadot/types/types';
import { GenericMultiAddress } from '@polkadot/types/generic';
import type { RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import type { ISubmittableResult } from '@polkadot/types/types';
import { env } from '@/lib/env';
import { DEFAULT_RPC_ENDPOINT } from '@/lib/constants';
import { SubmittableExtrinsic } from '@polkadot/api/types';
import { LiquidityPosition } from '@/components/liquidity/SubnetLiquidity';
import { HexString } from '@polkadot/util/types';
import { saveAnnouncement } from './proxy-announcement-storage';
import { getMevShieldCipherText, getMevShieldPayload } from './mev-shield';
import { compactAddLength, stringToU8a, u8aCmp, u8aToHex } from '@polkadot/util';
import { decodeAddress } from '@polkadot/util-crypto';
import {
    decodeColdkeyIdentity,
    decodeIdentity,
    validateColdkeyIdentityFields,
    validateSubnetIdentityFields,
    type ColdkeyIdentityFields,
    type SubnetIdentityFields,
} from './subnet-identity/identity-fields';
import {
    submitViaRelay,
    relayConfigQuery,
    requireRelayPayment,
    RELAY_CONFIG_SOURCE,
} from './relay-client';
import { useQuery, UseQueryResult } from '@tanstack/react-query';
import { callWithTimeout } from './request-timeout';
import { queryClient } from './query-client';
import { dataErrorMessage, logDataError } from './data-error';

// Constants
export const RAO_PER_TAO = 1_000_000_000; // 1 TAO = 10^9 RAO (Bittensor's smallest unit)
const PLATFORM_FEE_BPS = 5;
const PLATFORM_FEE_RECIPIENT = '5EuVfZ9jn3Wgk6xmctp9TonJ9x7RctLkoJ678uWDLUYW1wsC'; // Fixed address for receiving platform fees

export const useTaoappValidatorAddress = (): UseQueryResult<string, Error> => {
    return useQuery({
        queryKey: ['taoapp-validator'],
        queryFn: async () => {
            const response = await fetch('/api/beta/company/validator');
            if (!response.ok) {
                throw new Error('Failed to fetch TAO.app validator address');
            }
            return response.json();
        },
        staleTime: 1000 * 60 * 60 * 24, // 24 hours
    });
};

export const ARCHIVE_ENDPOINT = 'wss://archive.sub.latent.to:443';

const SIGN_REQUEST_TIMEOUT_MS = 60_000;
const TX_CONFIRM_TIMEOUT_MS = 100_000; // 100s: era 8 blocks × 12s/block = 96s + buffer
/**
 * Mortality window (blocks) for signed extrinsics. 8 blocks is ~96 s on
 * mainnet. A fast-block localnet (several blocks per second) expires that
 * window before a wallet popup can be approved, and Substrate then reports
 * the expired era as "bad signature"; set NEXT_PUBLIC_TX_ERA_BLOCKS there.
 */
const TX_ERA_BLOCKS = parseEraBlocks(env('NEXT_PUBLIC_TX_ERA_BLOCKS'));

function parseEraBlocks(value: string | undefined): number {
    const parsed = Number.parseInt(value ?? '', 10);
    if (!Number.isFinite(parsed) || parsed < 4 || parsed > 65536) return 8;
    return parsed;
}
const FINALIZATION_TIMEOUT_MS = 180_000; // finality normally lags inclusion by 2-3 blocks (~24-36s)
const INNER_TX_SCAN_BLOCKS = 3;

// Status type
// 'inBlock' means included in a block but not yet finalized — it is NOT final
// success. 'finalized' is the only terminal success status.
export type TransactionStatus =
    | 'idle'
    | 'preparing'
    | 'signing'
    | 'broadcasting'
    | 'announcing'
    | 'announced'
    | 'delay'
    | 'inBlock'
    | 'finalized'
    | 'error'
    // MEV Shield specific statuses (2-step: sign original + sign encrypted wrapper)
    | 'mev_signing_original'
    | 'mev_encrypting'
    | 'mev_signing_encrypted'
    // Relay-specific statuses (single-step: sign once, relay handles submission)
    | 'relay_preparing'
    | 'relay_submitting'
    | 'relay_verifying';

// Types
export interface SubtensorTxOptions {
    account: WalletAccount;
    allAccounts?: WalletAccount[];
    mevShield?: boolean;
    useRelay?: boolean;
    onStatusChange?: (status: TransactionStatus, message?: string) => void;
    /** Opt-in durable signing path. Legacy callers retain signAndSend behavior. */
    lifecycle?: SubtensorTxLifecycle;
    gammaReceiptId?: string;
    reviewedRelayPayment?: { dest: string; amount: bigint };
}

export type SubtensorTxStage =
    | 'transaction'
    | 'announcement'
    | 'execution'
    | 'mevInner'
    | 'mevOuter';
export type SubtensorSignedStage = {
    stage: SubtensorTxStage;
    hash: string;
    nonce: string;
    era: string;
    tip: string;
    feeRao: string;
    recoveryFrom: string;
    recoveryThrough: string;
};
export interface SubtensorTxLifecycle {
    beforeSign(stage: SubtensorTxStage): Promise<void>;
    /** A rejected persistence barrier MUST prevent send/relay POST/outer signing. */
    beforeBroadcast(signed: SubtensorSignedStage): Promise<void>;
    onInclusion(stage: SubtensorTxStage, hash: string, blockHash: string): Promise<void>;
    onFinalized(
        stage: SubtensorTxStage,
        hash: string,
        blockHash: string,
        signal: AbortSignal
    ): Promise<void>;
    waitForInnerFinalized(hash: string): Promise<string>;
}

// Transaction operation types
export type SubtensorOperation =
    | 'stake'
    | 'unstake'
    | 'unstake_full_limit'
    | 'transfer'
    | 'batch'
    | 'swap_stake'
    | 'move_stake'
    | 'move_stake_limit'
    | 'swap_stake_limit';

/**
 * Converts TAO to RAO (smallest unit in Bittensor)
 * @param tao Amount in TAO
 * @returns Amount in RAO as integer string without decimals
 */
export function taoToRao(tao: number | string): string {
    const taoNum = typeof tao === 'string' ? parseFloat(tao) : tao;
    const raoValue = Math.floor(taoNum * RAO_PER_TAO); // Use Math.floor to ensure integer
    return raoValue.toString().split('.')[0]; // Remove any decimal part
}

/**
 * Converts RAO to TAO
 * @param rao Amount in RAO
 * @returns Amount in TAO
 */
export function raoToTao(rao: number | string): number {
    const raoNum = typeof rao === 'string' ? parseFloat(rao) : rao;
    return raoNum / RAO_PER_TAO;
}

/**
 * Reads the current on-chain alpha price for a subnet.
 *
 * Throws on failure. A price of 0 is a real market value, so it must never be
 * used to signal "unknown" — financial forms would price against zero.
 *
 * @throws {DataError} - If the price cannot be read
 */
export async function getCurrentPrice(api: ApiPromise, netuid: number): Promise<number> {
    return callWithTimeout(
        async () => {
            const result = await api.call.swapRuntimeApi.currentAlphaPrice(netuid);
            return (result.toJSON() as number) / RAO_PER_TAO;
        },
        { source: `SN${netuid} price` }
    );
}

/**
 * Simulates a swap of alpha for tao
 * @param api Polkadot API instance
 * @param netuid Subnet ID
 * @param alphaAmount Amount of alpha to swap in RAO
 * @returns Promise resolving to the amount of tao received
 */
export async function simSwapAlphaForTao(
    api: ApiPromise,
    netuid: number,
    alphaAmount: number
): Promise<number> {
    try {
        const result = await api.call.swapRuntimeApi.simSwapAlphaForTao(
            netuid,
            Math.round(alphaAmount)
        );
        const resultJson = result.toJSON();
        if (typeof resultJson === 'object' && resultJson !== null && 'taoAmount' in resultJson) {
            return resultJson.taoAmount as number;
        }
        return 0;
    } catch (error: any) {
        console.error('Error simulating swap alpha for tao:', error);
        return 0;
    }
}

export async function simSwapTaoForAlpha(
    api: ApiPromise,
    netuid: number,
    taoAmount: number
): Promise<number> {
    try {
        const result = await api.call.swapRuntimeApi.simSwapTaoForAlpha(
            netuid,
            Math.round(taoAmount)
        );
        const resultJson = result.toJSON();
        if (typeof resultJson === 'object' && resultJson !== null && 'taoAmount' in resultJson) {
            return resultJson.alphaAmount as number;
        }
        return 0;
    } catch (error: any) {
        console.error('Error simulating swap tao for alpha:', error);
        return 0;
    }
}
/**
 * Calculates the platform fee from a given amount based on BPS rate
 * @param amount The total amount to calculate fee from
 * @returns Object containing fee amount and remaining amount
 */
export function calculatePlatformFee(amount: string | number): {
    feeAmount: string;
    remainingAmount: string;
} {
    const amountNum = typeof amount === 'string' ? parseFloat(amount) : amount;
    const feeAmount = amountNum * (PLATFORM_FEE_BPS / 10000); // BPS is in 1/10000
    const remainingAmount = amountNum - feeAmount;

    return {
        feeAmount: feeAmount.toString(),
        remainingAmount: remainingAmount.toString(),
    };
}

async function waitForBlock(
    api: ApiPromise,
    blockNumber: number,
    callback: (currBlockNumber: number) => void,
    timeout: number = 10_000
) {
    return new Promise(async (resolve, reject) => {
        const unsub = await api.rpc.chain
            .subscribeNewHeads(async currHeader => {
                const currBlockNumber = currHeader.number.toNumber();
                callback(currBlockNumber);
                if (currBlockNumber > blockNumber) {
                    resolve(currBlockNumber);
                }
            })
            .catch(error => {
                reject(error);
            });

        setTimeout(() => {
            if (unsub) {
                unsub();
            }
            reject(new Error('Timeout waiting for block'));
        }, timeout);
    });
}

/**
 * Checks whether a block is part of the finalized canonical chain.
 */
async function isBlockFinalized(api: ApiPromise, blockHash: string): Promise<boolean> {
    const [finalizedNumber, header] = await Promise.all([
        getFinalizedBlockNumber(api),
        api.rpc.chain.getHeader(blockHash),
    ]);
    const blockNumber = header.number.toNumber();
    if (finalizedNumber < blockNumber) return false;
    const canonicalHash = await api.rpc.chain.getBlockHash(blockNumber);
    return canonicalHash.toHex() === blockHash;
}

/**
 * Waits until a block is finalized, or the timeout elapses. Resolves true when
 * the block is part of the finalized canonical chain, false otherwise (either
 * finality is lagging badly or the block was reorged away).
 */
async function waitForBlockFinalization(
    api: ApiPromise,
    blockHash: string,
    timeoutMs: number = FINALIZATION_TIMEOUT_MS
): Promise<boolean> {
    let blockNumber: number;
    try {
        const header = await api.rpc.chain.getHeader(blockHash);
        blockNumber = header.number.toNumber();
    } catch {
        return false;
    }

    return new Promise(resolve => {
        let done = false;
        let unsub: (() => void) | null = null;

        const finish = (finalized: boolean) => {
            if (done) return;
            done = true;
            clearTimeout(timeoutId);
            unsub?.();
            resolve(finalized);
        };

        const timeoutId = setTimeout(async () => {
            // Direct check before giving up, in case finalized-head updates
            // were missed (e.g. after a websocket reconnect)
            try {
                finish(await isBlockFinalized(api, blockHash));
            } catch {
                finish(false);
            }
        }, timeoutMs);

        api.rpc.chain
            .subscribeFinalizedHeads(async head => {
                if (done || head.number.toNumber() < blockNumber) return;
                try {
                    const canonicalHash = await api.rpc.chain.getBlockHash(blockNumber);
                    finish(canonicalHash.toHex() === blockHash);
                } catch {
                    // Leave it to the timeout check
                }
            })
            .then(u => {
                unsub = u;
                if (done) u();
            })
            .catch(() => {
                isBlockFinalized(api, blockHash)
                    .then(finish)
                    .catch(() => finish(false));
            });
    });
}

const FINALIZATION_FAILED_MESSAGE =
    'Transaction was included in a block but its finalization could not be confirmed. ' +
    'Check the transaction status before retrying.';

/**
 * Processes errors from Subtensor transactions
 * @param api Polkadot API instance
 * @param dispatchError Error from dispatch
 * @returns Formatted error message
 */
function processDispatchError(api: any, dispatchError: any): string {
    if (dispatchError.isModule) {
        try {
            // Get the error details
            const { section, method, docs } = api.registry.findMetaError(dispatchError.asModule);
            return `${section}.${method}: ${docs.join(' ')}`;
        } catch (err) {
            return `Module error: ${dispatchError.toString()}`;
        }
    } else {
        return dispatchError.toString();
    }
}

interface InnerTxVerifyResult {
    found: boolean;
    success: boolean;
    error?: string;
    /** Hash of the block the inner tx was found in */
    blockHash?: string;
}

/**
 * Inspects the events of an included proxy.proxyAnnounced tx and returns a
 * user-facing error message if the proxied call did not execute successfully,
 * or null when it did.
 */
function findProxyExecutionError(api: ApiPromise, events: any[]): string | null {
    // Check in reverse order to get the last occurrence of the proxy executed event
    let proxyExecutedEvent = null;
    for (const event of [...events].reverse()) {
        if (event.event.index.toHuman() === '0x1000') {
            proxyExecutedEvent = event;
            break;
        }
    }
    if (!proxyExecutedEvent) {
        return 'Proxy executed event not found';
    }

    const eventData = proxyExecutedEvent.event.data as unknown as ProxyEventData;
    if (eventData.result.isErr) {
        const errorMessage = processDispatchError(api, eventData.result.asErr.asModule);
        return `Transaction failed: ${errorMessage}`;
    }
    return null;
}

/**
 * Check if an inner (decrypted) MEV Shield transaction was included in a specific block
 * and whether it succeeded or failed. Follows the same pattern as tx-verification.ts.
 */
export async function verifyInnerTransaction(
    api: ApiPromise,
    blockHash: string,
    innerTxHash: string
): Promise<InnerTxVerifyResult> {
    try {
        const [signedBlock, allEvents] = await Promise.all([
            api.rpc.chain.getBlock(blockHash),
            api.query.system.events.at(blockHash),
        ]);

        const extrinsics = signedBlock.block.extrinsics;
        let extIndex = -1;
        extrinsics.forEach((ext: any, index: number) => {
            if (ext.hash.toHex() === innerTxHash) {
                extIndex = index;
            }
        });

        if (extIndex === -1) {
            return {
                found: false,
                success: false,
                error: 'Shielded transaction was not included by validator',
            };
        }

        const eventsArray = allEvents as unknown as Array<any>;
        const innerEvents = eventsArray.filter(
            ({ phase }) => phase.isApplyExtrinsic && phase.asApplyExtrinsic.eq(extIndex)
        );

        const failedEvent = innerEvents.find(({ event }) =>
            api.events.system.ExtrinsicFailed.is(event)
        );

        if (failedEvent) {
            const [dispatchError] = failedEvent.event.data;
            const errorMsg = processDispatchError(api, dispatchError);
            return { found: true, success: false, error: errorMsg, blockHash };
        }

        return { found: true, success: true, blockHash };
    } catch (err: any) {
        return { found: false, success: false, error: `Verification failed: ${err.message}` };
    }
}

/**
 * Scan current + N previous blocks looking for an inner tx.
 * Used when relay doesn't return a blockHash.
 */
async function scanRecentBlocks(
    api: ApiPromise,
    innerTxHash: string,
    blocksBack: number = INNER_TX_SCAN_BLOCKS
): Promise<InnerTxVerifyResult> {
    try {
        const currentHeader = await api.rpc.chain.getHeader();
        const currentNum = currentHeader.number.toNumber();

        for (let i = 0; i <= blocksBack; i++) {
            const hash = await api.rpc.chain.getBlockHash(currentNum - i);
            const result = await verifyInnerTransaction(api, hash.toHex(), innerTxHash);
            if (result.found) return result;
        }

        return {
            found: false,
            success: false,
            error: 'Shielded transaction was not included by validator',
        };
    } catch (err: any) {
        return { found: false, success: false, error: `Block scan failed: ${err.message}` };
    }
}

/**
 * Subscribe to new blocks and check each one for the inner tx.
 * Gives up after maxBlocks if not found.
 */
async function waitAndVerifyInnerTransaction(
    api: ApiPromise,
    innerTxHash: string,
    maxBlocks: number = INNER_TX_SCAN_BLOCKS
): Promise<InnerTxVerifyResult> {
    return new Promise(async resolve => {
        let blocksChecked = 0;
        let resolved = false;
        let unsub: (() => void) | null = null;

        const timeoutId = setTimeout(() => {
            if (!resolved) {
                resolved = true;
                unsub?.();
                resolve({
                    found: false,
                    success: false,
                    error: 'Inner transaction verification timed out',
                });
            }
        }, TX_CONFIRM_TIMEOUT_MS);

        try {
            unsub = await api.rpc.chain.subscribeNewHeads(async header => {
                try {
                    if (resolved) return;
                    blocksChecked++;

                    const result = await verifyInnerTransaction(
                        api,
                        header.hash.toHex(),
                        innerTxHash
                    );
                    if (resolved) return;

                    if (result.found) {
                        resolved = true;
                        clearTimeout(timeoutId);
                        unsub?.();
                        resolve(result);
                        return;
                    }

                    if (blocksChecked >= maxBlocks) {
                        resolved = true;
                        clearTimeout(timeoutId);
                        unsub?.();
                        resolve({
                            found: false,
                            success: false,
                            error: 'Shielded transaction not found after waiting',
                        });
                    }
                } catch (err: any) {
                    if (!resolved) {
                        resolved = true;
                        clearTimeout(timeoutId);
                        unsub?.();
                        resolve({
                            found: false,
                            success: false,
                            error: `Verification error: ${err.message}`,
                        });
                    }
                }
            });

            // Timeout may have fired while awaiting subscription setup
            if (resolved) {
                unsub();
            }
        } catch (err: any) {
            if (!resolved) {
                resolved = true;
                clearTimeout(timeoutId);
                resolve({
                    found: false,
                    success: false,
                    error: `Block subscription failed: ${err.message}`,
                });
            }
        }
    });
}

/**
 * Creates a transaction to execute
 * @param api Polkadot.js API instance
 * @param operation Type of operation to perform
 * @param params Operation-specific parameters
 * @returns Transaction object ready to be signed and sent
 */
function createTransaction(api: any, operation: SubtensorOperation, params: any) {
    switch (operation) {
        case 'stake':
            // For Root subnet (netuid 0), use simpler addStake method
            if (params.netuid === 0) {
                return api.tx.subtensorModule.addStake(params.hotkey, params.netuid, params.amount);
            }

            // Ensure limitPrice and allowPartial are always valid values
            let limitPrice =
                params.limitPrice === null || params.limitPrice === undefined
                    ? '0'
                    : params.limitPrice;

            // Ensure limitPrice is an integer string without decimal points
            if (
                typeof limitPrice === 'number' ||
                (typeof limitPrice === 'string' && limitPrice.includes('.'))
            ) {
                limitPrice = Math.floor(parseFloat(limitPrice.toString())).toString();
            }

            const allowPartial =
                params.allowPartial === null || params.allowPartial === undefined
                    ? false
                    : Boolean(params.allowPartial);

            return api.tx.subtensorModule.addStakeLimit(
                params.hotkey,
                params.netuid,
                params.amount,
                limitPrice,
                allowPartial
            );

        case 'unstake':
            // For Root subnet (netuid 0), use simpler removeStake method
            if (params.netuid === 0) {
                return api.tx.subtensorModule.removeStake(
                    params.hotkey,
                    params.netuid,
                    params.amount
                );
            }

            // Ensure limitPrice and allowPartial are always valid values
            let unstakeLimitPrice =
                params.limitPrice === null || params.limitPrice === undefined
                    ? '0'
                    : params.limitPrice;

            // Ensure limitPrice is an integer string without decimal points
            if (
                typeof unstakeLimitPrice === 'number' ||
                (typeof unstakeLimitPrice === 'string' && unstakeLimitPrice.includes('.'))
            ) {
                unstakeLimitPrice = Math.floor(parseFloat(unstakeLimitPrice.toString())).toString();
            }

            const unstakeAllowPartial =
                params.allowPartial === null || params.allowPartial === undefined
                    ? false
                    : Boolean(params.allowPartial);
            return api.tx.subtensorModule.removeStakeLimit(
                params.hotkey,
                params.netuid,
                params.amount,
                unstakeLimitPrice,
                unstakeAllowPartial
            );

        case 'unstake_full_limit':
            const unstakeFullLimitPrice = params.limitPrice
                ? Math.floor(parseFloat(params.limitPrice.toString())).toString()
                : '0';

            return api.tx.subtensorModule.removeStakeFullLimit(
                params.hotkey,
                params.netuid,
                unstakeFullLimitPrice
            );

        case 'transfer':
            return api.tx.balances.transferAllowDeath(params.recipient, params.amount);

        case 'batch':
            return api.tx.utility.batchAll(params.transactions);

        case 'move_stake':
            return api.tx.subtensorModule.moveStake(
                params.originHotkey,
                params.destinationHotkey,
                params.originNetuid,
                params.destinationNetuid,
                params.amount
            );

        case 'move_stake_limit': {
            const moveStakeLimitPrice = formatIntegerPrice(params.limitPrice);
            const moveStakeAllowPartial =
                params.allowPartial === null || params.allowPartial === undefined
                    ? false
                    : Boolean(params.allowPartial);
            return api.tx.subtensorModule.moveStakeLimit(
                params.originHotkey,
                params.destinationHotkey,
                params.originNetuid,
                params.destinationNetuid,
                params.amount,
                moveStakeLimitPrice,
                moveStakeAllowPartial
            );
        }

        case 'swap_stake':
            // Ensure limitPrice and allowPartial are always valid values
            let swapStakeLimitPrice =
                params.limitPrice === null || params.limitPrice === undefined
                    ? '0'
                    : params.limitPrice;

            // Ensure limitPrice is an integer string without decimal points
            if (
                typeof swapStakeLimitPrice === 'number' ||
                (typeof swapStakeLimitPrice === 'string' && swapStakeLimitPrice.includes('.'))
            ) {
                swapStakeLimitPrice = Math.floor(
                    parseFloat(swapStakeLimitPrice.toString())
                ).toString();
            }

            const swapStakeAllowPartial =
                params.allowPartial === null || params.allowPartial === undefined
                    ? false
                    : Boolean(params.allowPartial);

            return api.tx.subtensorModule.swapStakeLimit(
                params.hotkey,
                params.originNetuid,
                params.destinationNetuid,
                params.amount,
                swapStakeLimitPrice,
                swapStakeAllowPartial
            );

        default:
            throw new Error(`Unsupported operation: ${operation}`);
    }
}

/**
 * Ensures a price value is properly formatted as an integer without decimal points
 * @param value The price value to format
 * @returns Formatted integer string
 */
function formatIntegerPrice(value: number | string): string {
    if (value === null || value === undefined) return '0';

    // Convert to number and floor to ensure integer value
    const numValue = typeof value === 'string' ? parseFloat(value) : value;

    // Handle NaN case
    if (isNaN(numValue)) return '0';

    // Floor the value and convert to string without decimal points
    return Math.floor(numValue).toString().split('.')[0];
}

/**
 * Utility function to update status and auto-reset error status after 20 seconds
 * @param onStatusChange Status change callback
 * @param status Status to set
 * @param message Optional status message
 */
function updateStatus(
    onStatusChange: ((status: TransactionStatus, message?: string) => void) | undefined,
    status: TransactionStatus,
    message?: string
): void {
    if (!onStatusChange) return;

    onStatusChange(status, message);

    // Auto-reset error status after 20 seconds
    if (status === 'error' && typeof window !== 'undefined') {
        setTimeout(() => {
            onStatusChange('idle', '');
        }, 20000); // 20 seconds
    }
}

export function normalizeSigningErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error ?? '');
    const lower = message.toLowerCase();

    if (
        lower.includes('cancel') ||
        lower.includes('reject') ||
        lower.includes('denied') ||
        lower.includes('declined') ||
        lower.includes('closed')
    ) {
        return 'Transaction cancelled by user';
    }

    if (lower.includes('signing request timed out')) {
        return 'Signing request timed out. Please open your wallet and try again.';
    }

    return message || 'Signing failed. Please try again.';
}

async function signAsyncWithTimeout(
    tx: SubmittableExtrinsic<'promise'>,
    address: string,
    options: Parameters<SubmittableExtrinsic<'promise'>['signAsync']>[1]
): Promise<SubmittableExtrinsic<'promise'>> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
            reject(new Error('Signing request timed out'));
        }, SIGN_REQUEST_TIMEOUT_MS);
    });

    try {
        const signed = await Promise.race([tx.signAsync(address, options), timeoutPromise]);
        return signed as SubmittableExtrinsic<'promise'>;
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }
}

/** Sign separately so durable observers run before any bytes leave the browser. */
async function signObservedStage(
    api: ApiPromise,
    tx: SubmittableExtrinsic<'promise'>,
    signer: Signer,
    options: SubtensorTxOptions,
    stage: SubtensorTxStage,
    era: number,
    nonce?: string
) {
    const lifecycle = options.lifecycle!;
    await lifecycle.beforeSign(stage);
    const finalized = await api.rpc.chain.getFinalizedHead();
    const from = (await api.rpc.chain.getHeader(finalized)).number.toBigInt();
    const resolvedNonce =
        nonce ?? (await api.rpc.system.accountNextIndex(options.account.signer.address)).toString();
    let payload: SignerPayloadJSON | undefined;
    let updateId: number | undefined;
    let returnedSignedTransaction: string | undefined;
    if (!signer.signPayload) throw new Error('This wallet cannot sign a transaction payload.');
    const observingSigner: Signer = {
        signPayload: async input => {
            payload = { ...input };
            const result = await signer.signPayload!({ ...input });
            updateId = result.id;
            returnedSignedTransaction =
                result.signedTransaction instanceof Uint8Array
                    ? u8aToHex(result.signedTransaction)
                    : result.signedTransaction;
            return result;
        },
    };
    const method = tx.method.toHex();
    const signed = await signAsyncWithTimeout(tx, options.account.signer.address, {
        signer: observingSigner,
        nonce: resolvedNonce,
        era,
        tip: 0,
        withSignedTransaction: true,
    }).catch(error => {
        throw new Error(normalizeSigningErrorMessage(error));
    });
    // signAsync reconstructs a signature on `this`; inspect and send the actual
    // wallet-returned extrinsic when present, including Ledger signedTransaction.
    const actual = returnedSignedTransaction ? api.tx(returnedSignedTransaction) : signed;
    if (
        !payload ||
        !actual.isSigned ||
        actual.era.isImmortalEra ||
        actual.method.toHex() !== method ||
        actual.method.toHex() !== payload.method ||
        actual.nonce.toBigInt() !== BigInt(resolvedNonce) ||
        actual.nonce.toBigInt() !== BigInt(payload.nonce) ||
        actual.era.toHex() !== payload.era ||
        actual.tip.toBigInt() !== BigInt(payload.tip) ||
        actual.tip.toBigInt() !== BigInt(0) ||
        u8aCmp(
            // Subtensor protected accounts use MultiAddress::Raw: the first
            // 32 bytes are the AccountId, followed by public authorization data.
            actual.signer instanceof GenericMultiAddress && actual.signer.type === 'Raw'
                ? actual.signer.value.toU8a(true).subarray(0, 32)
                : decodeAddress(actual.signer.toString()),
            decodeAddress(options.account.signer.address)
        ) !== 0
    ) {
        throw new Error('The wallet changed the reviewed transaction. Review it again.');
    }
    const signedHead = await api.rpc.chain.getHeader();
    const head = signedHead.number.toBigInt();
    // Price the actual wallet envelope (including large protected-account
    // signatures), rather than assuming paymentInfo's fake signature size.
    const signedBytes = actual.toU8a();
    const fee = await api.call.transactionPaymentApi.queryInfo<RuntimeDispatchInfo>(
        signedBytes,
        signedBytes.length
    );
    const period = actual.era.asMortalEra.period.toBigInt();
    if (stage === 'mevOuter' && period > BigInt(8)) {
        throw new Error('MEV Shield requires an outer transaction lifetime of at most 8 blocks.');
    }
    if (period < BigInt(4) || period > BigInt(65536))
        throw new Error('Unsupported transaction lifetime.');
    await lifecycle.beforeBroadcast({
        stage,
        hash: actual.hash.toHex(),
        nonce: actual.nonce.toString(),
        era: actual.era.toHex(),
        tip: actual.tip.toString(),
        feeRao: fee.partialFee.toString(),
        recoveryFrom: from.toString(),
        recoveryThrough: (head + period).toString(),
    });
    return {
        tx: actual,
        update: (result: ISubmittableResult) => {
            if (updateId !== undefined) signer.update?.(updateId, result);
        },
    };
}

async function sendObservedStage(
    api: ApiPromise,
    tx: SubmittableExtrinsic<'promise'>,
    signer: Signer,
    options: SubtensorTxOptions,
    stage: SubtensorTxStage,
    era: number,
    nonce?: string
): Promise<{ blockHash: string; hash: string }> {
    const signed = await signObservedStage(api, tx, signer, options, stage, era, nonce);
    const hash = signed.tx.hash.toHex();
    return new Promise<{ blockHash: string; hash: string }>((resolve, reject) => {
        let done = false;
        let generation: AbortController | undefined;
        let unsubscribe: (() => void) | undefined;
        const finish = (error?: unknown, blockHash?: string) => {
            if (done) return;
            done = true;
            generation?.abort();
            clearTimeout(timer);
            unsubscribe?.();
            if (error) reject(error);
            else resolve({ blockHash: blockHash!, hash });
        };
        const timer = setTimeout(
            () =>
                finish(
                    new Error(
                        'Confirmation is unknown. Recover the saved receipt before trying again.'
                    )
                ),
            FINALIZATION_TIMEOUT_MS
        );
        const observe = async (result: ISubmittableResult) => {
            signed.update(result);
            if (done) return;
            const { status } = result;
            if (status.isRetracted) {
                generation?.abort();
                generation = undefined;
                return;
            }
            if (status.isDropped || status.isInvalid || status.isUsurped) {
                finish(
                    new Error(
                        'Submission is unconfirmed. Recover the saved receipt before trying again.'
                    )
                );
                return;
            }
            if (status.isReady || status.isBroadcast) options.onStatusChange?.('broadcasting');
            if (!status.isInBlock && !status.isFinalized) return;
            generation?.abort();
            const current = new AbortController();
            generation = current;
            const blockHash = (status.isFinalized ? status.asFinalized : status.asInBlock).toHex();
            try {
                await options.lifecycle!.onInclusion(stage, hash, blockHash);
                options.onStatusChange?.(
                    'inBlock',
                    'Awaiting canonical finalization and Gamma event verification.'
                );
                const finalized = await waitForBlockFinalization(api, blockHash);
                if (current.signal.aborted) return;
                if (!finalized)
                    throw new Error('Finalization is unknown. Recover the saved receipt.');
                // The observer verifies canonical events, including nested failures.
                // No generic finalized status is emitted before it accepts the result.
                await options.lifecycle!.onFinalized(stage, hash, blockHash, current.signal);
                if (!current.signal.aborted) finish(undefined, blockHash);
            } catch (error) {
                if (!current.signal.aborted) finish(error);
            }
        };
        signed.tx
            .send(result => {
                void observe(result).catch(finish);
            })
            .then(unsub => {
                unsubscribe = unsub;
                if (done) unsub();
            })
            .catch(finish);
    });
}

async function signAndSendObservedTransaction(
    api: ApiPromise,
    business: SubmittableExtrinsic<'promise'>,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    if (!api.isConnected) throw new Error('API not connected');
    if (options.mevShield && !options.useRelay && TX_ERA_BLOCKS > 8) {
        throw new Error('MEV Shield requires an outer transaction lifetime of at most 8 blocks.');
    }
    if (options.useRelay && !options.mevShield) throw new Error('Relay requires MEV Shield.');
    if (account.proxy?.delay && (options.mevShield || options.useRelay))
        throw new Error('A delayed proxy requires a plain announcement and execution.');
    const signer = await getSigner(account, options.allAccounts);
    let tx = account.proxy
        ? account.proxy.delay
            ? api.tx.proxy.announce(account.address, business.method.hash.toHex())
            : api.tx.proxy.proxy(account.address, account.proxy.forceProxyType, business)
        : business;
    if (options.useRelay) {
        const reviewed = options.reviewedRelayPayment;
        const current = requireRelayPayment(
            await queryClient.fetchQuery({ ...relayConfigQuery, staleTime: 0 })
        );
        if (
            !reviewed ||
            BigInt(current.amount) !== reviewed.amount ||
            u8aCmp(decodeAddress(current.dest), decodeAddress(reviewed.dest)) !== 0
        ) {
            throw new Error('Relay payment changed. Review it again.');
        }
        tx = api.tx.utility.batchAll([
            tx,
            api.tx.balances.transferKeepAlive(reviewed.dest, reviewed.amount.toString()),
        ]);
    }
    if (options.mevShield) {
        options.onStatusChange?.('mev_signing_original');
        const nonce = (await api.rpc.system.accountNextIndex(account.signer.address)).toBigInt();
        const inner = await signObservedStage(
            api,
            tx,
            signer,
            options,
            'mevInner',
            16,
            (options.useRelay ? nonce : nonce + BigInt(1)).toString()
        );
        const hash = inner.tx.hash.toHex();
        options.onStatusChange?.('mev_encrypting');
        const encrypted = await getMevShieldCipherText(api, getMevShieldPayload(inner.tx));
        if (options.useRelay) {
            // A wallet approval may outlive the relay quote. Never silently pay
            // a changed recipient or amount after the reviewed inner was signed.
            const current = requireRelayPayment(
                await queryClient.fetchQuery({ ...relayConfigQuery, staleTime: 0 })
            );
            if (
                BigInt(current.amount) !== options.reviewedRelayPayment!.amount ||
                u8aCmp(
                    decodeAddress(current.dest),
                    decodeAddress(options.reviewedRelayPayment!.dest)
                ) !== 0
            ) {
                throw new Error('Relay payment changed. Review it again.');
            }
            options.onStatusChange?.('relay_submitting');
            const result = await submitViaRelay({
                author: account.signer.address,
                ciphertext: u8aToHex(encrypted.ciphertext),
                client_block: encrypted.encryptionBlock,
                client_rpc: env('NEXT_PUBLIC_RPC_ENDPOINT') || DEFAULT_RPC_ENDPOINT,
            });
            if (!result.success) throw new Error(result.error);
        } else {
            options.onStatusChange?.('mev_signing_encrypted');
            const wrapper = api.tx.mevShield.submitEncrypted(u8aToHex(encrypted.ciphertext));
            await sendObservedStage(
                api,
                wrapper,
                signer,
                options,
                'mevOuter',
                TX_ERA_BLOCKS,
                nonce.toString()
            );
        }
        const innerBlockHash = await options.lifecycle!.waitForInnerFinalized(hash);
        inner.update(
            new SubmittableResult({
                status: api.createType('ExtrinsicStatus', { Finalized: innerBlockHash }),
                txHash: inner.tx.hash,
            })
        );
        options.onStatusChange?.('finalized', 'Gamma result verified on the finalized chain.');
        return hash;
    }
    const stage = account.proxy?.delay ? 'announcement' : 'transaction';
    options.onStatusChange?.('signing');
    const { blockHash, hash } = await sendObservedStage(
        api,
        tx,
        signer,
        options,
        stage,
        TX_ERA_BLOCKS
    );
    if (account.proxy?.delay) {
        const blockNumber = (await api.rpc.chain.getHeader(blockHash)).number.toNumber();
        saveAnnouncement({
            callHash: business.method.hash.toHex(),
            callData: business.method.toHex(),
            real: account.address,
            signerAddress: account.signer.address,
            proxyType: account.proxy.forceProxyType!,
            proxyDelay: account.proxy.delay,
            blockNumber,
            timestamp: Date.now(),
            txHash: hash,
            gammaReceiptId: options.gammaReceiptId,
        });
        options.onStatusChange?.('announced', 'Announcement finalized; Gamma has not executed.');
        await waitForBlock(
            api,
            blockNumber + account.proxy.delay,
            () => options.onStatusChange?.('delay'),
            12_000 * (account.proxy.delay + 2)
        );
        const executableBlock = await api.rpc.chain.getBlockHash(blockNumber + account.proxy.delay);
        if (!(await waitForBlockFinalization(api, executableBlock.toHex()))) {
            throw new Error(
                'The proxy delay is not finalized yet. Resume from the saved announcement.'
            );
        }
        return executeProxyAnnounced(
            api,
            account.address,
            business.method.toHex(),
            account.proxy.forceProxyType!,
            options
        );
    }
    options.onStatusChange?.('finalized', 'Gamma result verified on the finalized chain.');
    return hash;
}

/**
 * Signs and sends a transaction, handling status updates and errors.
 * Reports 'inBlock' when the transaction is included in a block, but only
 * resolves (with the 'finalized' status) once the containing block is
 * finalized — inclusion alone can still be reverted by a reorg.
 * @param api Polkadot.js API instance
 * @param tx Transaction to send
 * @param account Wallet account to sign with
 * @param options Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function signAndSendTransaction(
    api: ApiPromise,
    tx: SubmittableExtrinsic<'promise'>,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    if (options.lifecycle) return signAndSendObservedTransaction(api, tx, account, options);
    const { onStatusChange } = options;
    let errorStatusReported = false;

    try {
        onStatusChange?.('preparing', 'Optimizing transaction parameters...');

        if (!api || !api.isConnected) {
            onStatusChange?.('error', 'API not connected. Please refresh the page and try again.');
            throw new Error('API not connected');
        }

        let signer, blockHash;
        try {
            [signer, blockHash] = await Promise.all([
                getSigner(account, options.allAccounts),
                api.rpc.chain.getBlockHash(),
            ]);
            api.setSigner(signer);
        } catch (error: any) {
            console.log('Caught error in Promise.all:', error);
            if (error?.message === 'WALLET_DISCONNECTED') {
                onStatusChange?.('error', 'Wallet connection lost. Please reconnect your wallet.');
                throw new Error('WALLET_DISCONNECTED');
            }
            throw error;
        }

        let tx_ = tx;
        if (account.proxy) {
            // Wrap tx in a proxy tx
            if (!account.proxy.delay) {
                tx = api.tx.proxy.proxy(account.address, account.proxy.forceProxyType, tx_);
            } else {
                tx = api.tx.proxy.announce(account.address, tx_.method.hash.toHex());
            }
        }

        let nonce = -1; // Let the API handle nonce automatically
        let innerTxHash: string | null = null;

        // When MEV Relay is on, batch the user's tx with a fee transfer to cover the transaction cost
        if (options.mevShield && options.useRelay === true) {
            let payment;
            try {
                payment = requireRelayPayment(await queryClient.fetchQuery(relayConfigQuery));
            } catch (error) {
                logDataError(error, RELAY_CONFIG_SOURCE);
                const message = dataErrorMessage(error, RELAY_CONFIG_SOURCE);
                updateStatus(onStatusChange, 'error', message);
                errorStatusReported = true;
                throw new Error(message);
            }
            const feeTransfer = api.tx.balances.transferKeepAlive(payment.dest, payment.amount);
            tx = api.tx.utility.batchAll([tx, feeTransfer]);
        }

        // Add MEV shield if enabled
        if (options.mevShield) {
            const isRelay = options.useRelay === true;

            // For relay: single-step flow (user signs once, relay submits)
            // For regular MEV Shield: two-step flow (user signs original + encrypted wrapper)
            if (isRelay) {
                onStatusChange?.('relay_preparing', 'Preparing encrypted transaction...');
            } else {
                onStatusChange?.('mev_signing_original');
            }

            const currNonce = await api.rpc.system.accountNextIndex(account.signer.address);

            // - Relay: use currNonce because the relay account signs the wrapper tx (not the user)
            // - Regular MEV: use currNonce+1 because user signs both the inner tx AND the wrapper
            const innerTxNonce = isRelay ? currNonce.toNumber() : currNonce.toNumber() + 1;

            const signedExt: SubmittableExtrinsic<'promise'> = await signAsyncWithTimeout(
                tx,
                account.signer.address,
                {
                    signer,
                    nonce: innerTxNonce,
                    era: 16,
                    blockHash: blockHash,
                    // For Ledger
                    withSignedTransaction: true,
                }
            ).catch(error => {
                throw new Error(normalizeSigningErrorMessage(error));
            });

            innerTxHash = signedExt.hash.toHex();

            // Encrypt the signed transaction
            if (!isRelay) {
                onStatusChange?.('mev_encrypting');
            }
            const payload = getMevShieldPayload(signedExt);
            nonce = currNonce.toNumber();
            const { ciphertext: cipherText, encryptionBlock } = await getMevShieldCipherText(
                api,
                payload
            );
            const cipherTextHex = u8aToHex(cipherText);

            // Relay path: submit via relay API (single wallet signature)
            if (isRelay) {
                onStatusChange?.('relay_submitting', 'Submitting via relay service...');

                const relayResult = await submitViaRelay({
                    author: account.signer.address,
                    ciphertext: cipherTextHex,
                    client_block: encryptionBlock,
                    client_rpc: env('NEXT_PUBLIC_RPC_ENDPOINT') || DEFAULT_RPC_ENDPOINT,
                });

                if (!relayResult.success) {
                    throw new Error(relayResult.error);
                }

                onStatusChange?.('relay_verifying', 'Verifying transaction on-chain...');

                let verifyResult: InnerTxVerifyResult = { found: false, success: false };

                if (relayResult.blockHash) {
                    verifyResult = await verifyInnerTransaction(
                        api,
                        relayResult.blockHash,
                        innerTxHash!
                    );
                }
                if (!verifyResult.found) {
                    verifyResult = await scanRecentBlocks(api, innerTxHash!, INNER_TX_SCAN_BLOCKS);
                }
                if (!verifyResult.found) {
                    verifyResult = await waitAndVerifyInnerTransaction(
                        api,
                        innerTxHash!,
                        INNER_TX_SCAN_BLOCKS
                    );
                }

                if (verifyResult.success) {
                    onStatusChange?.('inBlock', 'Transaction in a block, awaiting finalization...');
                    const finalized = verifyResult.blockHash
                        ? await waitForBlockFinalization(api, verifyResult.blockHash)
                        : false;
                    if (!finalized) {
                        updateStatus(onStatusChange, 'error', FINALIZATION_FAILED_MESSAGE);
                        errorStatusReported = true;
                        throw new Error('Transaction finalization could not be confirmed');
                    }
                    onStatusChange?.('finalized', 'Transaction successful');
                    return relayResult.submissionId;
                } else {
                    const errorMsg = verifyResult.error || 'Inner transaction failed on-chain';
                    updateStatus(onStatusChange, 'error', `Transaction failed: ${errorMsg}`);
                    errorStatusReported = true;
                    throw new Error(errorMsg);
                }
            }

            // Regular MEV Shield: sign the encrypted wrapper.
            // NextKey → PendingKey rotation gives a 1-block (~12s) window for inclusion.
            tx = api.tx.mevShield.submitEncrypted(cipherTextHex);
            blockHash = await api.rpc.chain.getBlockHash();
            onStatusChange?.('mev_signing_encrypted');

            tx = await signAsyncWithTimeout(tx, account.signer.address, {
                signer,
                era: TX_ERA_BLOCKS,
                blockHash,
                withSignedTransaction: true,
                nonce,
            }).catch(error => {
                throw new Error(normalizeSigningErrorMessage(error));
            });
        } else {
            // Update status to signing - this will prompt the user's wallet (non-MEV flow)
            onStatusChange?.('signing', 'Please check your wallet extension');
        }

        // Create the promise for transaction signing and sending
        return new Promise((resolve, reject) => {
            let wasSignatureCompleted = false;
            let txHash = '';
            let isResolved = false;
            let confirmTimeoutId: ReturnType<typeof setTimeout> | null = null;
            // Bumped whenever the containing block is retracted, so an
            // in-flight finalization wait for the old block is ignored
            let inclusionGeneration = 0;

            // Reports 'inBlock', then resolves with 'finalized' once the
            // containing block is finalized. Success is never reported on
            // inclusion alone.
            // `generation` must be captured (++inclusionGeneration) synchronously
            // when the inclusion status arrives, so a retraction that lands
            // during any await in between stands this path down
            const finalizeAndResolve = async (inclusionBlockHash: string, generation: number) => {
                onStatusChange?.('inBlock', 'Transaction in a block, awaiting finalization...');
                const finalized = await waitForBlockFinalization(api, inclusionBlockHash);
                if (isResolved || generation !== inclusionGeneration) return;
                isResolved = true;
                if (finalized) {
                    onStatusChange?.('finalized', 'Transaction successful');
                    resolve(txHash || inclusionBlockHash);
                } else {
                    updateStatus(onStatusChange, 'error', FINALIZATION_FAILED_MESSAGE);
                    reject(new Error('Transaction finalization could not be confirmed'));
                }
            };

            const statusCallback = async ({
                status,
                events,
                dispatchError,
                txHash: currentTxHash,
            }: any) => {
                if (currentTxHash && !txHash) {
                    txHash = currentTxHash.toString();
                }

                if (status.isReady) {
                    wasSignatureCompleted = true;
                    if (!confirmTimeoutId) {
                        confirmTimeoutId = setTimeout(() => {
                            if (!isResolved) {
                                isResolved = true;
                                updateStatus(
                                    onStatusChange,
                                    'error',
                                    'Transaction confirmation timed out. The transaction may have expired.'
                                );
                                reject(new Error('Transaction confirmation timed out'));
                            }
                        }, TX_CONFIRM_TIMEOUT_MS);
                    }
                    if (account.proxy && account.proxy.delay) {
                        onStatusChange?.('announcing', 'Transaction signed and ready to announce');
                    } else {
                        onStatusChange?.('broadcasting', 'Transaction signed and broadcasting...');
                    }
                } else if (status.isBroadcast && wasSignatureCompleted) {
                    if (account.proxy && account.proxy.delay) {
                        onStatusChange?.('announcing', 'Announcement sent to the network');
                    } else {
                        onStatusChange?.('broadcasting', 'Transaction sent to network');
                    }
                } else if (
                    (status.isDropped || status.isInvalid || status.isUsurped) &&
                    !isResolved
                ) {
                    if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                    isResolved = true;
                    updateStatus(
                        onStatusChange,
                        'error',
                        `Transaction ${status.type.toLowerCase()}: it was not included in a block.`
                    );
                    reject(new Error(`Transaction ${status.type}`));
                    return;
                } else if (status.isRetracted && !isResolved) {
                    // The containing block was retracted; the transaction may
                    // still be re-included in a later block
                    inclusionGeneration++;
                    // Re-arm the confirmation timeout (cleared on inclusion) so
                    // the promise cannot hang if the tx is never re-included
                    if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                    confirmTimeoutId = setTimeout(() => {
                        if (!isResolved) {
                            isResolved = true;
                            updateStatus(
                                onStatusChange,
                                'error',
                                'Transaction confirmation timed out. The transaction may have expired.'
                            );
                            reject(new Error('Transaction confirmation timed out'));
                        }
                    }, TX_CONFIRM_TIMEOUT_MS);
                    onStatusChange?.(
                        'broadcasting',
                        'Block was retracted, waiting for the transaction to be re-included...'
                    );
                } else if (status.isInBlock && !isResolved) {
                    if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                    const generation = ++inclusionGeneration;
                    let blockHash = status.asInBlock.toString();

                    if (dispatchError) {
                        const errorMessage = processDispatchError(api, dispatchError);
                        isResolved = true;
                        updateStatus(
                            onStatusChange,
                            'error',
                            `Transaction failed: ${errorMessage}`
                        );
                        reject(new Error(`Transaction failed: ${errorMessage}`));
                        return;
                    }

                    // Verify inner transaction for MEV Shield
                    if (options.mevShield && innerTxHash) {
                        let verifyResult = await verifyInnerTransaction(
                            api,
                            blockHash,
                            innerTxHash
                        );

                        if (!verifyResult.found) {
                            verifyResult = await waitAndVerifyInnerTransaction(
                                api,
                                innerTxHash,
                                INNER_TX_SCAN_BLOCKS
                            );
                        }
                        // A retraction during the verification awaits means
                        // this inclusion is stale — stand down and let the
                        // re-inclusion (or the confirmation timeout) decide
                        if (isResolved || generation !== inclusionGeneration) return;
                        if (!verifyResult.success) {
                            isResolved = true;
                            updateStatus(
                                onStatusChange,
                                'error',
                                `Transaction failed: ${verifyResult.error}`
                            );
                            reject(new Error(verifyResult.error || 'Inner transaction failed'));
                            return;
                        }
                        // Finalization must be checked on the block that
                        // actually contains the decrypted inner tx (it lands
                        // one block after the encrypted wrapper)
                        if (verifyResult.blockHash) {
                            blockHash = verifyResult.blockHash;
                        }
                    }

                    if (account.proxy && account.proxy.delay) {
                        onStatusChange?.('announced', 'Transaction announced to the network');

                        // Save announcement to localStorage for later execution
                        const blockStartHash = status.asInBlock;
                        const blockStartHeader = await api.rpc.chain.getHeader(blockStartHash);
                        const blockStartNumber = blockStartHeader.number.toNumber();

                        saveAnnouncement({
                            callHash: tx_.method.hash.toHex(),
                            callData: tx_.method.toHex(),
                            real: account.address,
                            signerAddress: account.signer.address,
                            proxyType: account.proxy.forceProxyType || 'Any',
                            proxyDelay: account.proxy.delay || 0,
                            blockNumber: blockStartNumber,
                            timestamp: Date.now(),
                            txHash: txHash,
                        });

                        // wait for the proxy delay
                        setTimeout(() => {
                            onStatusChange?.(
                                'delay',
                                `Waiting for Proxy Delay (${account.proxy!.delay!} blocks)`
                            );
                        }, 100);

                        const blockEndNumber = blockStartNumber + account.proxy!.delay!;

                        try {
                            await waitForBlock(
                                api,
                                blockEndNumber,
                                (currBlockNumber: number) => {
                                    onStatusChange?.(
                                        'delay',
                                        `Waiting for Proxy Delay (${blockEndNumber - currBlockNumber} blocks...)`
                                    );
                                },
                                12_000 * (account.proxy!.delay! + 2)
                            );
                        } catch (error) {
                            if (
                                error instanceof Error &&
                                error.message.includes('Timeout waiting for block')
                            ) {
                                // Check if the announcement block is reached
                                const currBlockHash = await api.rpc.chain.getBlockHash();
                                const currBlockNumber = (
                                    await api.rpc.chain.getHeader(currBlockHash)
                                ).number.toNumber();
                                if (currBlockNumber >= blockEndNumber) {
                                    // Great, continue
                                } else {
                                    // Try once more
                                    await waitForBlock(
                                        api,
                                        blockEndNumber,
                                        (currBlockNumber: number) => {
                                            onStatusChange?.(
                                                'delay',
                                                `Waiting for Proxy Delay (${blockEndNumber - currBlockNumber} blocks...)`
                                            );
                                        },
                                        12_000 * (account.proxy!.delay! + 2)
                                    );
                                }
                            } else {
                                throw error;
                            }
                        }

                        const currBlockHash = await api.rpc.chain.getBlockHash();
                        // Create proxyAnnounced tx and send
                        const proxyAnnouncedTx = api.tx.proxy.proxyAnnounced(
                            account.signer.address,
                            account.address,
                            account.proxy!.forceProxyType,
                            tx_
                        );

                        proxyAnnouncedTx
                            .signAndSend(
                                account.signer.address,
                                {
                                    signer,
                                    era: 6,
                                    blockHash: currBlockHash,
                                    withSignedTransaction: true,
                                },
                                ({ status, events = [], dispatchError }) => {
                                    if (status.isReady) {
                                        wasSignatureCompleted = true;
                                        onStatusChange?.(
                                            'broadcasting',
                                            'Transaction signed and ready to broadcast'
                                        );
                                    } else if (status.isBroadcast && wasSignatureCompleted) {
                                        onStatusChange?.(
                                            'broadcasting',
                                            'Transaction broadcasting to the network'
                                        );
                                    } else if (status.isRetracted && !isResolved) {
                                        inclusionGeneration++;
                                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                                        confirmTimeoutId = setTimeout(() => {
                                            if (!isResolved) {
                                                isResolved = true;
                                                updateStatus(
                                                    onStatusChange,
                                                    'error',
                                                    'Transaction confirmation timed out. The transaction may have expired.'
                                                );
                                                reject(
                                                    new Error('Transaction confirmation timed out')
                                                );
                                            }
                                        }, TX_CONFIRM_TIMEOUT_MS);
                                        onStatusChange?.(
                                            'broadcasting',
                                            'Block was retracted, waiting for the transaction to be re-included...'
                                        );
                                    } else if (status.isInBlock && !isResolved) {
                                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                                        const generation = ++inclusionGeneration;
                                        txHash = proxyAnnouncedTx.hash.toString();
                                        blockHash = status.asInBlock.toString();

                                        // Check for transaction errors first
                                        if (dispatchError) {
                                            const errorMessage = processDispatchError(
                                                api,
                                                dispatchError
                                            );
                                            isResolved = true;
                                            updateStatus(
                                                onStatusChange,
                                                'error',
                                                `Transaction failed: ${errorMessage}`
                                            );
                                            reject(
                                                new Error(`Transaction failed: ${errorMessage}`)
                                            );
                                            return;
                                        }

                                        const proxyError = findProxyExecutionError(api, events);
                                        if (proxyError) {
                                            isResolved = true;
                                            updateStatus(onStatusChange, 'error', proxyError);
                                            reject(new Error(proxyError));
                                            return;
                                        }

                                        finalizeAndResolve(blockHash, generation);
                                    }
                                }
                            )
                            .catch(error => {
                                updateStatus(onStatusChange, 'error', error.message);
                                reject(error);
                            });
                    } else {
                        await finalizeAndResolve(blockHash, generation);
                    }
                }
            };

            const handleCatchError = (error: any) => {
                if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                if (!isResolved) {
                    isResolved = true;
                    if (error.message?.includes('Cancelled')) {
                        updateStatus(onStatusChange, 'error', 'Transaction cancelled by user');
                    } else {
                        updateStatus(
                            onStatusChange,
                            'error',
                            `Transaction error: ${error.message}`
                        );
                    }
                    reject(error);
                }
            };

            if (options.mevShield) {
                tx.send(statusCallback).catch(handleCatchError);
            } else {
                tx.signAndSend(
                    account.signer.address,
                    { signer, era: TX_ERA_BLOCKS, blockHash, withSignedTransaction: true, nonce },
                    statusCallback
                ).catch(handleCatchError);
            }
        });
    } catch (error: any) {
        if (!errorStatusReported) {
            if (error?.message === 'WALLET_DISCONNECTED') {
                updateStatus(
                    onStatusChange,
                    'error',
                    'Wallet connection lost. Please reconnect your wallet.'
                );
            } else if (
                error?.message === 'Transaction cancelled by user' ||
                error?.message ===
                    'Signing request timed out. Please open your wallet and try again.'
            ) {
                updateStatus(onStatusChange, 'error', error.message);
            } else {
                updateStatus(
                    onStatusChange,
                    'error',
                    `Error preparing transaction: ${error.message}`
                );
            }
        }
        throw error;
    }
}

/**
 * Stakes TAO to a validator
 *
 * @param hotkey Validator hotkey to stake to
 * @param netuid Subnet ID
 * @param amount Amount in TAO to stake
 * @param limitPrice Maximum price willing to pay (0 for no limit)
 * @param allowPartial Whether to allow partial stake if price limit is hit
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function stake(
    api: ApiPromise,
    hotkey: string,
    netuid: number,
    amount: string | number,
    limitPrice: string | number,
    allowPartial: boolean,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        // Convert TAO amount to RAO (smallest unit)
        const stakeAmountInRao = taoToRao(amount);

        // Format limitPrice as integer without decimal points
        const limitPriceInRao = formatIntegerPrice(limitPrice || 0);

        // Ensure allowPartial is a boolean value
        const allowPartialValue = Boolean(allowPartial);

        // Create the stake transaction
        const stakeTx = createTransaction(api, 'stake', {
            hotkey,
            netuid,
            amount: stakeAmountInRao,
            limitPrice: limitPriceInRao,
            allowPartial: allowPartialValue,
        });

        // Sign and send the transaction
        return signAndSendTransaction(api, stakeTx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Unstakes TAO from a validator
 * The unstaked amount is returned to the user's coldkey account
 *
 * @param hotkey Validator hotkey to unstake from
 * @param netuid Subnet ID
 * @param amount Amount in TAO to unstake
 * @param limitPrice Maximum price willing to pay (0 for no limit)
 * @param allowPartial Whether to allow partial unstake if price limit is hit
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function unstake(
    api: ApiPromise,
    hotkey: string,
    netuid: number,
    amount: string | number,
    limitPrice: string | number,
    allowPartial: boolean,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        // Convert amount to RAO for unstaking
        const amountInRao = taoToRao(amount);

        // Format limitPrice as integer without decimal points
        const limitPriceInRao = formatIntegerPrice(limitPrice || 0);

        // Ensure allowPartial is a boolean value
        const allowPartialValue = Boolean(allowPartial);

        // Create the unstake transaction
        const unstakeTx = createTransaction(api, 'unstake', {
            hotkey,
            netuid,
            amount: amountInRao,
            limitPrice: limitPriceInRao,
            allowPartial: allowPartialValue,
        });

        // Sign and send the transaction
        return signAndSendTransaction(api, unstakeTx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Batched unstake from multiple validators
 *
 * @param unstakeRequests Array of unstake requests
 * @param netuid Subnet ID
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function batchUnstake(
    api: ApiPromise,
    unstakeRequests: {
        hotkey: string;
        amount: string | number;
        limitPrice: string | number;
        allowPartial: boolean;
    }[],
    netuid: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        // Create individual transactions
        const transactions = unstakeRequests.map(req => {
            const amountInRao = taoToRao(req.amount);
            const limitPriceInRao = formatIntegerPrice(req.limitPrice || 0);
            const allowPartialValue = Boolean(req.allowPartial);

            return createTransaction(api, 'unstake', {
                hotkey: req.hotkey,
                netuid,
                amount: amountInRao,
                limitPrice: limitPriceInRao,
                allowPartial: allowPartialValue,
            });
        });

        // Create batch transaction
        const batchTx = createTransaction(api, 'batch', {
            transactions,
        });

        // Sign and send the transaction
        return signAndSendTransaction(api, batchTx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

interface ProxyEventData {
    result: {
        isErr: boolean;
        asErr: {
            isModule: boolean;
            asModule: {
                index: `${number}`;
                error: HexString;
            };
        };
    };
}

/**
 * Makes a payment for a subscription plan
 * Returns the transaction hash and block hash after finalization
 *
 * @param recipientAddress The address to receive the payment
 * @param amount Amount in TAO to send
 * @param options Transaction options including signer account
 * @returns Promise with transaction hash and block hash
 */
export async function makeSubscriptionPayment(
    api: ApiPromise,
    recipientAddress: string,
    amount: string | number,
    options: SubtensorTxOptions
): Promise<{ txHash: string; blockHash: string }> {
    const { account, onStatusChange } = options;

    try {
        // Convert TAO amount to RAO (smallest unit)
        const amountInRao = taoToRao(amount);

        // Create the transfer transaction
        let tx = api.tx.balances.transferAllowDeath(recipientAddress, amountInRao);

        // Update status to signing
        onStatusChange?.('signing', 'Please approve the transaction in your wallet');

        const signer = await getSigner(account, options.allAccounts);

        let tx_ = tx;
        if (account.proxy) {
            if (!account.proxy.delay) {
                tx = api.tx.proxy.proxy(account.address, account.proxy.forceProxyType, tx_);
            } else {
                tx = api.tx.proxy.announce(account.address, tx_.method.hash.toHex());
            }
        }

        const blockHash = await api.rpc.chain.getBlockHash();

        return new Promise((resolve, reject) => {
            let wasSignatureCompleted = false;
            let finalBlockHash = '';
            let txHash = '';
            let isResolved = false;
            let confirmTimeoutId: ReturnType<typeof setTimeout> | null = null;
            let inclusionGeneration = 0;

            // Reports 'inBlock', then resolves with 'finalized' once the
            // containing block is finalized
            // `generation` must be captured (++inclusionGeneration) synchronously
            // when the inclusion status arrives, so a retraction that lands
            // during any await in between stands this path down
            const finalizeAndResolve = async (inclusionBlockHash: string, generation: number) => {
                onStatusChange?.('inBlock', 'Transaction in a block, awaiting finalization...');
                const finalized = await waitForBlockFinalization(api, inclusionBlockHash);
                if (isResolved || generation !== inclusionGeneration) return;
                isResolved = true;
                if (finalized) {
                    onStatusChange?.('finalized', 'Transaction successful');
                    resolve({ txHash, blockHash: inclusionBlockHash });
                } else {
                    updateStatus(onStatusChange, 'error', FINALIZATION_FAILED_MESSAGE);
                    reject(new Error('Transaction finalization could not be confirmed'));
                }
            };

            tx.signAndSend(
                account.signer.address,
                {
                    signer,
                    era: 6,
                    blockHash,
                    withSignedTransaction: true,
                },
                async ({ status, events = [], dispatchError }) => {
                    if (status.isReady) {
                        wasSignatureCompleted = true;
                        if (!confirmTimeoutId) {
                            confirmTimeoutId = setTimeout(() => {
                                if (!isResolved) {
                                    isResolved = true;
                                    updateStatus(
                                        onStatusChange,
                                        'error',
                                        'Transaction confirmation timed out. The transaction may have expired.'
                                    );
                                    reject(new Error('Transaction confirmation timed out'));
                                }
                            }, TX_CONFIRM_TIMEOUT_MS);
                        }
                        if (account.proxy && account.proxy.delay) {
                            onStatusChange?.(
                                'announcing',
                                'Transaction signed and ready to announce'
                            );
                        } else {
                            onStatusChange?.(
                                'broadcasting',
                                'Transaction signed and ready to broadcast'
                            );
                        }
                    } else if (status.isBroadcast && wasSignatureCompleted) {
                        if (account.proxy && account.proxy.delay) {
                            onStatusChange?.(
                                'announcing',
                                'Transaction broadcasting to the network'
                            );
                        } else {
                            onStatusChange?.(
                                'broadcasting',
                                'Transaction broadcasting to the network'
                            );
                        }
                    } else if (
                        (status.isDropped || status.isInvalid || status.isUsurped) &&
                        !isResolved
                    ) {
                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                        isResolved = true;
                        updateStatus(
                            onStatusChange,
                            'error',
                            `Transaction ${status.type.toLowerCase()}: it was not included in a block.`
                        );
                        reject(new Error(`Transaction ${status.type}`));
                        return;
                    } else if (status.isRetracted && !isResolved) {
                        inclusionGeneration++;
                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                        confirmTimeoutId = setTimeout(() => {
                            if (!isResolved) {
                                isResolved = true;
                                updateStatus(
                                    onStatusChange,
                                    'error',
                                    'Transaction confirmation timed out. The transaction may have expired.'
                                );
                                reject(new Error('Transaction confirmation timed out'));
                            }
                        }, TX_CONFIRM_TIMEOUT_MS);
                        onStatusChange?.(
                            'broadcasting',
                            'Block was retracted, waiting for the transaction to be re-included...'
                        );
                    } else if (status.isInBlock && !isResolved) {
                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                        const generation = ++inclusionGeneration;
                        txHash = tx.hash.toString();

                        if (dispatchError) {
                            const errorMessage = processDispatchError(api, dispatchError);
                            isResolved = true;
                            updateStatus(
                                onStatusChange,
                                'error',
                                `Transaction failed: ${errorMessage}`
                            );
                            reject(new Error(`Transaction failed: ${errorMessage}`));
                            return;
                        }

                        if (account.proxy !== undefined && account.proxy.delay !== undefined) {
                            onStatusChange?.('announced', 'Transaction announced to the network');

                            // Save announcement to localStorage for later execution
                            const blockStartHash = status.asInBlock;
                            const blockStartHeader = await api.rpc.chain.getHeader(blockStartHash);
                            const blockStartNumber = blockStartHeader.number.toNumber();

                            saveAnnouncement({
                                callHash: tx_.method.hash.toHex(),
                                callData: tx_.method.toHex(),
                                real: account.address,
                                signerAddress: account.signer.address,
                                proxyType: account.proxy.forceProxyType || 'Any',
                                proxyDelay: account.proxy.delay || 0,
                                blockNumber: blockStartNumber,
                                timestamp: Date.now(),
                                txHash: txHash,
                            });

                            setTimeout(() => {
                                onStatusChange?.(
                                    'delay',
                                    `Waiting for Proxy Delay (${account.proxy!.delay!} blocks)`
                                );
                            }, 100);

                            const blockEndNumber = blockStartNumber + account.proxy!.delay!;

                            try {
                                await waitForBlock(
                                    api,
                                    blockEndNumber,
                                    (currBlockNumber: number) => {
                                        onStatusChange?.(
                                            'delay',
                                            `Waiting for Proxy Delay (${blockEndNumber - currBlockNumber} blocks...)`
                                        );
                                    },
                                    12_000 * (account.proxy!.delay! + 2)
                                );
                            } catch (error) {
                                if (
                                    error instanceof Error &&
                                    error.message.includes('Timeout waiting for block')
                                ) {
                                    // Check if the announcement block is reached
                                    const currBlockHash = await api.rpc.chain.getBlockHash();
                                    const currBlockNumber = (
                                        await api.rpc.chain.getHeader(currBlockHash)
                                    ).number.toNumber();
                                    if (currBlockNumber >= blockEndNumber) {
                                        // Great, continue
                                    } else {
                                        // Try once more
                                        await waitForBlock(
                                            api,
                                            blockEndNumber,
                                            (currBlockNumber: number) => {
                                                onStatusChange?.(
                                                    'delay',
                                                    `Waiting for Proxy Delay (${blockEndNumber - currBlockNumber} blocks...)`
                                                );
                                            },
                                            12_000 * (account.proxy!.delay! + 2)
                                        );
                                    }
                                } else {
                                    throw error;
                                }
                            }

                            const currBlockHash = await api.rpc.chain.getBlockHash();
                            // Create proxyAnnounced tx and send
                            const proxyAnnouncedTx = api.tx.proxy.proxyAnnounced(
                                account.signer.address,
                                account.address,
                                account.proxy!.forceProxyType,
                                tx_
                            );

                            proxyAnnouncedTx
                                .signAndSend(
                                    account.signer.address,
                                    {
                                        signer,
                                        era: 6,
                                        blockHash: currBlockHash,
                                        withSignedTransaction: true,
                                    },
                                    ({ status, events = [], dispatchError }) => {
                                        if (status.isReady) {
                                            wasSignatureCompleted = true;
                                            onStatusChange?.(
                                                'broadcasting',
                                                'Transaction signed and ready to broadcast'
                                            );
                                        } else if (status.isBroadcast && wasSignatureCompleted) {
                                            onStatusChange?.(
                                                'broadcasting',
                                                'Transaction broadcasting to the network'
                                            );
                                        } else if (status.isRetracted && !isResolved) {
                                            inclusionGeneration++;
                                            if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                                            confirmTimeoutId = setTimeout(() => {
                                                if (!isResolved) {
                                                    isResolved = true;
                                                    updateStatus(
                                                        onStatusChange,
                                                        'error',
                                                        'Transaction confirmation timed out. The transaction may have expired.'
                                                    );
                                                    reject(
                                                        new Error(
                                                            'Transaction confirmation timed out'
                                                        )
                                                    );
                                                }
                                            }, TX_CONFIRM_TIMEOUT_MS);
                                            onStatusChange?.(
                                                'broadcasting',
                                                'Block was retracted, waiting for the transaction to be re-included...'
                                            );
                                        } else if (status.isInBlock && !isResolved) {
                                            if (confirmTimeoutId) {
                                                clearTimeout(confirmTimeoutId);
                                            }
                                            const generation = ++inclusionGeneration;
                                            txHash = tx.hash.toString();

                                            // Check for transaction errors first
                                            if (dispatchError) {
                                                const errorMessage = processDispatchError(
                                                    api,
                                                    dispatchError
                                                );
                                                isResolved = true;
                                                updateStatus(
                                                    onStatusChange,
                                                    'error',
                                                    `Transaction failed: ${errorMessage}`
                                                );
                                                reject(
                                                    new Error(`Transaction failed: ${errorMessage}`)
                                                );
                                                return;
                                            }

                                            const proxyError = findProxyExecutionError(api, events);
                                            if (proxyError) {
                                                isResolved = true;
                                                updateStatus(onStatusChange, 'error', proxyError);
                                                reject(new Error(proxyError));
                                                return;
                                            }

                                            finalizeAndResolve(
                                                status.asInBlock.toString(),
                                                generation
                                            );
                                        }
                                    }
                                )
                                .catch(error => {
                                    updateStatus(onStatusChange, 'error', error.message);
                                    reject(error);
                                });
                        } else {
                            await finalizeAndResolve(status.asInBlock.toString(), generation);
                        }
                    }
                }
            ).catch(error => {
                if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                updateStatus(onStatusChange, 'error', error.message);
                reject(error);
            });
        });
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', `Error preparing payment: ${error.message}`);
        throw error;
    }
}

/**
 * Gets the estimated stake fee for a transaction from Subtensor runtime API
 *
 * @param originHotkeyNetuid Optional tuple of origin hotkey and netuid
 * @param originColdkey Origin coldkey address
 * @param destinationHotkeyNetuid Optional tuple of destination hotkey and netuid
 * @param destinationColdkey Destination coldkey address
 * @param amount Amount in RAO
 * @returns Promise resolving to the fee amount in RAO
 */
export async function getEstimatedStakeFee(
    api: ApiPromise,
    originHotkeyNetuid: [string, number] | null,
    originColdkey: string,
    destinationHotkeyNetuid: [string, number] | null,
    destinationColdkey: string,
    amount: number
): Promise<string> {
    try {
        // Convert amount to RAO if it's not already
        const amountInRao = taoToRao(amount);

        // Call the runtime API method with proper formatting to match backend expectations
        const feeInRao = await api.call.stakeInfoRuntimeApi.getStakeFee(
            originHotkeyNetuid,
            originColdkey,
            destinationHotkeyNetuid,
            destinationColdkey,
            amountInRao
        );

        return feeInRao.toString();
    } catch (error: any) {
        console.error('Error estimating stake fee:', error);
        throw new Error(`Failed to estimate stake fee: ${error.message}`);
    }
}

/**
 * Estimates the transaction weight fee for a given extrinsic.
 *
 * @param senderColdkey The coldkey address that will pay the fee.
 * @param operation The operation to estimate the fee for.
 * @param params The parameters for the operation.
 * @returns Promise resolving to the estimated fee amount in RAO as a string.
 */
export async function getTxnWeightFee(
    api: ApiPromise,
    senderColdkey: string,
    operation: SubtensorOperation,
    params: any
): Promise<string> {
    try {
        if (params.amount) params.amount = taoToRao(params.amount);
        if (params.limitPrice) params.limitPrice = taoToRao(params.limitPrice);
        const tx = createTransaction(api, operation, params);
        const paymentInfo = await tx.paymentInfo(senderColdkey);
        const feeInRao = paymentInfo.partialFee.toBigInt();
        return feeInRao.toString();
    } catch (error: any) {
        console.error('Error estimating transaction fee:', error);
        throw new Error(`Failed to estimate transaction fee: ${error.message}`);
    }
}

/**
 * Gets the tx weight fee for a staking/unstaking tx from a proxy account
 *
 * @param direction 'stake' or 'unstake'
 * @param hotkey The hotkey address
 * @param netuid The subnet ID
 * @param amount The amount of stake to stake/unstake (in TAO)
 * @returns Promise resolving to the fee amount in RAO
 */
export async function getProxyStakeTxnWeightFee(
    api: ApiPromise,
    senderColdkey: string,
    direction: 'stake' | 'unstake',
    hotkey: string,
    netuid: number,
    amount: number
): Promise<string> {
    try {
        let tx;
        if (direction === 'stake') {
            tx = api.tx.subtensorModule.addStakeLimit(
                hotkey,
                netuid,
                taoToRao(amount),
                taoToRao(1),
                false
            );
        } else {
            tx = api.tx.subtensorModule.removeStakeLimit(
                hotkey,
                netuid,
                taoToRao(amount),
                taoToRao(0),
                false
            );
        }
        const proxyTx = api.tx.proxy.proxy(senderColdkey, 'Staking', tx);
        const paymentInfo = await proxyTx.paymentInfo(senderColdkey);
        const feeInRao = paymentInfo.partialFee.toBigInt();
        return feeInRao.toString();
    } catch (error: any) {
        console.error('Error estimating transaction fee:', error);
        throw new Error(`Failed to estimate transaction fee: ${error.message}`);
    }
}

/**
 * Gets the total shares for a hotkey on a specific subnet
 *
 * @param hotkey The hotkey address
 * @param netuid The subnet ID
 * @returns Promise resolving to the total shares as a floating point number
 */
export async function getTotalHotkeyShares(
    api: ApiPromise,
    hotkey: string,
    netuid: number
): Promise<number> {
    try {
        const shares = await api.query.subtensorModule.totalHotkeySharesV2(hotkey, netuid);
        const result = fixedToFloat(shares);
        if (result == 0 || Number.isNaN(result)) {
            const alphav1 = await api.query.subtensorModule.totalHotkeyShares(hotkey, netuid);
            return fixedToFloat(alphav1);
        } else return result;
    } catch (error: any) {
        console.error('Error getting total hotkey shares:', error);
        throw new Error(`Failed to get total hotkey shares: ${error.message}`);
    }
}

/**
 * Gets the Alpha storage map
 *
 * @param coldkey The coldkey address
 * @param hotkey The hotkey address
 * @param netuid The subnet ID
 * @returns Promise resolving to the total alpha as a floating point number
 */
export async function getAlpha(
    api: ApiPromise,
    coldkey: string,
    hotkey: string,
    netuid: number
): Promise<number> {
    try {
        const alpha = await api.query.subtensorModule.alphaV2(hotkey, coldkey, netuid);
        const result = fixedToFloat(alpha);
        if (result == 0 || Number.isNaN(result)) {
            const alphav1 = await api.query.subtensorModule.alpha(hotkey, coldkey, netuid);
            return fixedToFloat(alphav1);
        } else return result;
    } catch (error: any) {
        console.error('Error getting alpha:', error);
        throw new Error(`Failed to get alpha: ${error.message}`);
    }
}

/**
 * Gets the TotalHotkeyAlpha storage map
 *
 * @param hotkey The hotkey address
 * @param netuid The subnet ID
 * @returns Promise resolving to the total alpha as a floating point number
 */
export async function getTotalHotkeyAlpha(
    api: ApiPromise,
    hotkey: string,
    netuid: number
): Promise<number> {
    try {
        const alpha = await api.query.subtensorModule.totalHotkeyAlpha(hotkey, netuid);
        return parseInt(alpha.toString()) / RAO_PER_TAO;
    } catch (error: any) {
        console.error('Error getting total hotkey alpha:', error);
        throw new Error(`Failed to get total hotkey alpha: ${error.message}`);
    }
}

/**
 * Gets the TotalHotkeyAlpha storage map entries
 *
 * @param hotkey The hotkey address
 * @returns Promise resolving to a list of [netuid: number, alpha_amount: number] tuples
 */
export async function getTotalHotkeyAlphaMapping(
    api: ApiPromise,
    hotkey: string
): Promise<[number, number][]> {
    try {
        const alpha = await api.query.subtensorModule.totalHotkeyAlpha.entries(hotkey);
        return alpha.map(([key, value]) => {
            const [_, netuid] = key.toHuman() as [string, string];
            return [Number(netuid), Number(value.toString()) / 10.0 ** 9] as [number, number];
        });
    } catch (error: any) {
        console.error('Error getting total hotkey alpha mapping:', error);
        throw new Error(`Failed to get total hotkey alpha mapping: ${error.message}`);
    }
}

/**
 * Gets the block reward
 *
 * @returns Promise resolving to the block reward
 */
export async function getBlockReward(api: ApiPromise): Promise<number> {
    try {
        return Number((await api.query.subtensorModule.blockEmission()).toString()) / 10 ** 9;
    } catch (error: any) {
        throw new Error(`Failed to get block reward: ${error.message}`);
    }
}

/**
 * Gets the Alpha balance for a coldkey/hotkey pair on a specific subnet
 * With retry logic to handle blockchain timing issues
 *
 * @param coldkey The coldkey address
 * @param hotkey The hotkey address
 * @param netuid The subnet ID
 * @returns Promise resolving to the alpha balance as a floating point number
 */
export async function getAlphaBalance(
    api: ApiPromise,
    coldkey: string,
    hotkey: string,
    netuid: number
): Promise<number> {
    try {
        // Get all values in parallel
        const [alpha, totalHotkeyShares, totalHotkeyAlpha] = await Promise.all([
            getAlpha(api, coldkey, hotkey, netuid),
            getTotalHotkeyShares(api, hotkey, netuid),
            getTotalHotkeyAlpha(api, hotkey, netuid),
        ]);

        // Check for invalid values
        if (typeof alpha !== 'number' || isNaN(alpha)) {
            console.warn('Invalid alpha value:', alpha);
            return 0;
        }
        if (typeof totalHotkeyShares !== 'number' || isNaN(totalHotkeyShares)) {
            console.warn('Invalid totalHotkeyShares value:', totalHotkeyShares);
            return 0;
        }
        if (typeof totalHotkeyAlpha !== 'number' || isNaN(totalHotkeyAlpha)) {
            console.warn('Invalid totalHotkeyAlpha value:', totalHotkeyAlpha);
            return 0;
        }
        // Handle division by zero
        if (totalHotkeyShares === 0) return 0;
        // Calculate the final balance
        const alphaBalance = (alpha / totalHotkeyShares) * totalHotkeyAlpha;
        // Validate the result
        if (isNaN(alphaBalance)) {
            console.warn('Calculated alphaBalance is NaN, returning 0');
            return 0;
        }
        return alphaBalance;
    } catch (error: any) {
        console.error('Error getting alpha balance:', error);
        return 0;
    }
}

export async function getColdkeyBalance(api: ApiPromise, coldkey: string): Promise<number> {
    if (!coldkey || !/^5[a-zA-Z0-9]{47}$/.test(coldkey)) {
        return 0;
    }

    try {
        const {
            data: { free },
        } = (await api.query.system.account(coldkey)) as any;
        const taoBalance = parseInt(free.toString()) / RAO_PER_TAO;

        return taoBalance;
    } catch (error: any) {
        console.error('Error getting coldkey balance:', error);
        throw new Error(`Failed to get coldkey balance: ${error.message}`);
    }
}

export async function getColdkeyBalanceRao(api: ApiPromise, coldkey: string): Promise<bigint> {
    if (!coldkey || !/^5[a-zA-Z0-9]{47}$/.test(coldkey)) {
        return BigInt(0);
    }

    try {
        const {
            data: { free },
        } = (await api.query.system.account(coldkey)) as any;
        return free.toBigInt();
    } catch (error: any) {
        console.error('Error getting coldkey balance rao:', error);
        throw new Error(`Failed to get coldkey balance rao: ${error.message}`);
    }
}

/**
 * Reads a coldkey's stake across subnets.
 *
 * Throws on failure. An empty array means "this coldkey has no stake", so it
 * must never stand in for a failed read — the UI would show a healthy wallet
 * with nothing staked and still offer to move funds.
 *
 * @throws {DataError} - If the stake info cannot be read
 */
export async function getStakeInfoForColdkey(
    api: ApiPromise,
    coldkey: string
): Promise<Array<{ netuid: number; stake: number; validator: string }>> {
    return callWithTimeout(
        async () => {
            const result = await api.call.stakeInfoRuntimeApi.getStakeInfoForColdkey(coldkey);
            const raw = (result.toJSON() as any[]).map((item: any) => ({
                netuid: item.netuid,
                stake: item.stake / RAO_PER_TAO,
                validator: item.hotkey,
                emission: item.emission / RAO_PER_TAO,
                drain: item.drain / RAO_PER_TAO,
                locked: item.locked / RAO_PER_TAO,
                taoEmission: item.taoEmission / RAO_PER_TAO,
            }));

            return raw.filter(item => item.stake > 0);
        },
        { source: 'stake info' }
    );
}

export async function getAggregatedStakeInfoForColdkey(
    api: ApiPromise,
    coldkey: string
): Promise<Array<{ netuid: number; stake: number; validators: string[] }>> {
    const stakeInfo = await getStakeInfoForColdkey(api, coldkey);

    const groupedData = stakeInfo.reduce(
        (acc: { [netuid: number]: { stake: number; validators: string[] } }, item) => {
            const netuid = item.netuid;
            const stake = item.stake;

            if (!acc[netuid]) {
                acc[netuid] = { stake: 0, validators: [] };
            }

            acc[netuid].stake += stake;
            acc[netuid].validators.push(item.validator);

            return acc;
        },
        {}
    );

    return Object.entries(groupedData).map(([netuid, data]) => ({
        netuid: parseInt(netuid),
        stake: data.stake,
        validators: data.validators,
    }));
}

export async function getCurrentBlockNumber(api: ApiPromise): Promise<number> {
    const blockHeader = await api.rpc.chain.getHeader();
    return blockHeader.number.toNumber();
}

/**
 * Fetch block details (hash, timestamp, extrinsic/event counts) directly from
 * the chain. Pass blockHash to pin the read to a specific fork; otherwise the
 * hash is resolved from the block number.
 */
export async function getBlockDetailedInfo(
    api: ApiPromise,
    blockNumber: number,
    blockHash?: string
): Promise<BlockDetailedInfo> {
    const hash = blockHash ?? (await api.rpc.chain.getBlockHash(blockNumber)).toHex();
    const [signedBlock, apiAt] = await Promise.all([api.rpc.chain.getBlock(hash), api.at(hash)]);
    const [eventCount, timestampMs] = await Promise.all([
        apiAt.query.system.eventCount(),
        apiAt.query.timestamp.now(),
    ]);

    return {
        block_number: blockNumber,
        block_hash: hash,
        timestamp: new Date(Number(timestampMs.toPrimitive())).toISOString(),
        events_count: Number(eventCount.toPrimitive()),
        extrinsics_count: signedBlock.block.extrinsics.length,
    };
}

export async function getFinalizedBlockNumber(api: ApiPromise): Promise<number> {
    const finalizedHash = await api.rpc.chain.getFinalizedHead();
    const header = await api.rpc.chain.getHeader(finalizedHash);
    return header.number.toNumber();
}

// The indexer stores modules as PascalCase and functions as snake_case;
// polkadot.js metadata uses camelCase for both
const toPascalCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const toSnakeCase = (s: string) => s.replace(/([A-Z])/g, '_$1').toLowerCase();

/**
 * Execution verdict per extrinsic index from a block's system events, as the
 * indexer API reports it: true for ExtrinsicSuccess, false for
 * ExtrinsicFailed, absent when the block has neither for that index.
 */
export function extrinsicSuccessByIndex(eventRecords: unknown): Map<number, boolean> {
    const successByIndex = new Map<number, boolean>();
    for (const record of eventRecords as any[]) {
        if (!record.phase?.isApplyExtrinsic || record.event?.section !== 'system') continue;
        if (record.event.method === 'ExtrinsicSuccess') {
            successByIndex.set(record.phase.asApplyExtrinsic.toNumber(), true);
        } else if (record.event.method === 'ExtrinsicFailed') {
            successByIndex.set(record.phase.asApplyExtrinsic.toNumber(), false);
        }
    }
    return successByIndex;
}

/**
 * Decode a block's extrinsics directly from the chain into the shape the
 * indexer API returns, so blocks that are not yet indexed (or not yet
 * finalized) can still be displayed. Pass blockHash to pin the read to a
 * specific fork; otherwise the hash is resolved from the block number.
 */
export async function getBlockExtrinsics(
    api: ApiPromise,
    blockNumber: number,
    blockHash?: string,
    // Also read the block's events for each extrinsic's `success`. Off by
    // default: callers that only match a hash, or that fetch the events
    // themselves, don't pay for a full-block event decode.
    options: { withStatus?: boolean } = {}
): Promise<Extrinsic[]> {
    let hash = blockHash;
    if (hash === undefined) {
        const hashCodec = await api.rpc.chain.getBlockHash(blockNumber);
        if (hashCodec.isEmpty) {
            throw new Error(`Block ${blockNumber} not found on chain`);
        }
        hash = hashCodec.toHex();
    }
    const [signedBlock, apiAt] = await Promise.all([api.rpc.chain.getBlock(hash), api.at(hash)]);
    // The status column is decoration: a failed events read must not fail
    // the extrinsics load, it just leaves every verdict unknown
    const [timestampMs, successByIndex] = await Promise.all([
        apiAt.query.timestamp.now(),
        options.withStatus
            ? apiAt.query.system
                  .events()
                  .then(extrinsicSuccessByIndex)
                  .catch((err: unknown) => {
                      console.warn(`Failed to read events for block ${blockNumber}:`, err);
                      return new Map<number, boolean>();
                  })
            : Promise.resolve(new Map<number, boolean>()),
    ]);
    const timestamp = new Date(Number(timestampMs.toPrimitive())).toISOString();

    return signedBlock.block.extrinsics.map((ext, index) => ({
        timestamp,
        block_number: blockNumber,
        address: ext.isSigned ? ext.signer.toString() : '',
        raw_signature: ext.isSigned ? JSON.stringify(ext.signature.toHuman()) : 'null',
        call_module: toPascalCase(ext.method.section),
        call_function: toSnakeCase(ext.method.method),
        extrinsic_index: index,
        extrinsic_hash: ext.hash.toHex(),
        extrinsic_length: ext.encodedLength,
        call_args: ext.method.args.map((arg, i) => {
            const argMeta = ext.method.meta.args[i];
            return {
                name: argMeta ? argMeta.name.toString() : `arg${i}`,
                type_: argMeta
                    ? argMeta.typeName.isSome
                        ? argMeta.typeName.unwrap().toString()
                        : argMeta.type.toString()
                    : '',
                value: JSON.stringify(arg.toHuman()),
            };
        }),
        call_raw: ext.method.toHex(),
        success: successByIndex.get(index) ?? null,
    }));
}

/**
 * Search the most recent `depth` blocks on chain for an extrinsic hash, so a
 * newly submitted extrinsic can be displayed before the indexer has it.
 * Returns null when the scan completes without a match; throws on RPC
 * failures so callers can tell "not there" apart from "couldn't look".
 */
export async function findExtrinsicInRecentBlocks(
    api: ApiPromise,
    extrinsicHash: string,
    depth = 3
): Promise<{ extrinsic: Extrinsic; blockNumber: number; blockHash: string } | null> {
    const head = await getCurrentBlockNumber(api);
    const target = extrinsicHash.toLowerCase();
    for (let blockNumber = head; blockNumber > head - depth && blockNumber >= 0; blockNumber--) {
        const hashCodec = await api.rpc.chain.getBlockHash(blockNumber);
        if (hashCodec.isEmpty) continue;
        const blockHash = hashCodec.toHex();
        const extrinsics = await getBlockExtrinsics(api, blockNumber, blockHash);
        const match = extrinsics.find(e => e.extrinsic_hash.toLowerCase() === target);
        if (match) {
            return { extrinsic: match, blockNumber, blockHash };
        }
    }
    return null;
}

/**
 * Decode the events emitted for a single extrinsic directly from the chain
 * into the shape the indexer API returns, so an extrinsic that is not yet
 * indexed can still show its execution status and events.
 */
export async function getExtrinsicChainEvents(
    api: ApiPromise,
    blockHash: string,
    extrinsicIndex: number
): Promise<Array<Record<string, number | boolean | string | null>>> {
    const apiAt = await api.at(blockHash);
    const [records, timestampMs] = await Promise.all([
        apiAt.query.system.events(),
        apiAt.query.timestamp.now(),
    ]);
    const timestamp = new Date(Number(timestampMs.toPrimitive())).toISOString();

    const out: Array<Record<string, number | boolean | string | null>> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const record of records as unknown as any[]) {
        if (!record.phase?.isApplyExtrinsic) continue;
        if (record.phase.asApplyExtrinsic.toNumber() !== extrinsicIndex) continue;

        const { event } = record;
        const row: Record<string, number | boolean | string | null> = {
            event_name: event.method,
            timestamp,
            extrinsic_idx: extrinsicIndex,
        };

        if (event.section === 'system' && event.method === 'ExtrinsicFailed') {
            // Match the indexer's ExtrinsicFailed shape (an `item` field with
            // dispatch_error.Module) so error parsing works on chain data too
            const dispatchError = event.data[0];
            let errJson: unknown;
            if (dispatchError?.isModule) {
                const mod = dispatchError.asModule;
                errJson = { Module: { index: mod.index.toNumber(), error: mod.error.toHex() } };
            } else {
                errJson = (dispatchError?.toHuman?.() as unknown) ?? null;
            }
            row.item = JSON.stringify({ dispatch_error: errJson });
        } else {
            const names: string[] | null = event.data.names ?? null;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            event.data.forEach((value: any, i: number) => {
                const name = names?.[i] ? toSnakeCase(names[i]) : `param_${i}`;
                const prim = value?.toPrimitive?.() ?? null;
                row[name] = prim !== null && typeof prim === 'object' ? JSON.stringify(prim) : prim;
            });
        }
        out.push(row);
    }
    return out;
}

/**
 * Get top 5 subnets that are eligible for deregistration
 * @param api
 * @returns Promise resolving to the top 5 subnets that are eligible for deregistration
 */
export async function getTop5DeregSubnets(
    api: ApiPromise
): Promise<{ currentBlockNumber: number; eligibleSubnets: any[] }> {
    try {
        const [currentBlockNumber, results] = await Promise.all([
            getCurrentBlockNumber(api),
            api.call.subnetInfoRuntimeApi.getAllDynamicInfo(),
        ]);
        const dynamicInfos: any[] = results.toHuman() as any[];

        const ageThreshold = 875833.33333; // 4 months in blocks

        const deregEligibleSubnets = dynamicInfos
            .filter(subnet => {
                const registeredAt = parseInt(subnet.networkRegisteredAt.replace(/,/g, ''));
                const subnetAge = currentBlockNumber - registeredAt;

                return subnetAge > ageThreshold && Number(subnet.netuid) !== 0;
            })
            .map(subnet => {
                const movingPriceBits = parseInt(
                    subnet.movingPrice?.bits?.replace(/,/g, '') || '0'
                );
                const emaPrice = movingPriceBits / Math.pow(2, 32);

                return {
                    ...subnet,
                    emaPrice,
                    age:
                        currentBlockNumber - parseInt(subnet.networkRegisteredAt.replace(/,/g, '')),
                };
            })
            .sort((a, b) => a.emaPrice - b.emaPrice) // Sort by EMA price ASC
            .slice(0, 5); // Take top 5

        return {
            currentBlockNumber,
            eligibleSubnets: deregEligibleSubnets,
        };
    } catch (error: any) {
        console.error('Error getting dereg subnets:', error);
        throw new Error(`Failed to get dereg subnets: ${error.message}`);
    }
}

/**
 * Returns a list of neurons for a given netuid
 * @param api The Subtensor API
 * @param netuid The netuid to get neurons for
 * @returns A list of neurons for the given netuid
 */
export async function getNeuronsLite(api: ApiPromise, netuid: number): Promise<any[]> {
    if (netuid < 0) {
        throw new Error(`Invalid netuid ${netuid}`);
    }
    try {
        const neurons = await api.call.neuronInfoRuntimeApi.getNeuronsLite(netuid);
        return neurons.toJSON() as any[];
    } catch (error) {
        console.error('Error calling neuronInfoRuntimeApi.getNeuronsLite:', error);
        return [];
    }
}

/**
 * Custom function for DetailedValidatorPage
 * Fetches all neurons matching the specified hotkeys across all 128 subnets in parallel.
 * Returns a flat array of neurons with blockRegisteredAt data included.
 * @param api The Subtensor API instance
 * @param hotkeys Map of netuid to array of hotkeys to search for in that subnet
 * @returns Promise resolving to flat array of matching neurons with registration data
 */
export async function getNeuronsForMultipleHotkeys(
    api: ApiPromise,
    hotkeys: Map<number, string[]>
): Promise<any[]> {
    const promises = Array.from({ length: 128 }, async (_, i) => {
        const netuid = i + 1;
        try {
            const neurons = await getNeuronsLite(api, netuid);
            return (
                neurons.filter((neuron: any) => hotkeys.get(netuid)?.includes(neuron.hotkey)) || []
            );
        } catch (error) {
            console.warn(`Skipping subnet ${netuid}:`, error);
            return null;
        }
    });

    const results = await Promise.allSettled(promises);
    const aggregatedNeurons = results
        .filter(
            result =>
                result.status === 'fulfilled' && result.value !== null && result.value.length > 0
        )
        .flatMap(result => (result as PromiseFulfilledResult<any>).value); // Flatten the arrays

    // Fetch blockRegisteredAt for each neuron
    const blockRegisteredPromises = aggregatedNeurons.map(neuron => {
        const netuid = Number(neuron.netuid);
        const uid = Number(neuron.uid);

        return api.query.subtensorModule
            .blockAtRegistration(netuid, uid)
            .then(blockRegistered => ({
                neuron,
                blockRegisteredAt: blockRegistered.toHuman(),
            }))
            .catch(error => {
                console.warn(
                    `Failed to get blockRegisteredAt for netuid ${netuid}, uid ${uid}:`,
                    error
                );
                return {
                    neuron,
                    blockRegisteredAt: null,
                };
            });
    });

    // Wait for all blockRegisteredAt queries to complete
    const blockRegisteredResults = await Promise.allSettled(blockRegisteredPromises);

    // Append blockRegisteredAt to each neuron object
    const neuronsWithBlockRegistered = blockRegisteredResults
        .map(result => {
            if (result.status === 'fulfilled') {
                return {
                    ...result.value.neuron,
                    blockRegisteredAt: result.value.blockRegisteredAt,
                };
            }
            // If failed, return neuron without blockRegisteredAt
            return result.reason?.neuron || null;
        })
        .filter(neuron => neuron !== null);

    return neuronsWithBlockRegistered;
}

/**
 * Strict variant of getNeuronsForMultipleHotkeys: fetches the given hotkeys'
 * neurons across every existing subnet and THROWS when any subnet read fails,
 * instead of silently dropping it — a dropped subnet would render a real
 * registration as "not registered".
 *
 * Returns a flat neuron array (no blockAtRegistration enrichment).
 */
export async function getNeuronsForHotkeysStrict(
    api: ApiPromise,
    hotkeys: string[]
): Promise<any[]> {
    const hotkeySet = new Set(hotkeys);
    // Enumerate the netuids that actually exist (after a dissolve they need
    // not be contiguous, so a 1..count range could miss one); root (0) has no
    // neurons.
    const networkEntries = await api.query.subtensorModule.networksAdded.entries();
    const netuids = networkEntries
        .filter(([, added]) => added.toString() === 'true')
        .map(([key]) => (key.args[0] as any).toNumber() as number)
        .filter(netuid => netuid !== 0);
    const perSubnet = await Promise.all(
        netuids.map(async netuid => {
            const neurons = await api.call.neuronInfoRuntimeApi.getNeuronsLite(netuid);
            return (neurons.toJSON() as any[]).filter(neuron => hotkeySet.has(neuron.hotkey));
        })
    );
    return perSubnet.flat();
}

export async function getDelegateInfo(api: ApiPromise, hotkey: string): Promise<any> {
    if (!hotkey || !/^5[a-zA-Z0-9]{47}$/.test(hotkey)) {
        throw new Error(`Invalid hotkey ${hotkey}`);
    }
    try {
        const delegateInfo = await api.call.delegateInfoRuntimeApi.getDelegate(hotkey);
        const rawData = delegateInfo.toJSON() as any;

        // Transform the data according to specifications
        return {
            delegateSs58: rawData.delegateSs58,
            take: Number(rawData.take) / 65535,
            nominators: rawData.nominators?.length || 0,
            ownerSs58: rawData.ownerSs58,
            registrations: rawData.registrations?.map((reg: string) => parseInt(reg)) || [],
            validatorPermits:
                rawData.validatorPermits?.map((permit: string) => parseInt(permit)) || [],
        };
    } catch (error) {
        console.error('Error calling delegateInfoRuntimeApi.getDelegate:', error);
        return null;
    }
}

/**
 * Moves stake from one hotkey/subnet to a different hotkey and/or subnet.
 *
 * @param origin_hotkey The SS58 address of the source hotkey
 * @param destination_hotkey The SS58 address of the destination hotkey
 * @param origin_netuid The netuid of the source subnet
 * @param destination_netuid The netuid of the destination subnet
 * @param amount Amount of stake to move (in TAO)
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function moveStake(
    api: ApiPromise,
    origin_hotkey: string,
    destination_hotkey: string,
    origin_netuid: string,
    destination_netuid: string,
    amount: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        const amountInRao = taoToRao(amount);
        const tx = api.tx.subtensorModule.moveStake(
            origin_hotkey,
            destination_hotkey,
            origin_netuid,
            destination_netuid,
            amountInRao
        );

        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Moves stake to a different hotkey and/or subnet with price protection.
 * Same as moveStake, but the chain rejects (or partially fills, when allowed)
 * the move once the effective price passes limitPrice. Use this for any
 * cross-hotkey move; plain moveStake has no limit and is open to sandwiching.
 *
 * @param origin_hotkey The SS58 address of the source hotkey
 * @param destination_hotkey The SS58 address of the destination hotkey
 * @param origin_netuid The netuid of the source subnet
 * @param destination_netuid The netuid of the destination subnet
 * @param amount Amount of stake to move (in source alpha, TAO units)
 * @param limitPrice The limit price in RAO, as for swapStakeLimit
 * @param allowPartial Whether to fill up to the limit instead of failing
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function moveStakeLimit(
    api: ApiPromise,
    origin_hotkey: string,
    destination_hotkey: string,
    origin_netuid: string,
    destination_netuid: string,
    amount: number,
    limitPrice: number,
    allowPartial: boolean,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        const amountInRao = taoToRao(amount);
        const tx = api.tx.subtensorModule.moveStakeLimit(
            origin_hotkey,
            destination_hotkey,
            origin_netuid,
            destination_netuid,
            amountInRao,
            limitPrice,
            allowPartial
        );

        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Moves stake from one hotkey/subnet to a different hotkey and/or subnet.
 *
 * @param origin_hotkey The SS58 address of the source hotkey
 * @param origin_netuid The netuid of the source subnet
 * @param destination_netuid The netuid of the destination subnet
 * @param amount Amount of stake to move (in TAO)
 * @param limitPrice The limit price of the stake
 * @param allowPartial Whether to allow partial stake if price limit is hit
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function swapStakeLimit(
    api: ApiPromise,
    hotkey: string,
    origin_netuid: string,
    destination_netuid: string,
    amount: number,
    limitPrice: number,
    allowPartial: boolean,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        const amountInRao = taoToRao(amount);
        const tx = api.tx.subtensorModule.swapStakeLimit(
            hotkey,
            origin_netuid,
            destination_netuid,
            amountInRao,
            limitPrice,
            allowPartial
        );

        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Same hotkey; transfers stake to a different coldkey and/or subnet
 *
 * @param destination_coldkey The SS58 address of the destination coldkey
 * @param hotkey the hotkey assoicated with the state
 * @param origin_netuid the netuid of the source subnet
 * @param destination_netuid the netuid of the destination subnet
 * @param alpha_amount the amount of stake to transfer
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function transferStake(
    api: ApiPromise,
    destination_coldkey: string,
    hotkey: string,
    origin_netuid: string,
    destination_netuid: string,
    alpha_amount: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        const amountInRao = taoToRao(alpha_amount);
        const tx = api.tx.subtensorModule.transferStake(
            destination_coldkey,
            hotkey,
            origin_netuid,
            destination_netuid,
            amountInRao
        );

        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Transfers stake from one coldkey to another coldkey with different hotkeys across subnets
 * This combines moveStake and transferStake in a batch transaction
 *
 * @param destination_coldkey The SS58 address of the destination coldkey
 * @param origin_hotkey The source hotkey associated with the stake
 * @param destination_hotkey The destination hotkey to receive the stake
 * @param origin_netuid The netuid of the source subnet
 * @param destination_netuid The netuid of the destination subnet
 * @param alpha_amount The amount of stake to transfer
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function batchCrossHotkeysTransfer(
    api: ApiPromise,
    destination_coldkey: string,
    origin_hotkey: string,
    destination_hotkey: string,
    origin_netuid: string,
    destination_netuid: string,
    alpha_amount: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        const amountInRao = taoToRao(alpha_amount);

        // First transaction: moveStake to move stake to the same coldkey but different hotkey
        const moveStakeTx = api.tx.subtensorModule.moveStake(
            origin_hotkey,
            destination_hotkey,
            origin_netuid,
            destination_netuid,
            amountInRao
        );

        // Second transaction: transferStake to move stake to the destination coldkey but same hotkey
        const transferStakeTx = api.tx.subtensorModule.transferStake(
            destination_coldkey,
            destination_hotkey,
            origin_netuid,
            destination_netuid,
            amountInRao
        );

        // Combine both transactions in a batch
        const batchTx = api.tx.utility.batchAll([moveStakeTx, transferStakeTx]);

        return await signAndSendTransaction(api, batchTx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Batched unstake from multiple validators across multiple subnets
 *
 * @param unstakeRequests Array of unstake requests
 * @param options Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function batchUnstakeMultipleSubnets(
    api: ApiPromise,
    unstakeRequests: {
        netuid: number;
        hotkey: string;
        amount: string | number;
        limitPrice: string | number;
        allowPartial: boolean;
    }[],
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        const transactions = unstakeRequests.map(req => {
            const amountInRao = taoToRao(req.amount);

            return createTransaction(api, 'unstake_full_limit', {
                hotkey: req.hotkey,
                netuid: req.netuid,
                amount: amountInRao,
                limitPrice: '0',
            });
        });

        const batchTx = createTransaction(api, 'batch', {
            transactions,
        });

        return signAndSendTransaction(api, batchTx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Validates TAO amount against user's available balance
 *
 * @param taoAmount - Amount to validate
 * @param availableBalance - User's available balance
 * @returns Validation result with warnings
 */
export function validateTaoAmount(
    taoAmount: number,
    availableBalance: number
): {
    isValid: boolean;
    error?: string;
    warning?: string;
} {
    if (!taoAmount || taoAmount <= 0) {
        return {
            isValid: false,
            error: 'TAO amount must be greater than 0',
        };
    }

    if (taoAmount > availableBalance) {
        return {
            isValid: false,
            error: `${taoAmount} exceeds available balance (${availableBalance.toFixed(6)})`,
        };
    }

    if (taoAmount > availableBalance * 0.9) {
        return {
            isValid: true,
            warning: `You are authorizing ${((taoAmount / availableBalance) * 100).toFixed(1)}% of your available balance`,
        };
    }

    return { isValid: true };
}

/**
 * Creates and submits a combined transaction that includes both consent message and proxy.addProxy
 * Uses system.remarkWithEvent to embed the consent message on-chain alongside the proxy setup
 *
 * @param proxyAccountAddress - The address of the proxy account to add
 * @param proxyType - The type of proxy (should be "Staking")
 * @param delay - The delay in blocks (should be 0 for immediate proxy)
 * @param consentMessage - The consent message to embed on-chain
 * @param options - Transaction options including signer account
 * @returns Promise resolving to transaction hash if successful
 */
export async function addStakingProxyWithConsent(
    api: ApiPromise,
    proxyAccountAddress: string,
    proxyType: string,
    delay: number,
    consentMessage: string,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        // Validate inputs
        if (!proxyAccountAddress || proxyAccountAddress.length < 47) {
            throw new Error('Invalid proxy account address');
        }

        if (proxyType !== 'Staking') {
            throw new Error('Only "Staking" proxy type is supported');
        }

        if (delay < 0) {
            throw new Error('Delay must be zero or greater');
        }

        if (!consentMessage || consentMessage.trim().length === 0) {
            throw new Error('Consent message is required');
        }

        // Initialize API

        // Convert the full consent message to proper hex format for system.remarkWithEvent
        // Use TextEncoder for browser compatibility
        const encoder = new TextEncoder();
        const consentBytes = encoder.encode(consentMessage);
        const consentHex =
            '0x' +
            Array.from(consentBytes)
                .map(b => b.toString(16).padStart(2, '0'))
                .join('');

        // Create remark transaction to embed consent message on-chain
        const remarkTx = api.tx.system.remarkWithEvent(consentHex);

        // Create the proxy.addProxy transaction
        const proxyTx = api.tx.proxy.addProxy(proxyAccountAddress, proxyType, delay);

        // Combine both transactions into a single batch
        // This ensures both the consent and proxy setup happen atomically
        const batchTx = api.tx.utility.batchAll([remarkTx, proxyTx]);

        // Sign and send the combined transaction
        return await signAndSendTransaction(api, batchTx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', `Error adding proxy with consent: ${error.message}`);
        throw error;
    }
}

/**
 * Checks if a proxy relationship exists between controller and proxy accounts
 *
 * @param controllerAccount - The controller account address
 * @param proxyAccount - The proxy account address
 * @returns Promise resolving to boolean indicating if proxy exists
 */
export async function checkProxyExists(
    api: ApiPromise,
    controllerAccount: string,
    proxyAccount: string
): Promise<boolean> {
    try {
        // Query the proxy storage to check if the relationship exists
        const proxies = await api.query.proxy.proxies(controllerAccount);

        // proxies returns a tuple: [Vec<ProxyDefinition>, BalanceOf]
        // We need to check the first element (the Vec<ProxyDefinition>)
        const proxyDefinitions = (proxies as any)[0];

        // Check if our proxy account exists in the list
        for (const proxyDef of proxyDefinitions) {
            if ((proxyDef as any).delegate.toString() === proxyAccount) {
                return true;
            }
        }

        return false;
    } catch (error) {
        console.error('Error checking proxy existence:', error);
        return false;
    }
}

export interface OnChainProxy {
    proxyType: string;
    delay: number;
}

export interface OnChainProxyFull extends OnChainProxy {
    delegate: string;
}

export async function queryAllProxiesForAccount(
    api: ApiPromise,
    realAddress: string
): Promise<OnChainProxyFull[]> {
    try {
        const proxies = await api.query.proxy.proxies(realAddress);
        const defs = (proxies as any)[0];
        const results: OnChainProxyFull[] = [];
        for (const d of defs) {
            results.push({
                delegate: (d as any).delegate.toString(),
                proxyType: (d as any).proxyType.toString(),
                delay: (d as any).delay.toNumber(),
            });
        }
        return results;
    } catch (error) {
        console.warn('[queryAllProxiesForAccount]', error);
        return [];
    }
}

export async function queryProxyRelationships(
    api: ApiPromise,
    realAddress: string,
    delegateAddress: string
): Promise<OnChainProxy[]> {
    try {
        const proxies = await api.query.proxy.proxies(realAddress);
        const proxyDefinitions = (proxies as any)[0];
        const results: OnChainProxy[] = [];
        for (const proxyDef of proxyDefinitions) {
            if ((proxyDef as any).delegate.toString() === delegateAddress) {
                results.push({
                    proxyType: (proxyDef as any).proxyType.toString(),
                    delay: (proxyDef as any).delay.toNumber(),
                });
            }
        }
        return results;
    } catch (error) {
        console.warn('[queryProxyRelationships]', error);
        return [];
    }
}

export async function transferTaoToAccount(
    api: ApiPromise,
    recipientAddress: string,
    amount: number,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const tx = api.tx.balances.transferKeepAlive(recipientAddress, taoToRao(amount));

        const txHash = await signAndSendTransaction(api, tx, options.account, options);
        return txHash;
    } catch (error) {
        throw error;
    }
}

/**
 * Creates and submits a batch transaction to fund both a proxy account and the platform revenue account
 *
 * This function creates two transfer transactions in a single batch:
 * 1. Transfers TAO to the specified recipient address (proxy account)
 * 2. Transfers TAO to the platform fee recipient address (revenue account)
 *
 * The batch ensures both transfers happen atomically - either both succeed or both fail.
 *
 * @param proxyAddress - The address of the proxy account to receive the funding
 * @param amountToProxy - The amount of TAO to transfer to the proxy account
 * @param amountRevenue - The amount of TAO to transfer to the platform revenue account
 * @param options - Transaction options including the signer account and status callbacks
 * @returns Promise resolving to the transaction hash if successful
 *
 */
export async function fundProxyAccountAndRevenueAccount(
    api: ApiPromise,
    proxyAddress: string,
    amountToProxy: number,
    amountRevenue: number,
    options: SubtensorTxOptions
): Promise<string> {
    const transactions = [];
    if (amountToProxy > 0) {
        transactions.push(
            api.tx.balances.transferAllowDeath(proxyAddress, taoToRao(amountToProxy))
        );
    }
    transactions.push(
        api.tx.balances.transferAllowDeath(PLATFORM_FEE_RECIPIENT, taoToRao(amountRevenue))
    );

    return signAndSendTransaction(
        api,
        api.tx.utility.batchAll(transactions),
        options.account,
        options
    );
}

export async function revokeProxy(
    api: ApiPromise,
    proxyAccountAddress: string,
    proxyType: string,
    delay: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;
    try {
        const tx = api.tx.proxy.removeProxy(proxyAccountAddress, proxyType, delay);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', `Error removing proxy: ${error.message}`);
        throw error;
    }
}

export async function revokeProxiesBatch(
    api: ApiPromise,
    proxies: { delegate: string; proxyType: string; delay: number }[],
    options: SubtensorTxOptions
): Promise<string> {
    const { onStatusChange } = options;
    try {
        if (proxies.length === 1) {
            const p = proxies[0];
            return await revokeProxy(api, p.delegate, p.proxyType, p.delay, options);
        }
        const txs = proxies.map(p => api.tx.proxy.removeProxy(p.delegate, p.proxyType, p.delay));
        const batchTx = api.tx.utility.batchAll(txs);
        return await signAndSendTransaction(api, batchTx, options.account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', `Error revoking proxies: ${error.message}`);
        throw error;
    }
}

export async function estimateRevokeProxyFee(
    api: ApiPromise,
    signerAddress: string,
    proxiesToRemove: { delegate: string; proxyType: string; delay: number }[],
    totalProxiesOnChain: number
): Promise<{ fee: bigint; depositRefund: bigint }> {
    let tx;
    if (proxiesToRemove.length === 1) {
        const p = proxiesToRemove[0];
        tx = api.tx.proxy.removeProxy(p.delegate, p.proxyType, p.delay);
    } else {
        const txs = proxiesToRemove.map(p =>
            api.tx.proxy.removeProxy(p.delegate, p.proxyType, p.delay)
        );
        tx = api.tx.utility.batchAll(txs);
    }
    const paymentInfo = await tx.paymentInfo(signerAddress);
    const fee = paymentInfo.partialFee.toBigInt();

    const depositFactor = (api.consts.proxy.proxyDepositFactor as any).toBigInt();
    const depositBase = (api.consts.proxy.proxyDepositBase as any).toBigInt();
    const removingAll = proxiesToRemove.length >= totalProxiesOnChain;
    const depositRefund = removingAll
        ? depositBase + depositFactor * BigInt(proxiesToRemove.length)
        : depositFactor * BigInt(proxiesToRemove.length);

    return { fee, depositRefund };
}

export async function addProxyRelationship(
    api: ApiPromise,
    delegateAddress: string,
    proxyType: string,
    delay: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { onStatusChange } = options;
    try {
        const tx = api.tx.proxy.addProxy(delegateAddress, proxyType, delay);
        return await signAndSendTransaction(api, tx, options.account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', `Error creating proxy: ${error.message}`);
        throw error;
    }
}

export async function estimateAddProxyFee(
    api: ApiPromise,
    signerAddress: string,
    delegateAddress: string,
    proxyType: string,
    delay: number
): Promise<{ fee: bigint; deposit: bigint }> {
    const tx = api.tx.proxy.addProxy(delegateAddress, proxyType, delay);
    const paymentInfo = await tx.paymentInfo(signerAddress);
    const fee = paymentInfo.partialFee.toBigInt();

    const depositBase = (api.consts.proxy.proxyDepositBase as any).toBigInt();
    const depositFactor = (api.consts.proxy.proxyDepositFactor as any).toBigInt();
    return { fee, deposit: depositBase + depositFactor };
}

/**
 * Checks the child keys for a given address and netuid.
 * Returns an array of [proportion: number, childKey: AccountId32] tuples
 *
 * @param address - Validator hotkey
 * @param netuid - Subnet ID
 * @returns An array of [number, AccountId32] tuples
 * Example return:
 * [
 *   [0.99999, "5G1NjW9YhXLadMWajvTkfcJy6up3yH2q1YzMXDTi6ijanChe"]
 * ]
 */
export async function checkChildKeys(
    api: ApiPromise,
    address: string,
    netuid: number
): Promise<[number, string][]> {
    // Query returns Vec<(u64, AccountId32)>
    const result = await api.query.subtensorModule.childKeys(address, netuid);

    return (result as unknown as any[]).map((tuple: any) => {
        // tuple: [u64, AccountId32]
        const u64 = Number(BigInt(tuple[0].toString())) / Number(BigInt('18446744073709551615'));
        const accountId = tuple[1].toString();
        return [u64, accountId] as [number, string];
    });
}

const U64_MAX = BigInt('18446744073709551615');

/** One child-hotkey share as stored on chain: the exact u64 plus its decimal. */
export interface ChildKeyShare {
    child: string;
    /** Normalized u64 proportion (0..2^64-1) as a decimal string — exact. */
    rawU64: string;
    /** rawU64 / (2^64-1); lossy, for display only. */
    proportion: number;
}

function decodeChildShares(tuples: any[]): ChildKeyShare[] {
    return tuples.map((tuple: any) => {
        const rawU64 = BigInt(tuple[0].toString()).toString();
        return {
            child: tuple[1].toString(),
            rawU64,
            proportion: Number(BigInt(rawU64)) / Number(U64_MAX),
        };
    });
}

/**
 * Like checkChildKeys, but keeps each share's exact on-chain u64 so an editor
 * can resubmit untouched rows without a lossy float round-trip.
 */
export async function getChildKeysDetailed(
    api: ApiPromise,
    hotkey: string,
    netuid: number
): Promise<ChildKeyShare[]> {
    const result = await api.query.subtensorModule.childKeys(hotkey, netuid);
    return decodeChildShares(result as unknown as any[]);
}

/**
 * Gets the pending (not yet applied) child-key update for a hotkey on a
 * subnet. set_children stages its child set here until the cooldown block,
 * when the chain moves it into ChildKeys.
 *
 * Storage key order is (netuid, parent) — the REVERSE of ChildKeys.
 *
 * @param hotkey - Parent validator hotkey
 * @param netuid - Subnet ID
 * @returns The staged child set (exact u64 shares) and the block
 *          it applies at, or null when no update is pending — the storage
 *          default ([], 0) means "nothing staged", while an empty vec with a
 *          future block is a pending CLEAR of all children.
 */
export async function getPendingChildKeys(
    api: ApiPromise,
    hotkey: string,
    netuid: number
): Promise<{ children: ChildKeyShare[]; cooldownBlock: number } | null> {
    const result = await api.query.subtensorModule.pendingChildKeys(netuid, hotkey);
    const [rawChildren, rawCooldown] = result as unknown as [any[], any];
    const cooldownBlock = Number(rawCooldown.toString());
    const children = decodeChildShares(rawChildren);
    if (children.length === 0 && cooldownBlock === 0) {
        return null;
    }
    return { children, cooldownBlock };
}

/**
 * Gets the child key take for a given address and netuid.
 *
 * @param address - Validator hotkey
 * @param netuid - Subnet ID
 * @returns A decimal number
 * Example return: 0.12345 (12.345%)
 */
export async function getChildKeyTake(
    api: ApiPromise,
    address: string,
    netuid: number
): Promise<number> {
    if (!address || address.length < 48 || netuid < 0) {
        return 0;
    }
    const result = await api.query.subtensorModule.childkeyTake(address, netuid);
    return Number(result.toString()) / 65535;
}

/**
 * Gets the parent keys for a given address and netuid.
 * Returns an array of [number, AccountId32] tuples, e.g. [[number, string], ...]
 *
 * @param address - Validator hotkey
 * @param netuid - Subnet ID
 * @returns An array of [number, AccountId32] tuples
 * Example return:
 * [
 *   [0.99999, "5G1NjW9YhXLadMWajvTkfcJy6up3yH2q1YzMXDTi6ijanChe"]
 * ]
 */
export async function getParentKeys(
    api: ApiPromise,
    address: string,
    netuid: number
): Promise<[number, string][]> {
    const result = await api.query.subtensorModule.parentKeys(address, netuid);

    return (result as unknown as any[]).map((tuple: any) => {
        const u64 = Number(BigInt(tuple[0].toString())) / Number(BigInt('18446744073709551615'));
        return [u64, tuple[1].toString()] as [number, string];
    });
}

/**
 * Gets all hotkeys owned by a coldkey (OwnedHotkeys storage).
 *
 * Throws on failure — an empty array means the coldkey verifiably owns no
 * hotkeys, never that the read failed.
 *
 * @param coldkey - Owner coldkey (SS58)
 * @returns Array of hotkey SS58 addresses
 */
export async function getOwnedHotkeys(api: ApiPromise, coldkey: string): Promise<string[]> {
    if (!api.isConnected) {
        throw new Error('API not connected');
    }
    const result = await api.query.subtensorModule.ownedHotkeys(coldkey);
    return (result as unknown as any[]).map(account => account.toString());
}

/**
 * Gets the current burned-registration cost and whether registration is open
 * for a subnet. The burn cost adjusts dynamically with registration demand.
 *
 * @param netuid - Subnet ID
 * @returns Burn cost in rao and the registration-allowed flag
 */
export async function getRegistrationInfo(
    api: ApiPromise,
    netuid: number
): Promise<{ burnRao: bigint; registrationAllowed: boolean }> {
    const [burn, allowed] = await Promise.all([
        api.query.subtensorModule.burn(netuid),
        api.query.subtensorModule.networkRegistrationAllowed(netuid),
    ]);
    return {
        burnRao: BigInt(burn.toString()),
        registrationAllowed: allowed.toString() === 'true',
    };
}

/**
 * Gets the validator take rate for a given address
 *
 * @param address - Validator hotkey
 * @param netuid - Subnet ID
 * @returns A decimal number
 * Example return: 0.12345 (12.345%)
 */
export async function getValidatorTakeRate(api: ApiPromise, address: string): Promise<number> {
    const result = await api.query.subtensorModule.delegates(address);
    return Number(result.toString()) / 65535;
}

// =============================================================================
// CONCENTRATED LIQUIDITY LIMIT ORDER FUNCTIONS
// =============================================================================

// Helper function to convert u64 fixed-point values to decimal
const fromU64FixedPoint = (valueString: string): number => {
    let clean = valueString.replace(/,/g, '') || '0';
    if (clean.startsWith('0x')) {
        clean = BigInt(clean).toString();
    }
    return Number(BigInt(clean)) / Number(BigInt('18446744073709551615'));
};

function getFeesInRange(
    quote: boolean,
    globalFeesTao: number,
    globalFeesAlpha: number,
    feesBelowLow: number,
    feesAboveHigh: number
): number {
    const globalFees = quote ? globalFeesTao : globalFeesAlpha;
    return globalFees - feesBelowLow - feesAboveHigh;
}

function getFees(
    currentTick: number,
    tick: any,
    tickIndex: number,
    quote: boolean,
    globalFeesTao: number,
    globalFeesAlpha: number,
    above: boolean
): number {
    const tickFeeValue = !tick
        ? 0
        : fromU64FixedPoint(quote ? tick.feesOutTao?.bits || '0' : tick.feesOutAlpha?.bits || '0');
    const globalFeeValue = quote ? globalFeesTao : globalFeesAlpha;
    if (above) {
        return tickIndex <= currentTick ? globalFeeValue - tickFeeValue : tickFeeValue;
    }
    return tickIndex <= currentTick ? tickFeeValue : globalFeeValue - tickFeeValue;
}

function calculatePositionFees(
    position: any,
    globalFeesTao: number,
    globalFeesAlpha: number,
    taoFeesBelowLow: number,
    taoFeesAboveHigh: number,
    alphaFeesBelowLow: number,
    alphaFeesAboveHigh: number
): { feesTao: number; feesAlpha: number } {
    const feeTaoAgg = getFeesInRange(
        true,
        globalFeesTao,
        globalFeesAlpha,
        taoFeesBelowLow,
        taoFeesAboveHigh
    );

    const feeAlphaAgg = getFeesInRange(
        false,
        globalFeesTao,
        globalFeesAlpha,
        alphaFeesBelowLow,
        alphaFeesAboveHigh
    );

    const positionFeesTao = fromU64FixedPoint(position.feesTao?.bits || '0');
    const positionFeesAlpha = fromU64FixedPoint(position.feesAlpha?.bits || '0');
    const liquidityFrac = Number(position.liquidity.replace(/,/g, '')) / RAO_PER_TAO;

    const feeTao = liquidityFrac * (feeTaoAgg - positionFeesTao);
    const feeAlpha = liquidityFrac * (feeAlphaAgg - positionFeesAlpha);

    return {
        feesTao: Math.max(0, feeTao),
        feesAlpha: Math.max(0, feeAlpha),
    };
}

/**
 * Gets the liquidity positions for a given subnet
 *
 * @param netuid The subnet ID
 * @returns Promise resolving to a list of liquidity position objects
 */
export async function getSubnetLiquidityPositions(api: ApiPromise, netuid: number): Promise<any[]> {
    try {
        const [positions, feeGlobalTao, feeGlobalAlpha, currentSqrtPriceRaw] = await Promise.all([
            api.query.swap.positions.entries(netuid),
            api.query.swap.feeGlobalTao(netuid),
            api.query.swap.feeGlobalAlpha(netuid),
            api.query.swap.alphaSqrtPrice(netuid),
        ]);
        const currentSqrtPrice = fromU64FixedPoint(
            (currentSqrtPriceRaw.toHuman() as any).bits || '0'
        );
        const currentPrice = currentSqrtPrice * currentSqrtPrice;

        const globalFeesTao = fromU64FixedPoint((feeGlobalTao.toHuman() as any).bits || '0');
        const globalFeesAlpha = fromU64FixedPoint((feeGlobalAlpha.toHuman() as any).bits || '0');

        const currentTick = Math.floor(Math.log(currentPrice) / Math.log(1.0001));

        // Fetch all tick data in parallel, then process everything in a single efficient loop
        const tickPromises = positions.map(([_, p]) => {
            const position = p.toHuman() as any;
            const tickIndexLow = Number(position.tickLow.replace(/,/g, ''));
            const tickIndexHigh = Number(position.tickHigh.replace(/,/g, ''));

            return Promise.all([
                api.query.swap.ticks(netuid, tickIndexLow),
                api.query.swap.ticks(netuid, tickIndexHigh),
            ]);
        });

        const allTicks = await Promise.all(tickPromises);

        // Single loop to process all positions with their tick data
        return positions.map(([key, value], index) => {
            const keyArr = key.toHuman() as [string, string, string];
            const valObj = value.toHuman() as Record<string, any>;
            const [tickLow, tickHigh] = allTicks[index];

            // Parse position data once
            const id = Number(keyArr[2].replace(/,/g, ''));
            const tickIndexLow = Number(valObj.tickLow.replace(/,/g, ''));
            const tickIndexHigh = Number(valObj.tickHigh.replace(/,/g, ''));
            const liquidity = Number(valObj.liquidity.replace(/,/g, ''));

            // Calculate fees inline
            const taoFeesBelowLow = getFees(
                currentTick,
                tickLow.toHuman(),
                tickIndexLow,
                true,
                globalFeesTao,
                globalFeesAlpha,
                false
            );
            const taoFeesAboveHigh = getFees(
                currentTick,
                tickHigh.toHuman(),
                tickIndexHigh,
                true,
                globalFeesTao,
                globalFeesAlpha,
                true
            );
            const alphaFeesBelowLow = getFees(
                currentTick,
                tickLow.toHuman(),
                tickIndexLow,
                false,
                globalFeesTao,
                globalFeesAlpha,
                false
            );
            const alphaFeesAboveHigh = getFees(
                currentTick,
                tickHigh.toHuman(),
                tickIndexHigh,
                false,
                globalFeesTao,
                globalFeesAlpha,
                true
            );

            const { feesTao, feesAlpha } = calculatePositionFees(
                valObj,
                globalFeesTao,
                globalFeesAlpha,
                taoFeesBelowLow,
                taoFeesAboveHigh,
                alphaFeesBelowLow,
                alphaFeesAboveHigh
            );

            // Calculate token amounts
            const tickLowPrice = 1.0001 ** tickIndexLow;
            const tickHighPrice = 1.0001 ** tickIndexHigh;
            const sqrtPriceLow = Math.sqrt(tickLowPrice);
            const sqrtPriceHigh = Math.sqrt(tickHighPrice);

            let taoAmount = 0;
            let alphaAmount = 0;

            if (currentSqrtPrice < sqrtPriceLow) {
                alphaAmount = liquidity * (1 / sqrtPriceLow - 1 / sqrtPriceHigh);
            } else if (currentSqrtPrice > sqrtPriceHigh) {
                taoAmount = liquidity * (sqrtPriceHigh - sqrtPriceLow);
            } else {
                taoAmount = liquidity * (currentSqrtPrice - sqrtPriceLow);
                alphaAmount = liquidity * (1 / currentSqrtPrice - 1 / sqrtPriceHigh);
            }

            taoAmount = taoAmount / RAO_PER_TAO;
            alphaAmount = alphaAmount / RAO_PER_TAO;
            const positionSize = taoAmount + alphaAmount * currentPrice;

            return {
                netuid,
                coldkey: keyArr[1],
                id,
                feesAlpha,
                feesTao,
                liquidity: valObj.liquidity,
                tickHighPrice,
                tickLowPrice: tickLowPrice < 1e-10 ? 0 : tickLowPrice,
                inRange:
                    currentPrice < tickLowPrice
                        ? 'below'
                        : currentPrice > tickHighPrice
                          ? 'above'
                          : 'between',
                positionSize,
                taoAmount,
                alphaAmount,
                roi: positionSize ? (feesAlpha * currentPrice + feesTao) / positionSize : 0,
            };
        });
    } catch (error: any) {
        console.error('Error getting subnet liquidity positions:', error);
        throw new Error(`Failed to get subnet liquidity positions: ${error.message}`);
    }
}

/**
 * Creates a limit order by adding liquidity at a single tick (specific price).
 * This acts as a limit order - when the price hits this tick, the liquidity gets swapped.
 *
 * @param netuid - Subnet ID
 * @param limitPrice - The exact price at which the order should execute
 * @param direction - The direction of the order: 'buy' or 'sell'
 * @param amount - Amount to trade in TAO
 * @param options - Transaction options including signer account
 * @param hotkey - Optional.The hotkey with staked TAO in Alpha. If not passed then the wallet hotkey is used.
 * @returns Transaction hash if successful
 */
export async function addLimitOrder(
    api: ApiPromise,
    netuid: number,
    limitPrice: number,
    direction: 'buy' | 'sell',
    amount: number,
    options: SubtensorTxOptions,
    hotkey?: string
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        // Convert amount to RAO units
        const amountInRao = taoToRao(amount);
        const limitPriceRao = parseFloat(taoToRao(limitPrice));

        let tx;
        if (direction === 'sell') {
            const targetTick = Math.ceil(Math.log(limitPriceRao) / Math.log(1.0001));
            console.log('targetTick', targetTick);

            tx = api.tx.swap.addLiquidity(
                hotkey || null,
                netuid,
                targetTick,
                amountInRao, // Alpha amount
                '0' // No TAO cause sell
            );
        } else {
            const targetTick = Math.floor(Math.log(limitPriceRao) / Math.log(1.0001));
            console.log('targetTick', targetTick);

            tx = api.tx.swap.addLiquidity(
                hotkey || null,
                netuid,
                targetTick, // TAO amount
                '0', // No Alpha cause buy
                amountInRao
            );
        }

        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

export async function getSubnetEnabledLiquidity(api: ApiPromise, netuid: number): Promise<boolean> {
    if (netuid < 0) {
        return false;
    }

    const result = await api.query.swap.enabledUserLiquidity(netuid);
    return Boolean(result.toJSON());
}

/**
 * Removes a limit order by removing concentrated liquidity from a specific position.
 *
 * @param netuid - Subnet ID
 * @param positionId - Position ID of the limit order to remove
 * @param options - Transaction options including signer account
 * @param hotkey - Optional.The hotkey with staked TAO in Alpha. If not passed then the wallet hotkey is used.
 * @returns Transaction hash if successful
 */
export async function removeLimitOrder(
    api: ApiPromise,
    netuid: number,
    positionId: number,
    options: SubtensorTxOptions,
    hotkey?: string
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        let tx = api.tx.swap.removeLiquidity(hotkey || null, netuid, positionId);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Calculates the liquidity value needed for a given amount of tokens.
 *
 * @param current_price - Current market price
 * @param price_low - Lower bound of the price range
 * @param price_high - Upper bound of the price range
 * @param tao_amount - Amount of TAO tokens (in RAO)
 * @param alpha_amount - Amount of Alpha tokens (in RAO)
 * @returns The liquidity value
 */
async function calculateLiquidityFromAmounts(
    api: ApiPromise,
    netuid: number,
    price_low: number,
    price_high: number,
    tao_amount: number,
    alpha_amount: number
): Promise<number> {
    const current_price = await getCurrentPrice(api, netuid);
    const sqrt_current_price = Math.sqrt(current_price);
    const sqrt_price_low = Math.sqrt(price_low);
    const sqrt_price_high = Math.sqrt(price_high);

    // Price below range: Position is 100% Alpha
    if (current_price < price_low) {
        const denominator = 1 / sqrt_price_low - 1 / sqrt_price_high;
        if (denominator === 0) {
            throw new Error('Invalid price range: price_low and price_high are too close');
        }
        return alpha_amount / denominator;
    }

    // Price above range: Position is 100% TAO
    if (current_price > price_high) {
        const denominator = sqrt_price_high - sqrt_price_low;
        if (denominator === 0) {
            throw new Error('Invalid price range: price_low and price_high are too close');
        }
        return tao_amount / denominator;
    }

    const liquidity_from_tao_denominator = sqrt_current_price - sqrt_price_low;
    const liquidity_from_alpha_denominator = 1 / sqrt_current_price - 1 / sqrt_price_high;

    if (liquidity_from_tao_denominator === 0 && liquidity_from_alpha_denominator === 0) {
        throw new Error('Invalid price configuration');
    }

    let liquidity_from_tao =
        liquidity_from_tao_denominator !== 0
            ? tao_amount / liquidity_from_tao_denominator
            : -Infinity;

    let liquidity_from_alpha =
        liquidity_from_alpha_denominator !== 0
            ? alpha_amount / liquidity_from_alpha_denominator
            : -Infinity;

    const result = Math.max(liquidity_from_tao, liquidity_from_alpha);

    if (!isFinite(result)) {
        throw new Error('Invalid liquidity calculation: result is not finite');
    }

    return result;
}

export async function addLiquidityPosition(
    api: ApiPromise,
    hotkey: string,
    netuid: number,
    price_low: number,
    price_high: number,
    tao_amount: number,
    alpha_amount: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    const tick_low = Math.floor(Math.log(price_low) / Math.log(1.0001));
    const tick_high = Math.ceil(Math.log(price_high) / Math.log(1.0001));

    try {
        const liquidity = await calculateLiquidityFromAmounts(
            api,
            netuid,
            price_low,
            price_high,
            tao_amount * RAO_PER_TAO,
            alpha_amount * RAO_PER_TAO
        );

        const liquidityStr = Math.floor(liquidity).toString();

        let tx = api.tx.swap.addLiquidity(hotkey, netuid, tick_low, tick_high, liquidityStr);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Modifies an existing liquidity position.
 *
 * @param api - The Subtensor API instance
 * @param netuid - Subnet ID
 * @param positionId - Position ID of the liquidity position to modify
 * @param liquidity_delta - The amount of liquidity to add or remove
 * @param options - Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function modifyLiquidityPosition(
    api: ApiPromise,
    netuid: number,
    hotkey: string,
    positionId: number,
    liquidity_delta: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        const liquidityDeltaStr = Math.floor(liquidity_delta).toString();

        let tx = api.tx.swap.modifyPosition(hotkey, netuid, positionId, liquidityDeltaStr);

        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

/**
 * Modifies a liquidity position to match the specified target amounts.
 * Calculates the required liquidity delta from the target TAO and Alpha amounts,
 * then executes the position modification transaction.
 *
 * @param api - The Subtensor API instance
 * @param netuid - Subnet ID
 * @param hotkey - Hotkey address
 * @param existingPosition - The current liquidity position
 * @param new_tao_amount - The desired new TAO amount
 * @param new_alpha_amount - The desired new Alpha amount
 * @param options - Transaction options including signer account
 * @returns Transaction hash if successful
 */
export async function modifyLiquidityPositionByAmounts(
    api: ApiPromise,
    netuid: number,
    hotkey: string,
    existingPosition: LiquidityPosition,
    new_tao_amount: number,
    new_alpha_amount: number,
    options: SubtensorTxOptions
): Promise<string> {
    const { onStatusChange } = options;

    try {
        const newLiquidity = await calculateLiquidityFromAmounts(
            api,
            netuid,
            existingPosition.tickLowPrice,
            existingPosition.tickHighPrice,
            new_tao_amount * RAO_PER_TAO,
            new_alpha_amount * RAO_PER_TAO
        );

        const liquidityStr = existingPosition.liquidity.replace(/,/g, '');
        const existingLiquidity = Number(liquidityStr);

        if (!liquidityStr || isNaN(existingLiquidity)) {
            throw new Error('Invalid existing liquidity value');
        }

        const newLiquidityFloored = Math.floor(newLiquidity);
        const liquidityDelta = newLiquidityFloored - existingLiquidity;

        return await modifyLiquidityPosition(
            api,
            netuid,
            hotkey,
            existingPosition.id,
            liquidityDelta,
            options
        );
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

export async function removeLiquidityPosition(
    api: ApiPromise,
    netuid: number,
    positionId: number,
    options: SubtensorTxOptions,
    taoAppValidatorAddress: string
): Promise<string> {
    const { account, onStatusChange } = options;

    try {
        let tx = api.tx.swap.removeLiquidity(taoAppValidatorAddress, netuid, positionId);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        updateStatus(onStatusChange, 'error', error.message);
        throw error;
    }
}

export async function getSubnetInfoV2(api: ApiPromise, netuid: number): Promise<any> {
    try {
        const result = await api.call.subnetInfoRuntimeApi.getSubnetInfoV2(netuid);
        return result.toJSON();
    } catch (error: any) {
        console.error('Error fetching subnet info v2:', error);
        return null;
    }
}

export async function getSubnetsInfoV2(api: ApiPromise): Promise<any> {
    try {
        const result = await api.call.subnetInfoRuntimeApi.getSubnetsInfoV2();
        return result.toJSON();
    } catch (error: any) {
        console.error('Error fetching subnets info v2:', error);
        return null;
    }
}

export async function getSubnetHyperparamsV2(api: ApiPromise, netuid: number): Promise<any> {
    try {
        const result = await api.call.subnetInfoRuntimeApi.getSubnetHyperparamsV2(netuid);
        const data = result.toJSON() as any;

        if (!data || typeof data !== 'object') {
            return data;
        }

        return {
            ...data,
            adjustmentAlpha: data.adjustmentAlpha / Math.pow(2, 64),
            alphaHigh: data.alphaHigh / Math.pow(2, 16),
            alphaLow: data.alphaLow / Math.pow(2, 16),
            bondsMovingAvg: data.bondsMovingAvg / Math.pow(2, 64),
            difficulty: data.difficulty / Math.pow(2, 64),
            kappa: data.kappa / Math.pow(2, 16),
            maxBurn: data.maxBurn / Math.pow(10, 9),
            minBurn: data.minBurn / Math.pow(10, 9),
            minDifficulty: data.minDifficulty / Math.pow(2, 64),
            maxDifficulty: data.maxDifficulty / Math.pow(2, 64),
            maxWeightsLimit: data.maxWeightsLimit / Math.pow(2, 16),
            alphaSigmoidSteepness: data.alphaSigmoidSteepness?.bits
                ? data.alphaSigmoidSteepness.bits / Math.pow(2, 32)
                : 0,
        };
    } catch (error: any) {
        console.error('Error fetching subnet hyperparams v2:', error);
        return null;
    }
}

/** u64::MAX: every slot of SubtensorModule.SubnetEmissionWeights is a part of this. */
const EMISSION_PARTS_MAX = BigInt('18446744073709551615');
const EMISSION_FRACTION_SCALE = BigInt(1_000_000);

/**
 * Converts a u64 emission part to a fraction of 1 via BigInt: the miner slot is
 * routinely above 2^53, where a JS number (and `toJSON()`) loses precision.
 */
export function emissionPartsToFraction(parts: { toString(): string }): number {
    return (
        Number((BigInt(parts.toString()) * EMISSION_FRACTION_SCALE) / EMISSION_PARTS_MAX) /
        1_000_000
    );
}

export interface SubnetEmissionWeights {
    /** Owner / validator / miner shares of each block's Alpha emission, fractions of 1. */
    ownerEmission: number;
    validatorEmission: number;
    minerEmission: number;
    /** 0.41 × root_tao × 0.18 / (root_tao × 0.18 + alpha issuance): root's uncapped share. */
    rootBaselineShare: number;
    /** min(validatorEmission, rootBaselineShare): what root TAO stakers receive. */
    rootShare: number;
    /** Created through a lease: the owner share cannot drop below 18 %. */
    createdViaLease: boolean;
}

/**
 * Reads the Etao emission split for a subnet from
 * `SubnetInfoRuntimeApi.get_subnet_emission_weights` (runtime API v3, spec 480+).
 * Returns null when the runtime predates Etao or the subnet does not exist.
 */
export async function getSubnetEmissionWeights(
    api: ApiPromise,
    netuid: number
): Promise<SubnetEmissionWeights | null> {
    try {
        const runtimeApi = (api.call as any).subnetInfoRuntimeApi;
        if (typeof runtimeApi?.getSubnetEmissionWeights !== 'function') {
            return null;
        }
        const result = await runtimeApi.getSubnetEmissionWeights(netuid);
        if (!result || result.isNone) {
            return null;
        }
        const info = result.unwrap();
        return {
            ownerEmission: emissionPartsToFraction(info.owner),
            validatorEmission: emissionPartsToFraction(info.validator),
            minerEmission: emissionPartsToFraction(info.miner),
            rootBaselineShare: emissionPartsToFraction(info.rootBaselineShare),
            rootShare: emissionPartsToFraction(info.rootShare),
            createdViaLease: info.createdViaLease.isTrue,
        };
    } catch (error: any) {
        console.error('Error fetching subnet emission weights:', error);
        return null;
    }
}

/**
 * Query on-chain proxy announcements for a specific delegator (signer) address
 * @param signerAddress The proxy/signer address that made the announcement
 * @returns Array of announcements stored on-chain
 */
export async function queryProxyAnnouncements(
    api: ApiPromise,
    signerAddress: string
): Promise<
    Array<{
        real: string;
        callHash: string;
        height: number;
    }>
> {
    try {
        // Query proxy.announcements storage for this signer
        const announcements = await api.query.proxy.announcements(signerAddress);
        const data = announcements.toJSON() as any;

        if (!data || !Array.isArray(data) || data.length === 0) {
            return [];
        }

        // First element is the array of announcements, second is the deposit
        const [announcementList] = data;

        if (!Array.isArray(announcementList)) {
            return [];
        }

        return announcementList.map((announcement: any) => ({
            real: announcement.real,
            callHash: announcement.callHash,
            height: announcement.height,
        }));
    } catch (error) {
        console.error('Error querying proxy announcements:', error);
        return [];
    }
}

/**
 * Execute a proxy announced transaction
 * @param real The address being proxied for
 * @param callData The original call data (encoded call)
 * @param proxyType The type of proxy
 * @param options Transaction options including signer account
 * @returns Promise resolving to transaction hash if successful
 */
export async function executeProxyAnnounced(
    api: ApiPromise,
    real: string,
    callData: string,
    proxyType: string,
    options: SubtensorTxOptions
): Promise<string> {
    const { account, onStatusChange } = options;
    if (options.lifecycle) {
        if (options.mevShield || options.useRelay)
            throw new Error('Delayed proxy execution must be plain.');
        const call = api.createType('Call', callData);
        const tx = api.tx.proxy.proxyAnnounced(account.signer.address, real, proxyType, call);
        const signer = await getSigner(account, options.allAccounts);
        const { hash } = await sendObservedStage(api, tx, signer, options, 'execution', 6);
        onStatusChange?.('finalized', 'Gamma result verified on the finalized chain.');
        return hash;
    }

    try {
        // Decode the call data back to a Call
        const call = api.createType('Call', callData);

        // Create the proxyAnnounced transaction
        const tx = api.tx.proxy.proxyAnnounced(
            account.signer.address, // delegator (the proxy signer)
            account.address, // real account being proxied for
            proxyType, // force proxy type
            call
        );

        onStatusChange?.('signing', 'Please approve the proxy execution in your wallet');

        const signer = await getSigner(account, options.allAccounts);
        const blockHash = await api.rpc.chain.getBlockHash();

        return new Promise((resolve, reject) => {
            let txHash = '';
            let isResolved = false;
            let confirmTimeoutId: ReturnType<typeof setTimeout> | null = null;
            let inclusionGeneration = 0;

            // Reports 'inBlock', then resolves with 'finalized' once the
            // containing block is finalized
            // `generation` must be captured (++inclusionGeneration) synchronously
            // when the inclusion status arrives, so a retraction that lands
            // during any await in between stands this path down
            const finalizeAndResolve = async (inclusionBlockHash: string, generation: number) => {
                onStatusChange?.('inBlock', 'Transaction in a block, awaiting finalization...');
                const finalized = await waitForBlockFinalization(api, inclusionBlockHash);
                if (isResolved || generation !== inclusionGeneration) return;
                isResolved = true;
                if (finalized) {
                    onStatusChange?.('finalized', 'Proxy transaction executed successfully');
                    resolve(txHash);
                } else {
                    onStatusChange?.('error', FINALIZATION_FAILED_MESSAGE);
                    reject(new Error('Transaction finalization could not be confirmed'));
                }
            };

            tx.signAndSend(
                account.signer.address,
                {
                    signer,
                    era: 6,
                    blockHash,
                    withSignedTransaction: true,
                    nonce: -1,
                },
                ({ status, events, dispatchError, txHash: currentTxHash }) => {
                    if (currentTxHash && !txHash) {
                        txHash = currentTxHash.toString();
                    }

                    if (status.isReady) {
                        if (!confirmTimeoutId) {
                            confirmTimeoutId = setTimeout(() => {
                                if (!isResolved) {
                                    isResolved = true;
                                    onStatusChange?.(
                                        'error',
                                        'Transaction confirmation timed out. The transaction may have expired.'
                                    );
                                    reject(new Error('Transaction confirmation timed out'));
                                }
                            }, TX_CONFIRM_TIMEOUT_MS);
                        }
                        onStatusChange?.('broadcasting', 'Transaction signed and broadcasting...');
                    }

                    if ((status.isDropped || status.isInvalid || status.isUsurped) && !isResolved) {
                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                        isResolved = true;
                        onStatusChange?.(
                            'error',
                            `Transaction ${status.type.toLowerCase()}: it was not included in a block.`
                        );
                        reject(new Error(`Transaction ${status.type}`));
                        return;
                    }

                    if (status.isRetracted && !isResolved) {
                        inclusionGeneration++;
                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                        confirmTimeoutId = setTimeout(() => {
                            if (!isResolved) {
                                isResolved = true;
                                onStatusChange?.(
                                    'error',
                                    'Transaction confirmation timed out. The transaction may have expired.'
                                );
                                reject(new Error('Transaction confirmation timed out'));
                            }
                        }, TX_CONFIRM_TIMEOUT_MS);
                        onStatusChange?.(
                            'broadcasting',
                            'Block was retracted, waiting for the transaction to be re-included...'
                        );
                        return;
                    }

                    if (status.isInBlock && !isResolved) {
                        if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                        const generation = ++inclusionGeneration;
                        if (dispatchError) {
                            const errorMessage = processDispatchError(api, dispatchError);
                            isResolved = true;
                            onStatusChange?.('error', `Transaction failed: ${errorMessage}`);
                            reject(new Error(`Transaction failed: ${errorMessage}`));
                            return;
                        }

                        finalizeAndResolve(status.asInBlock.toString(), generation);
                    }
                }
            ).catch(error => {
                if (confirmTimeoutId) clearTimeout(confirmTimeoutId);
                if (!isResolved) {
                    isResolved = true;
                    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                    onStatusChange?.('error', errorMessage);
                    reject(error);
                }
            });
        });
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        onStatusChange?.('error', errorMessage);
        throw error;
    }
}

/**
 * Gets the all unstaked TAO balance
 * @param api - The Subtensor API instance
 * @returns Promise resolving to the total unstaked TAO balance
 */
export async function getTotalBalanceIssuance(api: ApiPromise): Promise<number> {
    try {
        const shares = await api.query.balances.totalIssuance();
        return u64ToFloat(shares.toHuman() as string);
    } catch (error: any) {
        throw new Error(`Failed to get total balance issuance: ${error.message}`);
    }
}

/**
 * Gets the subtensorModule.totalIssuance
 * @param api - The Subtensor API instance
 * @returns Promise resolving to the total issuance
 */
export async function getTotalIssuance(api: ApiPromise): Promise<number> {
    try {
        const shares = await api.query.subtensorModule.totalIssuance();
        return u64ToFloat(shares.toHuman() as string);
    } catch (error: any) {
        throw new Error(`Failed to get subtensorModule.totalIssuance: ${error.message}`);
    }
}

/**
 * Gets the TAO total stake for root and all subnets in a single query
 * @param api - The Subtensor API instance
 * @returns Promise resolving to [rootTaoStaked, totalSubnetTaoStaked] tuple
 */
export async function getAllTaoStaked(api: ApiPromise): Promise<[number, number]> {
    try {
        const shares = await api.query.subtensorModule.subnetTAO.entries();
        const [rootTao, subnetTao] = shares.reduce(
            ([root, subnets], [netuid, value]) => {
                const taoAmount = Number(value.toString()) / 10 ** 9;
                const isRoot = Number(netuid.toHuman()) === 0;
                return [root + (isRoot ? taoAmount : 0), subnets + (isRoot ? 0 : taoAmount)];
            },
            [0, 0]
        );
        return [rootTao, subnetTao];
    } catch (error: any) {
        throw new Error(`Failed to get TAO staked: ${error.message}`);
    }
}

/**
 * Initialize and get a Polkadot.js API instance for Subtensor
 * @param wsEndpoint Optional WebSocket endpoint, default is the Bittensor testnet
 * @returns The API instance
 */
export async function getSubtensorApi(
    wsEndpoint = env('NEXT_PUBLIC_RPC_ENDPOINT') || DEFAULT_RPC_ENDPOINT
) {
    // Create a WebSocket provider with the given endpoint
    const wsProvider = new WsProvider(wsEndpoint);

    // Create and return the API instance
    return await ApiPromise.create({
        provider: wsProvider,
    });
}

/**
 * Claims all pending root rewards for the signing coldkey.
 *
 * Since the Root Reborn upgrade (spec 441) a single claim_root call redeems
 * the coldkey's share of every staked validator's beta basket into root TAO.
 * The call's legacy `subnets` argument is retained on-chain for call-data
 * compatibility but ignored, so an empty set is passed.
 *
 * @param api - The Subtensor API instance
 * @param account - Wallet account to sign with
 * @param options - Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function claimRoot(
    api: ApiPromise,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const tx = api.tx.subtensorModule.claimRoot([]);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to claim root: ${errorMessage}`);
    }
}

/**
 * Redeems the signing coldkey's basket shares on ONE validator into TAO
 * staked on the Root Subnet (`claim_root_with_hotkey`, call 148), leaving
 * every other validator's basket untouched.
 *
 * @param api - The Subtensor API instance
 * @param hotkey - Validator hotkey whose basket to redeem
 * @param account - Wallet account to sign with
 * @param options - Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function claimRootWithHotkey(
    api: ApiPromise,
    hotkey: string,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const tx = api.tx.subtensorModule.claimRootWithHotkey(hotkey);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to claim root for hotkey: ${errorMessage}`);
    }
}

/**
 * Deposits TAO from the signing coldkey's free balance into a validator's
 * beta basket (Root Reborn, spec 441), minting fund shares at the current NAV.
 *
 * The deposit is irreversible except via claim_root, which redeems the
 * coldkey's ENTIRE accrued basket entitlement (across all validators) to
 * TAO staked on the root subnet.
 *
 * @param api - The Subtensor API instance
 * @param hotkey - Validator hotkey whose basket to buy into
 * @param amountRao - TAO amount in rao
 * @param account - Wallet account to sign with
 * @param options - Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function stakeIntoBasket(
    api: ApiPromise,
    hotkey: string,
    amountRao: bigint,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        if (amountRao <= BigInt(0)) {
            throw new Error('Amount must be greater than zero');
        }
        const tx = api.tx.subtensorModule.stakeIntoBasket(hotkey, amountRao);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to buy into basket: ${errorMessage}`);
    }
}

/**
 * Locks alpha staked on a subnet to a conviction hotkey (conviction feature).
 *
 * Creates the coldkey's lock on the subnet (conviction starts at zero,
 * decaying mode by default) or tops up an existing lock — the chain rejects
 * top-ups whose hotkey differs from the existing lock's (LockHotkeyMismatch).
 * The amount is bounded by the coldkey's total alpha staked on the subnet.
 *
 * @param api - The Subtensor API instance
 * @param hotkey - Conviction hotkey (lock recipient; need not be a staking hotkey)
 * @param netuid - Subnet ID
 * @param amountRao - Alpha amount in rao
 * @param perpetual - When true, atomically batches set_perpetual_lock(true)
 *                    after the lock, so a new lock starts perpetual in a
 *                    single signature instead of the decaying default
 * @param account - Wallet account to sign with
 * @param options - Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function lockStake(
    api: ApiPromise,
    hotkey: string,
    netuid: number,
    amountRao: bigint,
    perpetual: boolean,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        if (amountRao <= BigInt(0)) {
            throw new Error('Amount must be greater than zero');
        }
        const lockTx = api.tx.subtensorModule.lockStake(hotkey, netuid, amountRao);
        // batchAll is atomic: if either call fails, neither takes effect.
        const tx = perpetual
            ? api.tx.utility.batchAll([
                  lockTx,
                  api.tx.subtensorModule.setPerpetualLock(netuid, true),
              ])
            : lockTx;
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to lock stake: ${errorMessage}`);
    }
}

/**
 * Switches the signing coldkey's lock on a subnet between perpetual and
 * decaying mode.
 *
 * enabled=true stops mass decay (conviction can then mature toward the full
 * locked amount); enabled=false resumes decay — the public exit signal.
 *
 * @param api - The Subtensor API instance
 * @param netuid - Subnet ID
 * @param enabled - true for perpetual, false for decaying
 * @param account - Wallet account to sign with
 * @param options - Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function setPerpetualLock(
    api: ApiPromise,
    netuid: number,
    enabled: boolean,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const tx = api.tx.subtensorModule.setPerpetualLock(netuid, enabled);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to update lock mode: ${errorMessage}`);
    }
}

// ---------------------------------------------------------------------------
// Identity (subnet owner + coldkey)
// ---------------------------------------------------------------------------

function identityLimitError(errors: { field: string; bytes: number; limit: number }[]): Error {
    const detail = errors.map(e => `${e.field} is ${e.bytes} bytes (limit ${e.limit})`).join('; ');
    return new Error(`Identity field over the chain limit: ${detail}`);
}

/**
 * Identity fields are passed as length-prefixed UTF-8 bytes on purpose:
 * polkadot-js treats a string that starts with `0x` as hex, which would
 * silently mangle any field an owner typed that way, and it reads a bare
 * Uint8Array for a `Bytes` argument as already SCALE-encoded.
 */
function identityBytes(value: string): Uint8Array {
    return compactAddLength(stringToU8a(value));
}

/**
 * Builds the `setSubnetIdentity` call without signing it. Shared by the
 * signing path and the export path (btcli command / call-data hex), so both
 * always encode the same bytes.
 */
export function buildSetSubnetIdentityTx(
    api: ApiPromise,
    netuid: number,
    fields: SubnetIdentityFields
): SubmittableExtrinsic<'promise'> {
    const errors = validateSubnetIdentityFields(fields);
    if (errors.length > 0) throw identityLimitError(errors);
    return api.tx.subtensorModule.setSubnetIdentity(
        netuid,
        identityBytes(fields.subnetName),
        identityBytes(fields.githubRepo),
        identityBytes(fields.subnetContact),
        identityBytes(fields.subnetUrl),
        identityBytes(fields.discord),
        identityBytes(fields.description),
        identityBytes(fields.logoUrl),
        identityBytes(fields.additional)
    );
}

/**
 * Sets a subnet's on-chain identity (`SubnetIdentitiesV3`). The signer must
 * be the subnet owner coldkey; the chain rejects anyone else with
 * `NotSubnetOwner`. Replaces the whole struct, so pass every field.
 */
export async function setSubnetIdentity(
    api: ApiPromise,
    netuid: number,
    fields: SubnetIdentityFields,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const tx = buildSetSubnetIdentityTx(api, netuid, fields);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to set subnet identity: ${errorMessage}`);
    }
}

/** Builds the `setIdentity` (coldkey identity, `IdentitiesV2`) call without signing it. */
export function buildSetColdkeyIdentityTx(
    api: ApiPromise,
    fields: ColdkeyIdentityFields
): SubmittableExtrinsic<'promise'> {
    const errors = validateColdkeyIdentityFields(fields);
    if (errors.length > 0) throw identityLimitError(errors);
    return api.tx.subtensorModule.setIdentity(
        identityBytes(fields.name),
        identityBytes(fields.url),
        identityBytes(fields.githubRepo),
        identityBytes(fields.image),
        identityBytes(fields.discord),
        identityBytes(fields.description),
        identityBytes(fields.additional)
    );
}

/**
 * Sets the signing coldkey's identity. The chain requires at least one of the
 * coldkey's hotkeys to be registered on a subnet (`HotKeyNotRegisteredInNetwork`).
 */
export async function setColdkeyIdentity(
    api: ApiPromise,
    fields: ColdkeyIdentityFields,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const tx = buildSetColdkeyIdentityTx(api, fields);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to set coldkey identity: ${errorMessage}`);
    }
}

/**
 * Reads a subnet's current identity from storage, decoded to text. Returns
 * `null` when the subnet has no identity and `undefined` when the read failed,
 * mirroring `useSubnetIdentities.getIdentity`. Prefer this over the runtime
 * API for prefilling a form: it is one storage read for one netuid.
 */
export async function getSubnetIdentityRaw(
    api: ApiPromise,
    netuid: number
): Promise<Partial<SubnetIdentityFields> | null | undefined> {
    try {
        const result: any = await api.query.subtensorModule.subnetIdentitiesV3(netuid);
        if (!result || result.isNone) return null;
        return decodeIdentity(result.unwrap().toJSON());
    } catch (error) {
        console.error('Error fetching subnet identity:', error);
        return undefined;
    }
}

/**
 * `setIdentity` requires the coldkey to own at least one hotkey that is
 * registered on some subnet. Returns `undefined` when the check itself failed.
 */
export async function hasRegisteredHotkey(
    api: ApiPromise,
    coldkey: string
): Promise<boolean | undefined> {
    try {
        const hotkeys: string[] = (
            await api.query.subtensorModule.ownedHotkeys(coldkey)
        ).toJSON() as string[];
        for (const hotkey of hotkeys) {
            const memberships = await api.query.subtensorModule.isNetworkMember.entries(hotkey);
            if (memberships.some(([, member]: any) => member.isTrue)) return true;
        }
        return false;
    } catch (error) {
        console.error('Error checking hotkey registration:', error);
        return undefined;
    }
}

/** Reads a coldkey's identity from `IdentitiesV2`. Same null/undefined contract as above. */
export async function getColdkeyIdentityRaw(
    api: ApiPromise,
    coldkey: string
): Promise<Partial<ColdkeyIdentityFields> | null | undefined> {
    try {
        const result: any = await api.query.subtensorModule.identitiesV2(coldkey);
        if (!result || result.isNone) return null;
        return decodeColdkeyIdentity(result.unwrap().toJSON());
    } catch (error) {
        console.error('Error fetching coldkey identity:', error);
        return undefined;
    }
}

/**
 * Registers a hotkey on a subnet by burning (recycling) TAO from the signing
 * coldkey's free balance (`burned_register`).
 *
 * The burn cost is dynamic — read it with getRegistrationInfo just before
 * submitting; the chain charges the cost at execution time, which can differ
 * from the displayed amount.
 *
 * @param api - The Subtensor API instance
 * @param netuid - Subnet to register on
 * @param hotkey - Hotkey to register (must not already be registered on the subnet)
 * @param account - Wallet account to sign with (the coldkey paying the burn)
 * @param options - Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function burnedRegister(
    api: ApiPromise,
    netuid: number,
    hotkey: string,
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const tx = api.tx.subtensorModule.burnedRegister(netuid, hotkey);
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to register hotkey: ${errorMessage}`);
    }
}

/**
 * One child share to submit: an exact on-chain u64 (an untouched row) or a
 * decimal proportion in (0, 1] (an edited row).
 */
export type ChildShareInput =
    | { child: string; rawU64: string }
    | { child: string; proportion: number };

/** Upper bound of a normalized u64 share (2^64-1 = 100%). */
export const CHILD_SHARE_U64_MAX = U64_MAX;

/**
 * Encodes one child share to its on-chain u64 — the SAME math setChildren
 * submits, so a form can validate and display totals exactly instead of from
 * rounded percents. Throws on an out-of-range share.
 */
export function encodeChildShareU64(share: ChildShareInput): bigint {
    if ('rawU64' in share) {
        const u64 = BigInt(share.rawU64);
        if (u64 <= BigInt(0) || u64 > U64_MAX) {
            throw new Error('Each child share must be between 0 and 100%');
        }
        return u64;
    }
    if (!(share.proportion > 0) || share.proportion > 1) {
        throw new Error('Each child proportion must be between 0 and 1');
    }
    // Exact BigInt math at ppb precision: float * 2^64 would round past
    // U64_MAX for proportions near 1.
    const ppb = BigInt(Math.round(share.proportion * 1e9));
    return (ppb * U64_MAX) / BigInt(1e9);
}

/**
 * Sets the child hotkeys for a validator hotkey on a subnet (`set_children`).
 *
 * REPLACES the full child set: pass the complete desired list; an empty array
 * clears all children. Shares sum to at most 100%; decimal proportions are
 * encoded as normalized u64 (the inverse of getChildKeysDetailed), exact
 * rawU64 shares pass through unchanged. The list is sorted by raw AccountId
 * before submission, as the pallet requires. The chain applies the change
 * after a cooldown and rate-limits successive calls.
 *
 * @param api - The Subtensor API instance
 * @param hotkey - Parent validator hotkey (must be owned by the signing coldkey)
 * @param netuid - Subnet ID
 * @param children - Complete child set (see ChildShareInput)
 * @param account - Wallet account to sign with
 * @param options - Transaction options
 * @returns Promise resolving to transaction hash if successful
 */
export async function setChildren(
    api: ApiPromise,
    hotkey: string,
    netuid: number,
    children: ChildShareInput[],
    account: WalletAccount,
    options: SubtensorTxOptions
): Promise<string> {
    try {
        const encoded = children.map(share => ({
            u64: encodeChildShareU64(share),
            child: share.child,
            pubkey: decodeAddress(share.child),
        }));
        // The pallet's uniqueness check walks the vec and requires each child
        // AccountId to be strictly greater than the previous one (raw 32-byte
        // order, NOT SS58 string order), so an unsorted list is rejected as
        // DuplicateChild.
        encoded.sort((a, b) => u8aCmp(a.pubkey, b.pubkey));
        for (let i = 1; i < encoded.length; i++) {
            if (u8aCmp(encoded[i - 1].pubkey, encoded[i].pubkey) === 0) {
                throw new Error('The same child hotkey is listed more than once');
            }
        }
        const total = encoded.reduce((sum, entry) => sum + entry.u64, BigInt(0));
        if (total > U64_MAX) {
            throw new Error('Child proportions must sum to at most 100%');
        }
        const tx = api.tx.subtensorModule.setChildren(
            hotkey,
            netuid,
            encoded.map(entry => [entry.u64.toString(), entry.child] as [string, string])
        );
        return await signAndSendTransaction(api, tx, account, options);
    } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        options.onStatusChange?.('error', errorMessage);
        throw new Error(`Failed to set child hotkeys: ${errorMessage}`);
    }
}

/**
 * Gets the TAO currently claimable from beta baskets for a coldkey, in rao.
 *
 * Uses the betaBasket_getStakerOwed custom RPC (registered in
 * subtensor-api-context); returns null when the node does not expose it.
 */
export async function getRootClaimableRao(
    api: ApiPromise,
    coldkey: string
): Promise<bigint | null> {
    try {
        const rpc = (api.rpc as any).betaBasket;
        if (!rpc?.getStakerOwed) {
            return null;
        }
        const owed = await rpc.getStakerOwed(coldkey);
        return BigInt(owed.toString());
    } catch (error) {
        console.error('Failed to fetch claimable root TAO:', error);
        return null;
    }
}

/** One staker basket position on a single validator. */
export interface BasketPosition {
    hotkey: string;
    /** Owed basket shares (internal fund-share units). */
    shares: bigint;
    /** TAO the staker would realize by redeeming this validator's basket, in rao. */
    payoutRao: bigint;
}

/**
 * Gets a coldkey's beta-basket positions broken down per validator hotkey.
 *
 * Uses the betaBasket_getStakerPositions custom RPC (registered in
 * subtensor-api-context), which returns SCALE-encoded
 * Vec<(AccountId32, u64 shares, u64 payout rao)>; returns null when the
 * node does not expose it. Zero-share positions are omitted by the chain.
 */
export async function getRootBasketPositions(
    api: ApiPromise,
    coldkey: string
): Promise<BasketPosition[] | null> {
    try {
        const rpc = (api.rpc as any).betaBasket;
        if (!rpc?.getStakerPositions) {
            return null;
        }
        const raw = await rpc.getStakerPositions(coldkey);
        const decoded = api.createType(
            'Vec<(AccountId32, u64, u64)>' as any,
            raw.toU8a(true)
        ) as unknown as Array<[any, any, any]>;
        return Array.from(decoded)
            .map(([hotkey, shares, payout]) => ({
                hotkey: hotkey.toString(),
                shares: BigInt(shares.toString()),
                payoutRao: BigInt(payout.toString()),
            }))
            .sort((a, b) => (b.payoutRao > a.payoutRao ? 1 : b.payoutRao < a.payoutRao ? -1 : 0));
    } catch (error) {
        console.error('Failed to fetch basket positions:', error);
        return null;
    }
}

/**
 * Gets every validator's beta basket directly from the chain, shaped like the
 * API's `/api/beta/validators/baskets` rows (minus identity names).
 *
 * Reads the `BetaBasketRuntimeApi_get_all_validator_baskets` runtime API via
 * `state_call` and decodes the SCALE `Vec<BasketSummary>` here; the
 * betaBasket_getAllBaskets custom RPC (registered in subtensor-api-context)
 * is the fallback when `state_call` is missing or fails. The runtime API comes
 * first because the custom RPC decodes on the node with the node binary's own
 * types: on testnet (spec 471, 2026-09-28) it rejected every call with
 * "Could not decode BasketSummary::holdings" while the raw runtime bytes
 * decoded fine, which blanked the list on any non-mainnet node. Returns null
 * only when neither path is available. Needed when the app is connected to a
 * non-mainnet chain (e.g. testnet): the API only indexes mainnet, so its
 * basket hotkeys do not exist on other networks.
 */
export async function getChainValidatorBaskets(api: ApiPromise): Promise<BasketFund[] | null> {
    try {
        const rpc = (api.rpc as any).betaBasket;
        const stateCall = (api.rpc as any).state?.call;
        if (!stateCall && !rpc?.getAllBaskets) {
            return null;
        }
        let raw: any;
        try {
            if (!stateCall) throw new Error('state_call unavailable');
            raw = await stateCall('BetaBasketRuntimeApi_get_all_validator_baskets', '0x');
        } catch (stateCallError) {
            if (!rpc?.getAllBaskets) throw stateCallError;
            console.warn('state_call basket read failed, trying the custom RPC:', stateCallError);
            raw = await rpc.getAllBaskets();
        }
        // Positional SCALE decode of pallet `BasketSummary` / `BasketHolding`
        // (pallets/subtensor/src/rpc_info/basket_info.rs); registering again is
        // an idempotent override.
        api.registry.register({
            BasketChainHolding: {
                netuid: 'u16',
                alpha: 'u64',
                spotTao: 'u64',
                realizableTao: 'u64',
            },
            // No `weights` field: spec 466 removed root weights from the summary.
            BasketChainSummary: {
                hotkey: 'AccountId32',
                navTao: 'u64',
                spotNavTao: 'u64',
                shares: 'u64',
                depositedTao: 'u64',
                redeemedTao: 'u64',
                holdings: 'Vec<BasketChainHolding>',
            },
        });
        const decoded = api.createType(
            'Vec<BasketChainSummary>' as any,
            raw.toU8a(true)
        ) as unknown as Array<any>;
        const timestamp = new Date().toISOString();
        return Array.from(decoded)
            .map(summary => {
                // Chain navTao is the slippage-aware claim NAV; spotNavTao is
                // the spot mark the API's nav_tao and share_price are built from.
                const realizableRao = Number(summary.navTao.toString());
                const spotRao = Number(summary.spotNavTao.toString());
                const shares = Number(summary.shares.toString());
                return {
                    timestamp,
                    hotkey: summary.hotkey.toString(),
                    name: '',
                    shares,
                    nav_tao: spotRao / RAO_PER_TAO,
                    realizable_nav_tao: realizableRao / RAO_PER_TAO,
                    // rao per raw share — the "TAO per share" unit the UI quotes
                    share_price: shares > 0 ? spotRao / shares : 0,
                    deposited_tao: Number(summary.depositedTao.toString()) / RAO_PER_TAO,
                    redeemed_tao: Number(summary.redeemedTao.toString()) / RAO_PER_TAO,
                    num_holdings: summary.holdings.length,
                    chain_holdings: Array.from(summary.holdings as Array<any>).map(h => ({
                        netuid: Number(h.netuid.toString()),
                        alpha: Number(h.alpha.toString()) / RAO_PER_TAO,
                        tao_value: Number(h.spotTao.toString()) / RAO_PER_TAO,
                        realizable_tao: Number(h.realizableTao.toString()) / RAO_PER_TAO,
                    })),
                };
            })
            .sort((a, b) => b.nav_tao - a.nav_tao);
    } catch (error) {
        console.error('Failed to fetch chain baskets:', error);
        return null;
    }
}

/** One staker's beta position in one fund, in the units the UI shows (β, TAO). */
export interface BetaPosition {
    hotkey: string;
    /** Owed beta in raw storage units (the same scale as BasketShares). */
    beta: bigint;
    /**
     * The same position in β: the chain's display units (`beta * price_divisor`)
     * divided by 1e9, so `displayBeta * displayPrice` is TAO.
     */
    displayBeta: number;
    /** Index-spliced display price, τ per β. */
    displayPrice: number;
    /** Realizable TAO a claim would pay right now, in rao. */
    valueRao: bigint;
    /** The same slice marked at spot, in rao (display only). */
    spotValueRao: bigint;
    /** Fund has no frozen baseline yet (pinned to the current index level). */
    provisional: boolean;
}

const U64F64_DENOMINATOR = 18446744073709551616; // 2^64

function u64f64ToNumber(bits: { toString(): string }): number {
    return Number(BigInt(bits.toString())) / U64F64_DENOMINATOR;
}

/**
 * A coldkey's beta positions across every validator basket, priced the way
 * the chain publishes them (`BetaBasketRuntimeApi_get_beta_portfolio`).
 *
 * Runtime APIs are reached through `state_call`; the SCALE `Vec<BetaPosition>`
 * (pallets/subtensor/src/rpc_info/basket_info.rs) is decoded positionally.
 * Returns null only when the node lacks `state_call` (structural: callers fall
 * back to the snapshot). An RPC or decode failure is thrown, so a React Query
 * caller keeps its last good result instead of storing null as fresh data and
 * dropping the value until a fallback loads. An empty array means no positions.
 */
export async function getBetaPortfolio(
    api: ApiPromise,
    coldkey: string
): Promise<BetaPosition[] | null> {
    try {
        const stateCall = (api.rpc as any).state?.call;
        if (!stateCall) {
            return null;
        }
        const encodedColdkey = api.createType('AccountId32', coldkey).toHex();
        const raw = await stateCall('BetaBasketRuntimeApi_get_beta_portfolio', encodedColdkey);
        // Registering again is an idempotent override.
        api.registry.register({
            BetaChainPosition: {
                hotkey: 'AccountId32',
                beta: 'u64',
                displayBeta: 'u128', // U64F64 bits
                displayPrice: 'u128', // U64F64 bits
                valueTao: 'u64',
                spotValueTao: 'u64',
                provisional: 'bool',
            },
        });
        const decoded = api.createType(
            'Vec<BetaChainPosition>' as any,
            raw.toU8a(true)
        ) as unknown as Array<any>;
        return Array.from(decoded)
            .map(position => ({
                hotkey: position.hotkey.toString(),
                beta: BigInt(position.beta.toString()),
                // The chain's display_beta is rao-scaled (display_beta *
                // display_price = rao); the UI's β is 1e9 of those units so
                // that β × display_price (TAO per β) is TAO.
                displayBeta: u64f64ToNumber(position.displayBeta) / RAO_PER_TAO,
                displayPrice: u64f64ToNumber(position.displayPrice),
                valueRao: BigInt(position.valueTao.toString()),
                spotValueRao: BigInt(position.spotValueTao.toString()),
                provisional: position.provisional.isTrue ?? Boolean(position.provisional),
            }))
            .sort((a, b) => (b.valueRao > a.valueRao ? 1 : b.valueRao < a.valueRao ? -1 : 0));
    } catch (error) {
        console.error('Failed to fetch beta portfolio:', error);
        throw error;
    }
}

/** A fund's validator-directed trading (swap_basket) status, from the chain. */
export interface BasketTradingStatus {
    /** Network-wide gate (`BasketTradingEnabled`). */
    enabled: boolean;
    /** Governance froze this fund's trading (`BasketTradingFrozen[hotkey]`). */
    frozen: boolean;
    /** Blocks for an empty turnover bucket to refill completely. */
    refillBlocks: number;
    /** TAO the bucket holds now: the most a trade at this block could push through, in rao. */
    taoAvailableRao: bigint;
    /** The bucket's capacity: the daily turnover cap's share of current NAV, in rao. */
    budgetRao: bigint;
}

/**
 * Reads `BetaBasketRuntimeApi_get_basket_trading_status(hotkey)` (spec 464+)
 * via state_call. Returns null when the node lacks the runtime API or the
 * call fails; callers render nothing in that case.
 */
export async function getBasketTradingStatus(
    api: ApiPromise,
    hotkey: string
): Promise<BasketTradingStatus | null> {
    try {
        const stateCall = (api.rpc as any).state?.call;
        if (!stateCall) {
            return null;
        }
        const encodedHotkey = api.createType('AccountId32', hotkey).toHex();
        const raw = await stateCall(
            'BetaBasketRuntimeApi_get_basket_trading_status',
            encodedHotkey
        );
        // Positional SCALE decode of pallet `BasketTradingStatus`
        // (pallets/subtensor/src/rpc_info/basket_info.rs); registering again is
        // an idempotent override.
        api.registry.register({
            BasketChainTradingStatus: {
                enabled: 'bool',
                frozen: 'bool',
                refillBlocks: 'u64',
                taoAvailable: 'u64',
                budgetTao: 'u64',
            },
        });
        const decoded = api.createType('BasketChainTradingStatus' as any, raw.toU8a(true)) as any;
        return {
            enabled: decoded.enabled.isTrue ?? Boolean(decoded.enabled),
            frozen: decoded.frozen.isTrue ?? Boolean(decoded.frozen),
            refillBlocks: Number(decoded.refillBlocks.toString()),
            taoAvailableRao: BigInt(decoded.taoAvailable.toString()),
            budgetRao: BigInt(decoded.budgetTao.toString()),
        };
    } catch (error) {
        console.error('Failed to fetch basket trading status:', error);
        return null;
    }
}

export async function subnetEmaTaoFlows(
    api: ApiPromise
): Promise<Record<number, { blockNumber: number; value: number; excessTao: number }> | null> {
    try {
        const [userResult, excessResult] = await Promise.all([
            api.query.subtensorModule.subnetEmaTaoFlow.entries(),
            api.query.subtensorModule.subnetExcessTao.entries(),
        ]);

        const excessTaoByNetuid = new Map<number, number>();
        excessResult.forEach(([netuid, value]) => {
            const netuidHuman = netuid.toHuman() as any;
            const netuidValue = Array.isArray(netuidHuman)
                ? Number(netuidHuman[0])
                : Number(netuidHuman);
            excessTaoByNetuid.set(netuidValue, Number(value.toString()) / RAO_PER_TAO);
        });

        const parseFlowEntries = (flowEntries: typeof userResult) =>
            flowEntries.map(([netuid, value]) => {
                const netuidHuman = netuid.toHuman() as any;
                const valueHuman = value.toHuman() as any;

                // netuid is wrapped in an array: [1] -> extract first element
                const netuidValue = Array.isArray(netuidHuman)
                    ? Number(netuidHuman[0])
                    : Number(netuidHuman);

                // value is a tuple: [blockNumber, { bits: ... }]
                const blockNumber = Number(valueHuman[0].replace(/,/g, ''));
                const bitsObject = valueHuman[1];

                // Convert bits to float by dividing by 2^64
                const bitsValue =
                    typeof bitsObject === 'object' && bitsObject.bits
                        ? fixedToFloat(bitsObject.bits.replace(/,/g, ''))
                        : 0;

                return { netuid: netuidValue, blockNumber, value: bitsValue / RAO_PER_TAO };
            });

        const entries = parseFlowEntries(userResult);
        return entries.reduce(
            (acc, entry) => {
                acc[entry.netuid] = {
                    blockNumber: entry.blockNumber,
                    value: entry.value,
                    excessTao: excessTaoByNetuid.get(entry.netuid) ?? 0,
                };
                return acc;
            },
            {} as Record<number, { blockNumber: number; value: number; excessTao: number }>
        );
    } catch (error: any) {
        console.error('Error fetching subnet ema tao flow:', error);
        return null;
    }
}

export async function taoFlowCutoff(api: ApiPromise): Promise<number> {
    try {
        const result = await api.query.subtensorModule.taoFlowCutoff();
        const resultHuman = result.toHuman() as any;

        // SubstrateFixedFixedI128 returns an object with bits property
        if (typeof resultHuman === 'object' && resultHuman.bits) {
            return fixedToFloat(resultHuman);
        }

        return fixedToFloat(result);
    } catch (error: any) {
        console.error('Error fetching tao flow cutoff:', error);
        throw new Error(`Failed to get tao flow cutoff: ${error.message}`);
    }
}
