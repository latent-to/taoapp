import { describe, expect, it, vi } from 'vitest';
import type { ApiPromise } from '@polkadot/api';

import { RAO_PER_TAO } from '../subtensor-utils';
import {
    LOCK_ERROR_MESSAGES,
    blocksToConvictionFraction,
    blocksToConvictionPeak,
    convictionCarried,
    convictionSurvivesTransfer,
    decodeLockState,
    friendlyLockError,
    getTransferConvictionOutcome,
    rollForwardLock,
} from '../subtensor-locks';

// Mainnet values at time of writing; the math must hold for any rates.
const RATES = { maturityRate: 311_622, unlockRate: 934_866 };

const checkpoint = (lockedMass: number, conviction: number, lastUpdate = 0) => ({
    lockedMass,
    conviction,
    lastUpdate,
});

describe('rollForwardLock', () => {
    it('returns the checkpoint unchanged when no blocks have elapsed', () => {
        const result = rollForwardLock(checkpoint(100, 40, 500), 500, RATES, 'perpetual');
        expect(result.lockedMass).toBe(100);
        expect(result.conviction).toBe(40);
    });

    it('perpetual: mass is constant and conviction closes 63.2% of the gap at one time constant', () => {
        const result = rollForwardLock(checkpoint(100, 0), RATES.maturityRate, RATES, 'perpetual');
        expect(result.lockedMass).toBe(100);
        expect(result.conviction).toBeCloseTo(100 * (1 - Math.exp(-1)), 6);
    });

    it('perpetual: conviction approaches the locked mass as time grows', () => {
        const result = rollForwardLock(
            checkpoint(100, 0),
            RATES.maturityRate * 50,
            RATES,
            'perpetual'
        );
        expect(result.conviction).toBeGreaterThan(99.99);
        expect(result.conviction).toBeLessThanOrEqual(100);
    });

    it('decaying: mass halves after unlockRate·ln2 blocks', () => {
        const dt = Math.round(RATES.unlockRate * Math.LN2);
        const result = rollForwardLock(checkpoint(100, 0), dt, RATES, 'decaying');
        expect(result.lockedMass).toBeCloseTo(50, 2);
    });

    it('decaying: general-form conviction matches the small-dt Taylor expansion m·dt/τm', () => {
        const dt = 100; // dt ≪ both time constants
        const result = rollForwardLock(checkpoint(100, 0), dt, RATES, 'decaying');
        expect(result.conviction).toBeCloseTo((100 * dt) / RATES.maturityRate, 4);
    });

    it('decaying: equal-rate branch matches exp(-dt/τ)·(c0 + m·dt/τ)', () => {
        const equalRates = { maturityRate: 1000, unlockRate: 1000 };
        const dt = 1500;
        const result = rollForwardLock(checkpoint(100, 20), dt, equalRates, 'decaying');
        const expected = Math.exp(-dt / 1000) * (20 + 100 * (dt / 1000));
        expect(result.conviction).toBeCloseTo(expected, 6);
    });

    it('decaying: conviction may exceed the rolled-forward mass after the peak', () => {
        // Past the conviction peak (~71 days on mainnet rates), accumulated
        // conviction legitimately exceeds the remaining locked mass.
        const result = rollForwardLock(checkpoint(100, 0), RATES.unlockRate, RATES, 'decaying');
        expect(result.conviction).toBeGreaterThan(result.lockedMass);
        expect(result.conviction).toBeLessThanOrEqual(100);
    });

    it('pins conviction to mass for locks targeting the subnet-owner hotkey', () => {
        const perpetual = rollForwardLock(checkpoint(100, 0), 10, RATES, 'perpetual', true);
        expect(perpetual.conviction).toBe(perpetual.lockedMass);
        expect(perpetual.lockedMass).toBe(100);

        const decaying = rollForwardLock(
            checkpoint(100, 0),
            RATES.unlockRate,
            RATES,
            'decaying',
            true
        );
        expect(decaying.conviction).toBe(decaying.lockedMass);
        expect(decaying.lockedMass).toBeCloseTo(100 * Math.exp(-1), 6);
    });

    it('clamps conviction to [0, checkpoint mass]', () => {
        const over = rollForwardLock(checkpoint(100, 150, 0), 0, RATES, 'perpetual');
        expect(over.conviction).toBe(100);
        const under = rollForwardLock(checkpoint(100, -5, 0), 0, RATES, 'perpetual');
        expect(under.conviction).toBe(0);
    });
});

