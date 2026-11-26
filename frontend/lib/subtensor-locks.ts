import { ApiPromise } from '@polkadot/api';

import { fixedToFloat } from '@/lib/data-utils';
import { callWithTimeout } from '@/lib/request-timeout';
import { RAO_PER_TAO, getCurrentBlockNumber } from '@/lib/subtensor-utils';

// Conviction locked-stake reads and math (chain feature since spec ~423).
// Chain rules that shape this module:
// - One lock per coldkey per subnet; top-ups must reuse the lock's hotkey.
// - New locks are decaying by default; DecayingLock storage stores `false`
//   for perpetual and is ABSENT for the decaying default.
// - Lock/HotkeyLock/OwnerLock storage hold a checkpoint at last_update and
//   must be rolled forward to the current block for display; the
//   getColdkeyLock runtime call returns values already rolled forward.
// - Locks targeting the subnet-owner hotkey have conviction pinned to the
//   locked mass (instant maturity).

export type LockMode = 'perpetual' | 'decaying';

/** Decoded chain LockState checkpoint, in alpha units (not rao). */
export interface LockCheckpoint {
    lockedMass: number;
    conviction: number;
    /** Block number of the last on-chain roll-forward. */
    lastUpdate: number;
}

export interface ColdkeyLockRow extends LockCheckpoint {
    netuid: number;
    /** Conviction hotkey (lock recipient — not necessarily a staking hotkey). */
    hotkey: string;
    mode: LockMode;
    /** Blocks between the lock's last mutation and the block this row was fetched at. */
    blocksSinceUpdate: number;
    /** True when the conviction hotkey is the subnet owner's (conviction pinned to mass). */
    isOwnerHotkey: boolean;
}

export interface LockRates {
    /** Conviction growth time constant, in blocks. Governance-settable. */
    maturityRate: number;
    /** Locked-mass decay time constant, in blocks. Governance-settable. */
    unlockRate: number;
    currentBlock: number;
}

export interface SubnetConvictionHotkey {
    hotkey: string;
    conviction: number;
    lockedMass: number;
    mode: LockMode;
    isOwner: boolean;
}

export interface SubnetConvictionSummary {
    ownerPerpetual: LockCheckpoint | null;
    ownerDecaying: LockCheckpoint | null;
    nonOwnerPerpetualTotal: number;
    nonOwnerDecayingTotal: number;
    totalLocked: number;
    topHotkeys: SubnetConvictionHotkey[];
    mostConvictedHotkey: string | null;
}

// Conviction-lock pallet errors, mapped to copy a user can act on. They come
// from do_lock_stake / do_set_perpetual_lock and from every stake exit the lock
// floors (unstake, cross-subnet swap, transfer), so the copy names the lock
// rather than the extrinsic. Some names are shared with plain staking paths,
// so their copy must hold there too. Dispatch errors surface as
// "subtensorModule.<Name>: <docs>".
export const LOCK_ERROR_MESSAGES: Record<string, string> = {
    InsufficientStakeForLock: 'Lock amount exceeds your total alpha staked on this subnet.',
    LockHotkeyMismatch:
        'A lock on this subnet already uses a different conviction hotkey. Lock top-ups and incoming transfers must use that hotkey.',
    AmountTooLow: 'Amount must be greater than zero.',
    NoExistingLock: 'No lock exists on this subnet for your coldkey.',
    AccountRejectsLockedAlpha: 'The destination coldkey does not accept locked alpha.',
    HotKeyAccountNotExists: 'That hotkey does not exist on chain.',
    SubnetNotExists: 'Subnet does not exist.',
    // Raised by conviction locks and by miner collateral alike.
    StakeUnavailable:
        'This amount dips into alpha that is locked on this subnet. Only the unlocked part of your stake can leave it.',
};

/**
 * Replaces a raw dispatch-error string with friendlier copy when the error is
 * a known lock error. The name must stand alone: `AmountTooLow` must not
 * claim `StakeAmountTooLow`, which has its own minimum-stake copy.
 */
