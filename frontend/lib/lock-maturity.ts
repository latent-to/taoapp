import {
    blocksToConvictionFraction,
    blocksToConvictionPeak,
    type LockMode,
} from '@/lib/subtensor-locks';

const BLOCK_SECONDS = 12;

export function formatBlocksAhead(blocks: number): string {
    const days = (blocks * BLOCK_SECONDS) / 86_400;
    if (days < 1) return '<1d';
    return `~${Math.round(days)}d`;
}

export interface LockMaturityInfo {
    label: string;
    tooltip: string;
}

/**
 * Human-readable indicator for when a lock's conviction will match its locked
 * amount: perpetual locks approach the mass asymptotically (95% threshold),
 * decaying locks meet their decaying mass exactly at the conviction peak, and
 * owner-hotkey locks are pinned to the mass instantly.
 */
export function getLockMaturityInfo(
    lock: { lockedMass: number; conviction: number },
    mode: LockMode,
    rates: { maturityRate: number; unlockRate: number } | undefined,
    isOwner: boolean = false
): LockMaturityInfo | null {
    if (!rates || lock.lockedMass <= 0) return null;
    if (isOwner) {
        return {
            label: '100% - at peak',
            tooltip:
                "Locks to the subnet owner's hotkey have conviction pinned to the locked mass.",
        };
    }
    if (mode === 'perpetual') {
        const blocks = blocksToConvictionFraction(lock, rates.maturityRate);
        if (blocks === null) return null;
        if (blocks === 0) {
            return {
                label: 'matured',
                tooltip: 'Conviction has reached ≥95% of the locked mass.',
            };
        }
        return {
            label: `95% in ${formatBlocksAhead(blocks)}`,
            tooltip: `Conviction reaches ~95% of the locked amount in ${formatBlocksAhead(blocks)} (it approaches 100% asymptotically, and never quite arrives).`,
        };
    }
    const blocks = blocksToConvictionPeak(lock, rates);
    if (blocks === null) return null;
    if (blocks === 0) {
        return {
            label: 'past peak',
            tooltip:
                'Past the conviction peak: conviction now exceeds the remaining locked mass, and both decline toward zero.',
        };
    }
    return {
        label: `peaks in ${formatBlocksAhead(blocks)}`,
        tooltip: `Conviction catches up with the decaying locked mass in ${formatBlocksAhead(blocks)} (its peak); after that, both decline toward zero.`,
    };
}