describe('decodeLockState', () => {
    const RAO = 1_000_000_000;
    const U64F64_ONE = BigInt(1) << BigInt(64);

    it('decodes a plain toJSON-shaped value with numeric fields', () => {
        const convictionBits = (BigInt(25 * RAO) * U64F64_ONE).toString();
        const result = decodeLockState({
            lockedMass: 100 * RAO,
            conviction: { bits: convictionBits },
            lastUpdate: 123_456,
        });
        expect(result).not.toBeNull();
        expect(result!.lockedMass).toBe(100);
        expect(result!.conviction).toBeCloseTo(25, 6);
        expect(result!.lastUpdate).toBe(123_456);
    });

    it('decodes hex bits and snake_case field names', () => {
        const convictionBits = '0x' + (BigInt(50 * RAO) * U64F64_ONE).toString(16);
        const result = decodeLockState({
            locked_mass: String(200 * RAO),
            conviction: { bits: convictionBits },
            last_update: '7,264,727',
        });
        expect(result).not.toBeNull();
        expect(result!.lockedMass).toBe(200);
        expect(result!.conviction).toBeCloseTo(50, 6);
        expect(result!.lastUpdate).toBe(7_264_727);
    });

    it('decodes comma-formatted toHuman-style strings', () => {
        const result = decodeLockState({
            lockedMass: '1,000,000,000',
            conviction: { bits: '0' },
            lastUpdate: '10',
        });
        expect(result).not.toBeNull();
        expect(result!.lockedMass).toBe(1);
        expect(result!.conviction).toBe(0);
    });

    it('returns null for missing locks and undecodable values', () => {
        expect(decodeLockState(null)).toBeNull();
        expect(decodeLockState(undefined)).toBeNull();
        expect(decodeLockState({ isNone: true })).toBeNull();
        expect(
            decodeLockState({ lockedMass: 'not-a-number', conviction: 0, lastUpdate: 1 })
        ).toBeNull();
        expect(decodeLockState({ conviction: 0 })).toBeNull();
    });

    it('unwraps a Some option codec', () => {
        const inner = {
            lockedMass: RAO,
            conviction: { bits: '0' },
            lastUpdate: 5,
        };
        const result = decodeLockState({
            isNone: false,
            unwrap: () => ({ toJSON: () => inner }),
        });
        expect(result).not.toBeNull();
        expect(result!.lockedMass).toBe(1);
        expect(result!.lastUpdate).toBe(5);
    });
});

describe('blocksToConvictionFraction', () => {
    it('is one time constant to 63.2% and ~3τ to 95% for a fresh lock', () => {
        const fresh = { lockedMass: 100, conviction: 0 };
        expect(blocksToConvictionFraction(fresh, RATES.maturityRate, 1 - Math.exp(-1))).toBe(
            RATES.maturityRate
        );
        const to95 = blocksToConvictionFraction(fresh, RATES.maturityRate)!;
        expect(to95 / RATES.maturityRate).toBeCloseTo(Math.log(20), 3);
    });

    it('returns 0 when already at the threshold and null for an empty lock', () => {
        expect(
            blocksToConvictionFraction({ lockedMass: 100, conviction: 96 }, RATES.maturityRate)
        ).toBe(0);
        expect(
            blocksToConvictionFraction({ lockedMass: 0, conviction: 0 }, RATES.maturityRate)
        ).toBeNull();
    });

    it('shrinks as existing conviction grows', () => {
        const fromZero = blocksToConvictionFraction(
            { lockedMass: 100, conviction: 0 },
            RATES.maturityRate
        )!;
        const fromHalf = blocksToConvictionFraction(
            { lockedMass: 100, conviction: 50 },
            RATES.maturityRate
        )!;
        expect(fromHalf).toBeLessThan(fromZero);
        expect(fromHalf).toBeGreaterThan(0);
    });
});

describe('blocksToConvictionPeak', () => {
    it('matches the closed-form crossing t* = ln(τu/τm)·τuτm/(τu−τm) for a fresh lock', () => {
        const blocks = blocksToConvictionPeak({ lockedMass: 100, conviction: 0 }, RATES)!;
        const tStar =
            (Math.log(RATES.unlockRate / RATES.maturityRate) *
                (RATES.unlockRate * RATES.maturityRate)) /
            (RATES.unlockRate - RATES.maturityRate);
        expect(blocks / tStar).toBeCloseTo(1, 3);
    });

    it('crossing point has conviction equal to remaining mass', () => {
        const checkpoint = { lockedMass: 100, conviction: 0, lastUpdate: 0 };
        const blocks = blocksToConvictionPeak(checkpoint, RATES)!;
        const rolled = rollForwardLock(checkpoint, blocks, RATES, 'decaying');
        expect(rolled.conviction / rolled.lockedMass).toBeCloseTo(1, 2);
    });

    it('returns 0 past the peak and null for an empty lock', () => {
        expect(blocksToConvictionPeak({ lockedMass: 50, conviction: 60 }, RATES)).toBe(0);
        expect(blocksToConvictionPeak({ lockedMass: 0, conviction: 0 }, RATES)).toBeNull();
    });
});