export function friendlyLockError(message: string): string {
    for (const [name, friendly] of Object.entries(LOCK_ERROR_MESSAGES)) {
        if (new RegExp(`\\b${name}\\b`).test(message)) {
            return friendly;
        }
    }
    return message;
}

/** Parses a rao amount that may arrive as a number, bigint, or (comma/hex) string. */
function raoToAlpha(value: unknown): number {
    if (typeof value === 'number') return value / RAO_PER_TAO;
    if (typeof value === 'bigint') return Number(value) / RAO_PER_TAO;
    if (typeof value === 'string') {
        return Number(BigInt(value.replace(/,/g, ''))) / RAO_PER_TAO;
    }
    return NaN;
}

/** Decodes a U64F64 fixed-point value ({ bits }, hex string, or plain number) to alpha units. */
function fixedRaoToAlpha(value: unknown): number {
    if (value === null || value === undefined) return NaN;
    if (typeof value === 'object' && (value as any).bits !== undefined) {
        const bits = (value as any).bits.toString().replace(/,/g, '');
        return fixedToFloat(bits) / RAO_PER_TAO;
    }
    if (typeof value === 'string') {
        return fixedToFloat(value.replace(/,/g, '')) / RAO_PER_TAO;
    }
    return fixedToFloat(value) / RAO_PER_TAO;
}

/**
 * Decodes a chain LockState (from a storage read or the getColdkeyLock
 * runtime call) into alpha units. Accepts a codec (Option or struct) or an
 * already-JSON value. Returns null for a missing lock or an undecodable value.
 */
export function decodeLockState(raw: any): LockCheckpoint | null {
    try {
        if (raw === null || raw === undefined) return null;

        let value = raw;
        if (typeof value.isNone === 'boolean') {
            if (value.isNone) return null;
            value = value.unwrap();
        }
        if (typeof value.toJSON === 'function') {
            value = value.toJSON();
        }
        if (value === null || typeof value !== 'object') return null;

        const lockedMassRaw = value.lockedMass ?? value.locked_mass;
        const convictionRaw = value.conviction;
        const lastUpdateRaw = value.lastUpdate ?? value.last_update;
        if (lockedMassRaw === undefined || lastUpdateRaw === undefined) return null;

        const checkpoint: LockCheckpoint = {
            lockedMass: raoToAlpha(lockedMassRaw),
            conviction: fixedRaoToAlpha(convictionRaw),
            lastUpdate:
                typeof lastUpdateRaw === 'string'
                    ? Number(lastUpdateRaw.replace(/,/g, ''))
                    : Number(lastUpdateRaw),
        };
        if (
            [checkpoint.lockedMass, checkpoint.conviction, checkpoint.lastUpdate].some(Number.isNaN)
        ) {
            return null;
        }
        return checkpoint;
    } catch (error) {
        console.error('Error decoding lock state:', error, raw);
        return null;
    }
}

/**
 * Rolls a stored lock checkpoint forward to `currentBlock`, mirroring the
 * chain's calculate_decayed_mass_and_conviction (subtensor lock.rs).
 *
 * Perpetual: mass constant; conviction closes the gap to mass exponentially
 * with time constant maturityRate.
 * Decaying: mass decays with time constant unlockRate; conviction is the
 * maturity-kernel convolution of the decaying mass, so it can legitimately
 * exceed the remaining mass past its peak (it never exceeds the checkpoint
 * mass).
 * Locks to the subnet-owner hotkey are pinned: conviction equals mass.
 */
