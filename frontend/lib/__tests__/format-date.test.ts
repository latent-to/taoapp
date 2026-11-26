// Pin timezone for deterministic output (formatter shows local time)
process.env.TZ = 'UTC';

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
    formatTimestamp,
    formatTimestampIso,
    getTimestampTooltipParts,
    cycleTimeDisplayMode,
    timeDisplayModeTitle,
    parseUtc,
} from '../format-date';

describe('parseUtc', () => {
    const expected = Date.UTC(2026, 6, 10, 0, 25, 0);

    it.each([
        ['Z suffix', '2026-07-10T00:25:00Z'],
        ['+00:00 offset', '2026-07-10T00:25:00+00:00'],
        ['naive ISO', '2026-07-10T00:25:00'],
        ['naive space-separated', '2026-07-10 00:25:00'],
        ['fractional seconds with Z', '2026-07-10T00:25:00.000Z'],
    ])('parses %s as UTC', (_label, input) => {
        expect(parseUtc(input).getTime()).toBe(expected);
    });

    it('honours a non-zero offset', () => {
        expect(parseUtc('2026-07-10T02:25:00+02:00').getTime()).toBe(expected);
    });

    it('returns an invalid Date for garbage', () => {
        expect(Number.isNaN(parseUtc('not-a-date').getTime())).toBe(true);
    });
});