describe('friendlyLockError', () => {
    it('maps every known lock error name embedded in a dispatch-error string', () => {
        for (const [name, friendly] of Object.entries(LOCK_ERROR_MESSAGES)) {
            expect(friendlyLockError(`subtensorModule.${name}: chain docs here`)).toBe(friendly);
        }
    });

    it('passes unknown messages through unchanged', () => {
        expect(friendlyLockError('Inability to pay some fees')).toBe('Inability to pay some fees');
    });

    it('does not let AmountTooLow claim the longer StakeAmountTooLow', () => {
        const message = 'subtensorModule.StakeAmountTooLow: Stake amount is below the minimum.';
        expect(friendlyLockError(message)).toBe(message);
    });
});

describe('convictionSurvivesTransfer', () => {
    it('keeps conviction only between hotkeys with the same owner', () => {
        expect(convictionSurvivesTransfer('5Owner', '5Owner')).toBe(true);
        expect(convictionSurvivesTransfer('5Owner', '5Other')).toBe(false);
    });
});

describe('convictionCarried', () => {
    it('moves conviction in proportion to the locked mass moved', () => {
        expect(convictionCarried(40, 30, 80)).toBeCloseTo(15, 10);
        expect(convictionCarried(40, 80, 80)).toBe(40);
    });

    it('never exceeds the conviction and is zero without a lock or a carried amount', () => {
        expect(convictionCarried(40, 100, 80)).toBe(40);
        expect(convictionCarried(40, 0, 80)).toBe(0);
        expect(convictionCarried(40, 30, 0)).toBe(0);
        expect(convictionCarried(0, 30, 80)).toBe(0);
    });
});

describe('getTransferConvictionOutcome', () => {
    const SENDER = '5Sender';
    const RECIPIENT = '5Recipient';
    const LOCK_HOTKEY = '5LockHotkey';
    const TRANSFER_HOTKEY = '5TransferHotkey';
    const RECIPIENT_LOCK_HOTKEY = '5RecipientLockHotkey';

    function lockEntry(hotkey: string) {
        return [{ args: [SENDER, 5, { toString: () => hotkey }] }, {}];
    }

    function fakeApi(input: {
        senderLockHotkey: string | null;
        recipientLockHotkey: string | null;
        owners: Record<string, string>;
    }): ApiPromise {
        const entries = vi.fn(async (coldkey: string) => {
            const hotkey = coldkey === SENDER ? input.senderLockHotkey : input.recipientLockHotkey;
            return hotkey ? [lockEntry(hotkey)] : [];
        });
        return {
            query: {
                subtensorModule: {
                    lock: { entries },
                    owner: {
                        multi: vi.fn(async (hotkeys: string[]) =>
                            hotkeys.map(hotkey => ({ toString: () => input.owners[hotkey] ?? '' }))
                        ),
                    },
                },
            },
            call: {
                stakeInfoRuntimeApi: {
                    getColdkeyLock: vi.fn(async () => ({
                        lockedMass: 80 * RAO_PER_TAO,
                        // U64F64 bits: rao shifted by the 64 fractional bits.
                        conviction: {
                            bits: (BigInt(40 * RAO_PER_TAO) << BigInt(64)).toString(),
                        },
                        lastUpdate: 1_000,
                    })),
                },
            },
        } as unknown as ApiPromise;
    }

    const input = {
        coldkey: SENDER,
        destinationColdkey: RECIPIENT,
        netuid: 5,
        transferHotkey: TRANSFER_HOTKEY,
    };

    it('lands on the transfer hotkey when the recipient has no lock', async () => {
        const api = fakeApi({
            senderLockHotkey: LOCK_HOTKEY,
            recipientLockHotkey: null,
            owners: { [LOCK_HOTKEY]: '5Alice', [TRANSFER_HOTKEY]: '5Alice' },
        });
        await expect(getTransferConvictionOutcome(api, input)).resolves.toEqual({
            lockHotkey: LOCK_HOTKEY,
            landingHotkey: TRANSFER_HOTKEY,
            recipientLockHotkey: null,
            lockedMass: 80,
            conviction: 40,
            survives: true,
        });
    });

    it('lands on the recipient lock hotkey when one exists, and forfeits across owners', async () => {
        const api = fakeApi({
            senderLockHotkey: LOCK_HOTKEY,
            recipientLockHotkey: RECIPIENT_LOCK_HOTKEY,
            owners: {
                [LOCK_HOTKEY]: '5Alice',
                [TRANSFER_HOTKEY]: '5Alice',
                [RECIPIENT_LOCK_HOTKEY]: '5Bob',
            },
        });
        const outcome = await getTransferConvictionOutcome(api, input);
        expect(outcome?.landingHotkey).toBe(RECIPIENT_LOCK_HOTKEY);
        expect(outcome?.recipientLockHotkey).toBe(RECIPIENT_LOCK_HOTKEY);
        expect(outcome?.survives).toBe(false);
    });

    it('returns null when the sender has no lock', async () => {
        const api = fakeApi({ senderLockHotkey: null, recipientLockHotkey: null, owners: {} });
        await expect(getTransferConvictionOutcome(api, input)).resolves.toBeNull();
    });
});
