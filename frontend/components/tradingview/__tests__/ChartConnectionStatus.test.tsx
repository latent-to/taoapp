import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { STALE_AFTER_MS, createConnectionStatusStore } from '@/datafeed/connection';
import { ChartConnectionStatus, describeConnection } from '../ChartConnectionStatus';

const NOW = new Date('2025-06-01T12:00:00Z').getTime();

describe('describeConnection', () => {
    const base = {
        state: 'connected' as const,
        connectedAt: NOW - 1_000,
        lastBarAt: NOW - 1_000,
        lastMessageAt: NOW - 1_000,
        nextRetryAt: null,
        reconnectAttempts: 0,
        lastError: null,
    };

    it('shows nothing for a healthy stream', () => {
        expect(describeConnection(base, NOW)).toBeNull();
    });

    it('shows nothing during the initial connect', () => {
        const connecting = { ...base, state: 'connecting' as const, lastBarAt: null };

        expect(describeConnection(connecting, NOW)).toBeNull();
    });

    it('marks a silent stream as stale', () => {
        const silent = { ...base, lastBarAt: NOW - STALE_AFTER_MS - 1_000 };

        expect(describeConnection(silent, NOW)).toEqual({ label: 'Stale', tone: 'warning' });
    });

    it('reports a retrying stream as reconnecting', () => {
        const reconnecting = { ...base, state: 'reconnecting' as const };

        expect(describeConnection(reconnecting, NOW)).toEqual({
            label: 'Reconnecting',
            tone: 'warning',
        });
    });
});

describe('ChartConnectionStatus', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders nothing before a subscription starts', () => {
        const store = createConnectionStatusStore();
        const { container } = render(<ChartConnectionStatus connectionStatus={store} />);

        expect(container).toBeEmptyDOMElement();
    });

    it('stays out of the way while the stream is healthy', () => {
        const store = createConnectionStatusStore();
        const { container } = render(<ChartConnectionStatus connectionStatus={store} />);

        act(() => {
            store.update({ state: 'connected', connectedAt: NOW, lastBarAt: NOW });
        });

        expect(container).toBeEmptyDOMElement();
    });

    it('warns once the stream goes quiet', () => {
        const store = createConnectionStatusStore();
        render(<ChartConnectionStatus connectionStatus={store} />);

        act(() => {
            store.update({ state: 'connected', connectedAt: NOW, lastBarAt: NOW });
        });
        act(() => {
            vi.advanceTimersByTime(STALE_AFTER_MS + 1_000);
        });

        expect(screen.getByRole('status')).toHaveTextContent('Stale');
    });

    it('surfaces a dropped connection with the failure reason', () => {
        const store = createConnectionStatusStore();
        render(<ChartConnectionStatus connectionStatus={store} />);

        act(() => {
            store.update({
                state: 'reconnecting',
                lastBarAt: NOW - 60_000,
                nextRetryAt: NOW + 8_000,
                reconnectAttempts: 3,
                lastError: 'Connection closed (1006)',
            });
        });

        const badge = screen.getByRole('status');
        expect(badge).toHaveTextContent('Reconnecting');
        expect(badge).toHaveAttribute('title', 'Connection closed (1006)');
    });
});