describe('formatTimestamp', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-10T12:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('absolute format (default)', () => {
        describe('same year - no year shown', () => {
            it('formats date without seconds', () => {
                const date = new Date('2026-07-10T00:25:00Z');
                expect(formatTimestamp(date)).toBe('07/10 00:25');
            });

            it('formats date with seconds', () => {
                const date = new Date('2026-07-10T00:25:14Z');
                expect(formatTimestamp(date, { showSeconds: true })).toBe('07/10 00:25:14');
            });

            it('formats Jan 1 of current year without year', () => {
                const date = new Date('2026-01-01T15:30:00Z');
                expect(formatTimestamp(date)).toBe('01/01 15:30');
            });
        });

        describe('different year - year shown', () => {
            it('formats previous year date without seconds', () => {
                const date = new Date('2025-12-31T23:59:00Z');
                expect(formatTimestamp(date)).toBe('12/31/25 23:59');
            });

            it('formats previous year date with seconds', () => {
                const date = new Date('2025-12-31T23:59:59Z');
                expect(formatTimestamp(date, { showSeconds: true })).toBe('12/31/25 23:59:59');
            });

            it('formats a much older date', () => {
                const date = new Date('2023-03-15T08:45:00Z');
                expect(formatTimestamp(date)).toBe('03/15/23 08:45');
            });

            it('formats a future year date', () => {
                const date = new Date('2027-01-01T00:00:00Z');
                expect(formatTimestamp(date)).toBe('01/01/27 00:00');
            });
        });
    });

    describe('relative format (granularity: minutes)', () => {
        it('returns <1 min ago for less than 60 seconds', () => {
            const date = new Date('2026-07-10T11:59:01Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('<1 min ago');
        });

        it('returns Xmin ago for 1-59 minutes', () => {
            const date = new Date('2026-07-10T11:55:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('5min ago');
        });

        it('returns exact minutes at 1 minute boundary', () => {
            const date = new Date('2026-07-10T11:59:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('1min ago');
        });

        it('returns Xh ago for exact hours', () => {
            const date = new Date('2026-07-10T10:00:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('2h ago');
        });

        it('returns Xh Ymin ago for hours with remaining minutes', () => {
            const date = new Date('2026-07-10T09:30:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('2h 30min ago');
        });

        it('returns Xd ago for exact days', () => {
            const date = new Date('2026-07-07T12:00:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('3d ago');
        });

        it('returns Xd Yh ago for days with remaining hours', () => {
            const date = new Date('2026-07-07T07:00:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('3d 5h ago');
        });

        it('returns Xm ago for exact months (30d)', () => {
            const date = new Date('2026-06-10T12:00:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('1m ago');
        });

        it('returns Xm Yd ago for months with remaining days', () => {
            const date = new Date('2026-05-31T12:00:00Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('1m 10d ago');
        });

        it('handles 29 days 23 hours (still days, not months)', () => {
            const thirtyDaysAgoAlmost = new Date('2026-06-10T13:00:00Z');
            expect(formatTimestamp(thirtyDaysAgoAlmost, { mode: 'relative' })).toBe('29d 23h ago');
        });
    });

    describe('relative format (granularity: seconds)', () => {
        it('returns 1 sec ago for 1 second', () => {
            const date = new Date('2026-07-10T11:59:59Z');
            expect(formatTimestamp(date, { mode: 'relative', granularity: 'seconds' })).toBe(
                '1 sec ago'
            );
        });

        it('returns X secs ago for multiple seconds', () => {
            const date = new Date('2026-07-10T11:59:48Z');
            expect(formatTimestamp(date, { mode: 'relative', granularity: 'seconds' })).toBe(
                '12 secs ago'
            );
        });

        it('returns 59 secs ago at boundary', () => {
            const date = new Date('2026-07-10T11:59:01Z');
            expect(formatTimestamp(date, { mode: 'relative', granularity: 'seconds' })).toBe(
                '59 secs ago'
            );
        });

        it('falls back to minutes format at 60s', () => {
            const date = new Date('2026-07-10T11:59:00Z');
            expect(formatTimestamp(date, { mode: 'relative', granularity: 'seconds' })).toBe(
                '1min ago'
            );
        });

        it('uses minutes format for longer durations', () => {
            const date = new Date('2026-07-10T09:30:00Z');
            expect(formatTimestamp(date, { mode: 'relative', granularity: 'seconds' })).toBe(
                '2h 30min ago'
            );
        });
    });

    describe('input normalization', () => {
        it('accepts Date object', () => {
            const date = new Date('2026-07-10T00:25:00Z');
            expect(formatTimestamp(date)).toBe('07/10 00:25');
        });

        it('accepts string with Z suffix', () => {
            expect(formatTimestamp('2026-07-10T00:25:00Z')).toBe('07/10 00:25');
        });

        it('accepts string without Z suffix (appends Z for UTC)', () => {
            expect(formatTimestamp('2026-07-10T00:25:00')).toBe('07/10 00:25');
        });

        it('accepts string with explicit UTC offset', () => {
            expect(formatTimestamp('2026-07-10T00:25:00+00:00')).toBe('07/10 00:25');
        });

        it('returns String(value) for invalid input', () => {
            expect(formatTimestamp('not-a-date' as any)).toBe('not-a-date');
        });

        it('returns String(value) for non-string non-Date input', () => {
            expect(formatTimestamp(12345 as any)).toBe('12345');
        });
    });

    describe('default options', () => {
        it('uses absolute mode by default', () => {
            const date = new Date('2026-07-10T00:25:00Z');
            expect(formatTimestamp(date)).toBe('07/10 00:25');
        });

        it('does not show seconds by default', () => {
            const date = new Date('2026-07-10T00:25:14Z');
            expect(formatTimestamp(date)).toBe('07/10 00:25');
        });

        it('uses minutes granularity by default in relative mode', () => {
            const date = new Date('2026-07-10T11:59:48Z');
            expect(formatTimestamp(date, { mode: 'relative' })).toBe('<1 min ago');
        });

        it('uses local mode by default (no options)', () => {
            const date = new Date('2026-07-10T00:25:00Z');
            expect(formatTimestamp(date)).toBe('07/10 00:25');
            expect(formatTimestamp(date, {})).toBe('07/10 00:25');
            expect(formatTimestamp(date, { mode: 'local' })).toBe('07/10 00:25');
        });
    });

    describe('UTC format', () => {
        it('formats same-year date in UTC with suffix', () => {
            const date = new Date('2026-07-10T00:25:00Z');
            expect(formatTimestamp(date, { mode: 'utc' })).toBe('07/10 00:25 UTC');
        });

        it('formats same-year date in UTC with seconds', () => {
            const date = new Date('2026-07-10T00:25:14Z');
            expect(formatTimestamp(date, { mode: 'utc', showSeconds: true })).toBe(
                '07/10 00:25:14 UTC'
            );
        });

        it('formats different-year date in UTC with year', () => {
            const date = new Date('2025-12-31T23:59:00Z');
            expect(formatTimestamp(date, { mode: 'utc' })).toBe('12/31/25 23:59 UTC');
        });

        it('formats different-year date in UTC with seconds and year', () => {
            const date = new Date('2025-12-31T23:59:59Z');
            expect(formatTimestamp(date, { mode: 'utc', showSeconds: true })).toBe(
                '12/31/25 23:59:59 UTC'
            );
        });
    });

    describe('cycleTimeDisplayMode', () => {
        it('cycles relative -> local -> utc -> relative', () => {
            expect(cycleTimeDisplayMode('relative')).toBe('local');
            expect(cycleTimeDisplayMode('local')).toBe('utc');
            expect(cycleTimeDisplayMode('utc')).toBe('relative');
        });
    });

    describe('timeDisplayModeTitle', () => {
        it('returns the label for the next mode', () => {
            expect(timeDisplayModeTitle('relative')).toBe('Switch to local datetime');
            expect(timeDisplayModeTitle('local')).toBe('Switch to UTC datetime');
            expect(timeDisplayModeTitle('utc')).toBe('Switch to relative time');
        });
    });

    describe('formatTimestampIso', () => {
        it('returns an ISO UTC string', () => {
            expect(formatTimestampIso(new Date('2026-07-10T00:25:14Z'))).toBe(
                '2026-07-10T00:25:14.000Z'
            );
        });
    });

    describe('getTimestampTooltipParts', () => {
        it('returns local, utc, and iso representations', () => {
            const parts = getTimestampTooltipParts(new Date('2026-07-10T00:25:14Z'));
            expect(parts).toEqual({
                local: '07/10 00:25:14',
                utc: '07/10 00:25:14 UTC',
                iso: '2026-07-10T00:25:14.000Z',
            });
        });

        it('returns null for invalid input', () => {
            expect(getTimestampTooltipParts('not-a-date')).toBeNull();
        });
    });
});