export function rollForwardLock(
    checkpoint: LockCheckpoint,
    currentBlock: number,
    rates: { maturityRate: number; unlockRate: number },
    mode: LockMode,
    isOwnerHotkey: boolean = false
): { lockedMass: number; conviction: number } {
    const m = checkpoint.lockedMass;
    const c0 = checkpoint.conviction;
    const dt = Math.max(0, currentBlock - checkpoint.lastUpdate);

    if (isOwnerHotkey) {
        const mass = mode === 'decaying' ? m * Math.exp(-dt / rates.unlockRate) : m;
        return { lockedMass: mass, conviction: mass };
    }
    if (dt === 0) {
        return { lockedMass: m, conviction: Math.min(Math.max(c0, 0), m) };
    }

    const maturityDecay = Math.exp(-dt / rates.maturityRate);

    if (mode === 'perpetual') {
        const conviction = m - (m - c0) * maturityDecay;
        return { lockedMass: m, conviction: Math.min(Math.max(conviction, 0), m) };
    }

    const unlockDecay = Math.exp(-dt / rates.unlockRate);
    const newMass = m * unlockDecay;
    let convictionFromMass: number;
    if (rates.unlockRate === rates.maturityRate) {
        convictionFromMass = m * (dt / rates.maturityRate) * maturityDecay;
    } else {
        const gamma =
            (rates.unlockRate * (unlockDecay - maturityDecay)) /
            (rates.unlockRate - rates.maturityRate);
        convictionFromMass = m * Math.max(gamma, 0);
    }
    const conviction = c0 * maturityDecay + convictionFromMass;
    return { lockedMass: newMass, conviction: Math.min(Math.max(conviction, 0), m) };
}

/**
 * Blocks until a PERPETUAL lock's conviction reaches `fraction` of its locked
 * mass (conviction only approaches the mass asymptotically, so "matured" is
 * expressed against a threshold). Returns 0 when already there, null when the
 * lock is empty.
 *
 * Closed form from c(t) = m − (m − c0)·e^(−t/τ):
 *   t = τ · ln((m − c0) / ((1 − fraction)·m))
 */
export function blocksToConvictionFraction(
    current: { lockedMass: number; conviction: number },
    maturityRate: number,
    fraction: number = 0.95
): number | null {
    const m = current.lockedMass;
    if (m <= 0) return null;
    const c0 = Math.min(Math.max(current.conviction, 0), m);
    if (c0 >= fraction * m) return 0;
    return Math.ceil(maturityRate * Math.log((m - c0) / ((1 - fraction) * m)));
}

/**
 * Blocks until a DECAYING lock's conviction catches up with its (also
 * decaying) locked mass — the conviction peak, where the two curves cross.
 * Returns 0 when conviction already ≥ mass (past the peak), null when the
 * lock is empty or no crossing is found within the search horizon.
 *
 * The crossing of c(t) and m(t) is transcendental, so this bisects using the
 * same roll-forward the display uses.
 */
