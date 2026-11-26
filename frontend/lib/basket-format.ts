/** Formatting helpers shared by the /baskets pages and the portfolio basket section. */

export function formatTao(value: number | null | undefined, digits = 2): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return `${value.toLocaleString(undefined, { maximumFractionDigits: digits })} τ`;
}

/** K / M / B suffixes for large TAO or share counts. */
export function formatCompact(value: number | null | undefined, digits = 2): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const abs = Math.abs(value);
    if (abs >= 1_000_000_000_000) return `${(value / 1_000_000_000_000).toFixed(digits)}T`;
    if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(digits)}B`;
    if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(digits)}M`;
    if (abs >= 1_000) return `${(value / 1_000).toFixed(digits)}K`;
    return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

/** Signed percentage, e.g. "+3.21%"; "—" when unknown. */
export function formatPct(value: number | null | undefined, digits = 2, signed = true): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const sign = signed && value > 0 ? '+' : '';
    return `${sign}${value.toFixed(digits)}%`;
}

/**
 * An APY for a table cell: fixed 2 dp normally, compact above 1,000 % so a
 * dust fund's absurd rate ("2.1T%") cannot blow the column open, "—" when
 * unknown. The exact value goes in the cell's title.
 */
export function formatApy(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    if (Math.abs(value) >= 1_000) return `${formatCompact(value, 1)}%`;
    return `${value.toFixed(2)}%`;
}

/** Tailwind text color for a signed change. */
export function pctColor(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return 'text-gray-500';
    if (value > 0) return 'text-green-400';
    if (value < 0) return 'text-red-400';
    return 'text-gray-300';
}

/**
 * The chain's display share quantities (`display_beta`, `display_shares`) are
 * scaled like rao: `display_beta * display_price` is a rao amount. The UI
 * quotes `display_price` in TAO per β, so a β is 1e9 display units — the same
 * convention as raw shares (1 raw share == 1 rao at the seed).
 */
export const DISPLAY_UNITS_PER_BETA = 1_000_000_000;

/** Chain / API display share units → β as the UI shows them. */
export function toBeta(displayUnits: number): number {
    return displayUnits / DISPLAY_UNITS_PER_BETA;
}

/**
 * A β amount with its unit. Significant digits, not fixed fraction digits:
 * most positions and many whole funds are below 0.005 β, which fixed
 * 2–4 decimals would print as "0 β" — indistinguishable from no position.
 */
export function formatBeta(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const abs = Math.abs(value);
    if (abs >= 1_000) return `${formatCompact(value, 2)} β`;
    if (abs === 0) return '0 β';
    return `${value.toLocaleString(undefined, { maximumSignificantDigits: 4 })} β`;
}

/** Share prices are small ratios; show enough digits to see movement. */
export function formatPrice(value: number | null | undefined, digits = 4): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return value.toLocaleString(undefined, {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    });
}

export function shortHotkey(hotkey: string, head = 6, tail = 4): string {
    if (!hotkey) return '';
    return `${hotkey.substring(0, head)}…${hotkey.substring(hotkey.length - tail)}`;
}

import { parseUtc } from '@/lib/format-date';

export { parseUtc };

/** Chart axis label for a UTC snapshot: "M/D" in UTC, never the local calendar day. */
export function formatUtcDay(timestamp: string): string {
    const d = parseUtc(timestamp);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** Full timestamp of a UTC snapshot, labelled as UTC. */
export function formatUtcDateTime(timestamp: string): string {
    return `${parseUtc(timestamp).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
    })} UTC`;
}

export function formatSnapshotTime(timestamp: string): string {
    return parseUtc(timestamp).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
    });
}
