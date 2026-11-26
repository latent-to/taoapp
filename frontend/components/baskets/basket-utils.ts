import type { BasketEventType, BasketHoldingDetail, BasketHoldingSnapshotItem } from '@/types';

// Categorical palette (dark-surface steps), assigned in fixed slot order —
// the same set BetaBasketPanel uses so a basket looks identical on the
// validator page and on /baskets. The 9th+ holdings fold into a neutral "Other".
export const SLICE_COLORS = [
    '#3987e5',
    '#d95926',
    '#199e70',
    '#c98500',
    '#d55181',
    '#008300',
    '#9085e9',
    '#e66767',
];
export const OTHER_COLOR = '#6b7280';
export const SURFACE_COLOR = '#101215';
export const MAX_SLICES = 8;

export interface DonutSlice {
    key: string;
    label: string;
    netuid: number | null; // null = "Other" bucket
    tao_value: number;
    pct_of_nav: number;
    color: string;
    foldedCount?: number;
}

export function holdingLabel(netuid: number): string {
    return netuid === 0 ? 'TAO slot' : `SN ${netuid}`;
}

export function buildSlices(
    holdings: Array<Pick<BasketHoldingDetail, 'netuid' | 'tao_value' | 'pct_of_nav'>>
): DonutSlice[] {
    const sorted = [...holdings].sort((a, b) => b.tao_value - a.tao_value);
    const top = sorted.slice(0, MAX_SLICES);
    const rest = sorted.slice(MAX_SLICES);

    const slices: DonutSlice[] = top.map((h, i) => ({
        key: String(h.netuid),
        label: holdingLabel(h.netuid),
        netuid: h.netuid,
        tao_value: h.tao_value,
        pct_of_nav: h.pct_of_nav,
        color: SLICE_COLORS[i],
    }));

    if (rest.length > 0) {
        slices.push({
            key: 'other',
            label: `Other (${rest.length})`,
            netuid: null,
            tao_value: rest.reduce((sum, h) => sum + h.tao_value, 0),
            pct_of_nav: rest.reduce((sum, h) => sum + h.pct_of_nav, 0),
            color: OTHER_COLOR,
            foldedCount: rest.length,
        });
    }
    return slices;
}

export const EVENT_TYPE_LABELS: Record<BasketEventType, string> = {
    deposit: 'Deposit',
    buy_in: 'Buy',
    claim: 'Sell',
    conversion: 'Liquidation',
    write_off: 'Write-off',
    swap: 'Swap',
};

/** One-line meaning of each event type, for the chip's tooltip. */
export const EVENT_TYPE_HELP: Record<BasketEventType, string> = {
    deposit:
        "Root dividends deposited into the basket and invested per the validator's allocation; mints shares for stakers.",
    buy_in: 'TAO paid directly into the basket for shares.',
    claim: 'Shares sold; the TAO is paid as root stake with the validator.',
    conversion: 'The subnet was dissolved; its alpha was liquidated to TAO.',
    write_off:
        'The subnet pool was too shallow to sell into, so the alpha was removed at zero value.',
    swap: 'The validator moved alpha from one subnet to another (swap_basket).',
};

export const EVENT_TYPE_ORDER: BasketEventType[] = [
    'deposit',
    'buy_in',
    'claim',
    'swap',
    'conversion',
    'write_off',
];

export interface HoldingDelta {
    netuid: number;
    alphaDelta: number;
    taoDelta: number;
    /** alpha after the change */
    alphaAfter: number;
}

/**
 * What changed between two composition snapshots, largest |TAO move| first.
 * Dividend deposits, conversions, write-offs and rebalances all show up here
 * even though only rebalances emit a per-subnet event.
 */
export function diffHoldings(
    before: BasketHoldingSnapshotItem[],
    after: BasketHoldingSnapshotItem[],
    minAlpha = 1e-6
): HoldingDelta[] {
    const beforeBy = new Map(before.map(h => [h.netuid, h]));
    const afterBy = new Map(after.map(h => [h.netuid, h]));
    const netuids = new Set([...beforeBy.keys(), ...afterBy.keys()]);
    const deltas: HoldingDelta[] = [];
    netuids.forEach(netuid => {
        const b = beforeBy.get(netuid);
        const a = afterBy.get(netuid);
        const alphaDelta = (a?.alpha ?? 0) - (b?.alpha ?? 0);
        if (Math.abs(alphaDelta) < minAlpha) return;
        deltas.push({
            netuid,
            alphaDelta,
            taoDelta: (a?.tao_value ?? 0) - (b?.tao_value ?? 0),
            alphaAfter: a?.alpha ?? 0,
        });
    });
    return deltas.sort((x, y) => Math.abs(y.taoDelta) - Math.abs(x.taoDelta));
}