export function blocksToConvictionPeak(
    current: { lockedMass: number; conviction: number },
    rates: { maturityRate: number; unlockRate: number }
): number | null {
    const m = current.lockedMass;
    if (m <= 0) return null;
    if (current.conviction >= m) return 0;

    const checkpoint: LockCheckpoint = {
        lockedMass: m,
        conviction: current.conviction,
        lastUpdate: 0,
    };
    const gap = (dt: number) => {
        const rolled = rollForwardLock(checkpoint, dt, rates, 'decaying');
        return rolled.conviction - rolled.lockedMass;
    };

    let hi = Math.max(rates.maturityRate, rates.unlockRate);
    const horizon = hi * 10;
    while (gap(hi) < 0) {
        hi *= 2;
        if (hi > horizon) return null;
    }
    let lo = 0;
    for (let i = 0; i < 50 && hi - lo > 1; i++) {
        const mid = (lo + hi) / 2;
        if (gap(mid) < 0) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    return Math.ceil(hi);
}

export async function getLockRates(api: ApiPromise): Promise<LockRates> {
    return callWithTimeout(
        async () => {
            const [maturityRate, unlockRate, currentBlock] = await Promise.all([
                api.query.subtensorModule.maturityRate(),
                api.query.subtensorModule.unlockRate(),
                getCurrentBlockNumber(api),
            ]);
            return {
                maturityRate: Number(maturityRate.toString().replace(/,/g, '')),
                unlockRate: Number(unlockRate.toString().replace(/,/g, '')),
                currentBlock,
            };
        },
        { source: 'lock rates' }
    );
}

/**
 * The coldkey's lock on one subnet, rolled forward to the current block by
 * the chain (getColdkeyLock runtime call). Null when no lock exists.
 */
export async function getColdkeyLockForSubnet(
    api: ApiPromise,
    coldkey: string,
    netuid: number
): Promise<LockCheckpoint | null> {
    return callWithTimeout(
        async () => {
            const result = await api.call.stakeInfoRuntimeApi.getColdkeyLock(coldkey, netuid);
            return decodeLockState(result);
        },
        { source: `SN${netuid} coldkey lock` }
    );
}

/** What a same-subnet transfer to another coldkey does to the sender's conviction. */
export interface TransferConvictionOutcome {
    /** Hotkey the sender's lock sits on. */
    lockHotkey: string;
    /** Hotkey the lock lands on: the recipient's existing lock hotkey, else the transfer hotkey. */
    landingHotkey: string;
    /**
     * The recipient's existing lock hotkey on the subnet, if any. The chain
     * rejects a transfer that carries locked alpha onto another hotkey
     * (`LockHotkeyMismatch`).
     */
    recipientLockHotkey: string | null;
    /** Sender's lock, rolled forward to the current block, in alpha. */
    lockedMass: number;
    conviction: number;
    /** False when the carried conviction is reset to zero on arrival. */
    survives: boolean;
}

/**
 * Conviction follows a lock between hotkeys only when both hotkeys are owned
 * by the same coldkey (subtensor `conviction_survives_hotkey_change`, shared
 * by move_lock and transfer_lock). Unowned hotkeys share the zero owner, so
 * they compare equal, as on chain.
 */
export function convictionSurvivesTransfer(
    lockHotkeyOwner: string,
    landingHotkeyOwner: string
): boolean {
    return lockHotkeyOwner === landingHotkeyOwner;
}

/**
 * Conviction that leaves with `lockedCarried` alpha out of a lock of
 * `lockedMass`: the chain moves it in proportion to the locked mass moved.
 */
export function convictionCarried(
    conviction: number,
    lockedCarried: number,
    lockedMass: number
): number {
    if (!(lockedMass > 0) || !(lockedCarried > 0) || !(conviction > 0)) return 0;
    return conviction * Math.min(lockedCarried / lockedMass, 1);
}

/** The coldkey's lock hotkey on one subnet (at most one lock per coldkey and subnet). */
async function getColdkeyLockHotkey(
    api: ApiPromise,
    coldkey: string,
    netuid: number
): Promise<string | null> {
    const entries = await api.query.subtensorModule.lock.entries(coldkey, netuid);
    return entries.length > 0 ? entries[0][0].args[2].toString() : null;
}

/**
 * Whether the conviction a same-subnet transfer carries to `destinationColdkey`
 * survives. Null when the sender has no lock on the subnet. Throws on failure.
 */
export async function getTransferConvictionOutcome(
    api: ApiPromise,
    input: { coldkey: string; destinationColdkey: string; netuid: number; transferHotkey: string }
): Promise<TransferConvictionOutcome | null> {
    const { coldkey, destinationColdkey, netuid, transferHotkey } = input;
    return callWithTimeout(
        async () => {
            const [lockHotkey, recipientLockHotkey, rolled] = await Promise.all([
                getColdkeyLockHotkey(api, coldkey, netuid),
                getColdkeyLockHotkey(api, destinationColdkey, netuid),
                getColdkeyLockForSubnet(api, coldkey, netuid),
            ]);
            if (!lockHotkey || !rolled) return null;
            const landingHotkey = recipientLockHotkey ?? transferHotkey;
            const [lockOwner, landingOwner] = await api.query.subtensorModule.owner.multi([
                lockHotkey,
                landingHotkey,
            ]);
            return {
                lockHotkey,
                landingHotkey,
                recipientLockHotkey,
                lockedMass: rolled.lockedMass,
                conviction: rolled.conviction,
                survives: convictionSurvivesTransfer(lockOwner.toString(), landingOwner.toString()),
            };
        },
        { source: `SN${netuid} transfer conviction` }
    );
}

function isPerpetualFromDecayingLockValue(raw: any): boolean {
    // DecayingLock semantics: absent => decaying (default); stored false =>
    // perpetual; stored true => decaying.
    const value = typeof raw?.toJSON === 'function' ? raw.toJSON() : raw;
    return value === false;
}

/**
 * All locks for a coldkey (at most one per subnet), rolled forward to the
 * current block.
 *
 * Throws on failure. An empty array means "this coldkey has no locks", so it
 * must never stand in for a failed read.
 */
export async function getColdkeyLocks(api: ApiPromise, coldkey: string): Promise<ColdkeyLockRow[]> {
    return callWithTimeout(
        async () => {
            // Lock is a triple map keyed (coldkey, netuid, hotkey); partial
            // iteration on coldkey yields exactly this coldkey's locks.
            const entries = await api.query.subtensorModule.lock.entries(coldkey);
            if (entries.length === 0) return [];

            const keyed = entries.map(([key, value]) => {
                const netuid = Number(key.args[1].toString().replace(/,/g, ''));
                const hotkey = key.args[2].toString();
                return { netuid, hotkey, checkpoint: decodeLockState(value) };
            });

            // Per-subnet runtime-call failures must not reject the whole
            // fetch — the storage checkpoints already hold every lock, so a
            // failed roll-forward call degrades to rolling that checkpoint
            // forward client-side instead.
            const [rolledResults, modes, rates, ownerHotkeys] = await Promise.all([
                Promise.allSettled(
                    keyed.map(({ netuid }) => getColdkeyLockForSubnet(api, coldkey, netuid))
                ),
                api.query.subtensorModule.decayingLock.multi(
                    keyed.map(({ netuid }) => [coldkey, netuid])
                ),
                getLockRates(api),
                // Owner hotkeys per subnet, so the client-side fallback can
                // apply the owner conviction pinning the runtime call would.
                api.query.subtensorModule.subnetOwnerHotkey.multi(
                    keyed.map(({ netuid }) => netuid)
                ),
            ]);

            return keyed
                .map(({ netuid, hotkey, checkpoint }, i) => {
                    const mode: LockMode = isPerpetualFromDecayingLockValue(modes[i])
                        ? 'perpetual'
                        : 'decaying';
                    const rolledResult = rolledResults[i];
                    const isOwnerHotkey = hotkey === ownerHotkeys[i]?.toString();
                    const current =
                        rolledResult.status === 'fulfilled' && rolledResult.value !== null
                            ? rolledResult.value
                            : checkpoint
                              ? {
                                    ...rollForwardLock(
                                        checkpoint,
                                        rates.currentBlock,
                                        rates,
                                        mode,
                                        isOwnerHotkey
                                    ),
                                    lastUpdate: checkpoint.lastUpdate,
                                }
                              : null;
                    if (!current) return null;
                    // Mass/conviction come rolled forward to the current
                    // block, but the runtime call also rolls lastUpdate to
                    // "now" — keep the storage checkpoint's block, which is
                    // the lock's actual last mutation.
                    const lastUpdate = checkpoint?.lastUpdate ?? current.lastUpdate;
                    return {
                        netuid,
                        hotkey,
                        mode,
                        lockedMass: current.lockedMass,
                        conviction: current.conviction,
                        lastUpdate,
                        blocksSinceUpdate: Math.max(0, rates.currentBlock - lastUpdate),
                        isOwnerHotkey,
                    };
                })
                .filter((row): row is ColdkeyLockRow => row !== null)
                .sort((a, b) => b.lockedMass - a.lockedMass);
        },
        { source: 'coldkey locks' }
    );
}

// ValueQuery default when a subnet has no owner hotkey set (all-zero AccountId).
const ZERO_ACCOUNT = '5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM';

/**
 * The subnet owner's hotkey, or null when unset. Locks targeting this hotkey
 * have conviction pinned to the locked mass (instant maturity).
 */
export async function getSubnetOwnerHotkey(
    api: ApiPromise,
    netuid: number
): Promise<string | null> {
    const result = await api.query.subtensorModule.subnetOwnerHotkey(netuid);
    const hotkey = result.toString();
    return hotkey && hotkey !== ZERO_ACCOUNT ? hotkey : null;
}

/** Total conviction for a hotkey on a subnet, summed over all locking coldkeys. */
export async function getHotkeyConviction(
    api: ApiPromise,
    hotkey: string,
    netuid: number
): Promise<number> {
    const result = await api.call.stakeInfoRuntimeApi.getHotkeyConviction(hotkey, netuid);
    return fixedRaoToAlpha(result.toJSON());
}

export async function getMostConvictedHotkey(
    api: ApiPromise,
    netuid: number
): Promise<string | null> {
    const result: any = await api.call.stakeInfoRuntimeApi.getMostConvictedHotkeyOnSubnet(netuid);
    // Unwrap the Option and stringify the inner AccountId codec directly, so
    // the returned ss58 is never wrapped in Option/JSON formatting.
    if (typeof result?.isSome === 'boolean') {
        return result.isSome ? result.unwrap().toString() : null;
    }
    const value = result?.toJSON?.() ?? null;
    return value ? String(value) : null;
}

const TOP_HOTKEYS_COUNT = 5;

/**
 * Subnet-wide conviction aggregates. The aggregate storage items are
 * checkpoints, so each is rolled forward client-side; the top hotkeys'
 * convictions are then refined with the chain-authoritative
 * getHotkeyConviction runtime call.
 */
export async function getSubnetConvictionSummary(
    api: ApiPromise,
    netuid: number
): Promise<SubnetConvictionSummary> {
    return callWithTimeout(
        async () => {
            const [
                ownerLockRaw,
                decayingOwnerLockRaw,
                hotkeyLockEntries,
                decayingHotkeyLockEntries,
                ownerHotkeyRaw,
                rates,
                mostConvictedHotkey,
            ] = await Promise.all([
                api.query.subtensorModule.ownerLock(netuid),
                api.query.subtensorModule.decayingOwnerLock(netuid),
                api.query.subtensorModule.hotkeyLock.entries(netuid),
                api.query.subtensorModule.decayingHotkeyLock.entries(netuid),
                api.query.subtensorModule.subnetOwnerHotkey(netuid),
                getLockRates(api),
                // Optional: only feeds the "Most convicted" badge, so a
                // failure degrades to no badge instead of no summary.
                getMostConvictedHotkey(api, netuid).catch(() => null),
            ]);

            const ownerHotkey = ownerHotkeyRaw.toString();
            const roll = (cp: LockCheckpoint | null, mode: LockMode, isOwner: boolean) =>
                cp ? rollForwardLock(cp, rates.currentBlock, rates, mode, isOwner) : null;

            const ownerPerpetualCp = decodeLockState(ownerLockRaw);
            const ownerDecayingCp = decodeLockState(decayingOwnerLockRaw);
            const ownerPerpetual = roll(ownerPerpetualCp, 'perpetual', true);
            const ownerDecaying = roll(ownerDecayingCp, 'decaying', true);

            // Per-hotkey non-owner aggregates; a hotkey may hold both
            // perpetual and decaying mass (from different coldkeys).
            const byHotkey = new Map<
                string,
                {
                    perpetual: { lockedMass: number; conviction: number } | null;
                    decaying: { lockedMass: number; conviction: number } | null;
                }
            >();
            const collect = (entries: typeof hotkeyLockEntries, mode: LockMode) => {
                for (const [key, value] of entries) {
                    const hotkey = key.args[1].toString();
                    const rolled = roll(decodeLockState(value), mode, hotkey === ownerHotkey);
                    if (!rolled || rolled.lockedMass <= 0) continue;
                    const slot = byHotkey.get(hotkey) ?? { perpetual: null, decaying: null };
                    slot[mode] = rolled;
                    byHotkey.set(hotkey, slot);
                }
            };
            collect(hotkeyLockEntries, 'perpetual');
            collect(decayingHotkeyLockEntries, 'decaying');

            let nonOwnerPerpetualTotal = 0;
            let nonOwnerDecayingTotal = 0;
            const merged: SubnetConvictionHotkey[] = [];
            for (const [hotkey, { perpetual, decaying }] of byHotkey) {
                const perpMass = perpetual?.lockedMass ?? 0;
                const decayMass = decaying?.lockedMass ?? 0;
                nonOwnerPerpetualTotal += perpMass;
                nonOwnerDecayingTotal += decayMass;
                merged.push({
                    hotkey,
                    lockedMass: perpMass + decayMass,
                    conviction: (perpetual?.conviction ?? 0) + (decaying?.conviction ?? 0),
                    mode: perpMass >= decayMass ? 'perpetual' : 'decaying',
                    isOwner: hotkey === ownerHotkey,
                });
            }
            // Owner-hotkey locks (from any coldkey) aggregate into the
            // OwnerLock items, never HotkeyLock — but merge additively into
            // any existing row so the owner's mass is counted exactly once
            // even if that invariant ever changes.
            const ownerMass = (ownerPerpetual?.lockedMass ?? 0) + (ownerDecaying?.lockedMass ?? 0);
            if (ownerMass > 0) {
                const ownerMode: LockMode =
                    (ownerPerpetual?.lockedMass ?? 0) >= (ownerDecaying?.lockedMass ?? 0)
                        ? 'perpetual'
                        : 'decaying';
                const existing = merged.find(row => row.hotkey === ownerHotkey);
                if (existing) {
                    existing.lockedMass += ownerMass;
                    // Owner-hotkey locks have conviction pinned to mass.
                    existing.conviction += ownerMass;
                    existing.mode = ownerMode;
                    existing.isOwner = true;
                } else {
                    merged.push({
                        hotkey: ownerHotkey,
                        lockedMass: ownerMass,
                        conviction: ownerMass,
                        mode: ownerMode,
                        isOwner: true,
                    });
                }
            }

            merged.sort((a, b) => b.conviction - a.conviction);
            const topHotkeys = merged.slice(0, TOP_HOTKEYS_COUNT);

            // Refine top rows with chain-computed conviction (also corrects
            // any drift from the client-side roll-forward).
            await Promise.all(
                topHotkeys.map(async row => {
                    try {
                        row.conviction = await getHotkeyConviction(api, row.hotkey, netuid);
                    } catch {
                        // keep the client-side value
                    }
                })
            );
            topHotkeys.sort((a, b) => b.conviction - a.conviction);

            const ownerPerpetualOut = ownerPerpetual
                ? { ...ownerPerpetual, lastUpdate: ownerPerpetualCp!.lastUpdate }
                : null;
            const ownerDecayingOut = ownerDecaying
                ? { ...ownerDecaying, lastUpdate: ownerDecayingCp!.lastUpdate }
                : null;

            return {
                ownerPerpetual: ownerPerpetualOut,
                ownerDecaying: ownerDecayingOut,
                nonOwnerPerpetualTotal,
                nonOwnerDecayingTotal,
                totalLocked: ownerMass + nonOwnerPerpetualTotal + nonOwnerDecayingTotal,
                topHotkeys,
                mostConvictedHotkey,
            };
        },
        { source: `SN${netuid} conviction` }
    );
}
