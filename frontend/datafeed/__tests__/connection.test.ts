import { describe, it, expect, vi } from 'vitest';
import {
    INITIAL_CONNECTION_STATUS,
    RECONNECT_MAX_DELAY_MS,
    STALE_AFTER_MS,
    createConnectionStatusStore,
    getReconnectDelayMs,
    isDataStale,
} from '../connection';

describe('getReconnectDelayMs', () => {
    it('grows with every consecutive attempt', () => {
        const noJitter = () => 0;
        const delays = [1, 2, 3, 4].map(attempt => getReconnectDelayMs(attempt, noJitter));

        expect(delays).toEqual([1000, 2000, 4000, 8000]);
    });

    it('caps the delay so a long outage keeps retrying', () => {
        const fullJitter = () => 1;

        expect(getReconnectDelayMs(20, fullJitter)).toBe(RECONNECT_MAX_DELAY_MS);
        expect(getReconnectDelayMs(20, () => 0)).toBe(RECONNECT_MAX_DELAY_MS / 2);
    });

    it('spreads attempts with jitter', () => {
        expect(getReconnectDelayMs(3, () => 0)).toBeLessThan(getReconnectDelayMs(3, () => 1));
    });
});

describe('createConnectionStatusStore', () => {
    it('notifies subscribers and exposes the new snapshot', () => {
        const store = createConnectionStatusStore();
        const listener = vi.fn();
        store.subscribe(listener);

        store.update({ state: 'connected', connectedAt: 1000 });

        expect(listener).toHaveBeenCalledTimes(1);
        expect(store.getSnapshot()).toMatchObject({ state: 'connected', connectedAt: 1000 });
    });

    it('keeps the snapshot identity when nothing changed', () => {
        const store = createConnectionStatusStore();
        const listener = vi.fn();
        const before = store.getSnapshot();
        store.subscribe(listener);

        store.update({ state: 'idle' });

        expect(listener).not.toHaveBeenCalled();
        expect(store.getSnapshot()).toBe(before);
    });

    it('stops notifying after unsubscribe', () => {
        const store = createConnectionStatusStore();
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);

        unsubscribe();
        store.update({ state: 'connecting' });

        expect(listener).not.toHaveBeenCalled();
    });
});

describe('isDataStale', () => {
    const now = 1_700_000_000_000;

    it('is not stale before a subscription exists', () => {
        expect(isDataStale(INITIAL_CONNECTION_STATUS, now)).toBe(false);
    });

    it('is not stale while the first connection is being made', () => {
        expect(isDataStale({ ...INITIAL_CONNECTION_STATUS, state: 'connecting' }, now)).toBe(false);
    });

    it('is stale whenever the stream is down', () => {
        const lastBarAt = now - 1_000;

        expect(
            isDataStale({ ...INITIAL_CONNECTION_STATUS, state: 'reconnecting', lastBarAt }, now)
        ).toBe(true);
        expect(
            isDataStale({ ...INITIAL_CONNECTION_STATUS, state: 'disconnected', lastBarAt }, now)
        ).toBe(true);
    });

    it('is stale when a connected stream stops delivering bars', () => {
        const connected = { ...INITIAL_CONNECTION_STATUS, state: 'connected' as const };

        expect(isDataStale({ ...connected, lastBarAt: now - STALE_AFTER_MS - 1 }, now)).toBe(true);
        expect(isDataStale({ ...connected, lastBarAt: now - 1_000 }, now)).toBe(false);
    });

    it('falls back to the connection time until the first bar arrives', () => {
        const connected = { ...INITIAL_CONNECTION_STATUS, state: 'connected' as const };

        expect(isDataStale({ ...connected, connectedAt: now - STALE_AFTER_MS - 1 }, now)).toBe(
            true
        );
        expect(isDataStale({ ...connected, connectedAt: now - 1_000 }, now)).toBe(false);
    });
});
