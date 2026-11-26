import { format } from 'date-fns';

export type TimeDisplayMode = 'relative' | 'local' | 'utc';

export function cycleTimeDisplayMode(current: TimeDisplayMode): TimeDisplayMode {
    const order: TimeDisplayMode[] = ['relative', 'local', 'utc'];
    return order[(order.indexOf(current) + 1) % order.length];
}

export function timeDisplayModeTitle(current: TimeDisplayMode): string {
    const next = cycleTimeDisplayMode(current);
    const labels: Record<TimeDisplayMode, string> = {
        relative: 'relative time',
        local: 'local datetime',
        utc: 'UTC datetime',
    };
    return `Switch to ${labels[next]}`;
}

export interface FormatTimestampOptions {
    mode?: TimeDisplayMode;
    showSeconds?: boolean;
    granularity?: 'seconds' | 'minutes';
}

/**
 * Parse an API timestamp as UTC. The API emits offset-aware ISO strings
 * ("2026-09-17T15:00:00Z"); naive UTC strings from older deployments or
 * fixtures ("2026-09-17T15:00:00", "2026-09-17 15:00:00") are still accepted.
 */
export function parseUtc(value: Date | string): Date {
    if (value instanceof Date) return value;
    const iso = value.replace(' ', 'T');
    return new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
}

function formatRelative(date: Date, granularity: 'seconds' | 'minutes'): string {
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSeconds = Math.floor(diffMs / 1000);
    const diffMinutes = Math.floor(diffSeconds / 60);
    const diffHours = Math.floor(diffMinutes / 60);
    const diffDays = Math.floor(diffHours / 24);
    const diffMonths = Math.floor(diffDays / 30);

    if (diffSeconds < 60) {
        if (granularity === 'seconds') {
            return `${diffSeconds} sec${diffSeconds !== 1 ? 's' : ''} ago`;
        }
        return '<1 min ago';
    }

    if (diffMinutes < 60) {
        return `${diffMinutes}min ago`;
    }

    if (diffHours < 24) {
        const remainingMinutes = diffMinutes % 60;
        if (remainingMinutes === 0) {
            return `${diffHours}h ago`;
        }
        return `${diffHours}h ${remainingMinutes}min ago`;
    }

    if (diffDays < 30) {
        const remainingHours = diffHours % 24;
        if (remainingHours === 0) {
            return `${diffDays}d ago`;
        }
        return `${diffDays}d ${remainingHours}h ago`;
    }

    const remainingDays = diffDays % 30;
    if (remainingDays === 0) {
        return `${diffMonths}m ago`;
    }
    return `${diffMonths}m ${remainingDays}d ago`;
}

function formatAbsolute(date: Date, showSeconds: boolean, utc: boolean): string {
    if (utc) {
        const year = date.getUTCFullYear();
        const showYear = year !== new Date().getFullYear();
        const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(date.getUTCDate()).padStart(2, '0');
        const hh = String(date.getUTCHours()).padStart(2, '0');
        const min = String(date.getUTCMinutes()).padStart(2, '0');
        const sec = String(date.getUTCSeconds()).padStart(2, '0');
        const yy = showYear ? `/${String(year).slice(-2)}` : '';
        const time = showSeconds ? `${hh}:${min}:${sec}` : `${hh}:${min}`;
        return `${mm}/${dd}${yy} ${time} UTC`;
    }
    const showYear = date.getFullYear() !== new Date().getFullYear();
    const datePattern = showYear ? 'MM/dd/yy' : 'MM/dd';
    const timePattern = showSeconds ? 'HH:mm:ss' : 'HH:mm';
    return format(date, `${datePattern} ${timePattern}`);
}

export function formatTimestamp(value: Date | string, options?: FormatTimestampOptions): string {
    try {
        const date = parseUtc(value);

        if (isNaN(date.getTime())) {
            return String(value);
        }

        const mode = options?.mode ?? 'local';

        if (mode === 'relative') {
            return formatRelative(date, options?.granularity ?? 'minutes');
        }

        return formatAbsolute(date, options?.showSeconds ?? false, mode === 'utc');
    } catch {
        return String(value);
    }
}

export function toTimestampDate(value: Date | string): Date | null {
    try {
        const date = parseUtc(value);
        return isNaN(date.getTime()) ? null : date;
    } catch {
        return null;
    }
}

export function formatTimestampIso(value: Date | string): string {
    const date = toTimestampDate(value);
    return date ? date.toISOString() : String(value);
}

export function getTimestampTooltipParts(value: Date | string): {
    local: string;
    utc: string;
    iso: string;
} | null {
    const date = toTimestampDate(value);
    if (!date) return null;
    return {
        local: formatAbsolute(date, true, false),
        utc: formatAbsolute(date, true, true),
        iso: date.toISOString(),
    };
}
