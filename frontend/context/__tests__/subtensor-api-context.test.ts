import { describe, expect, it, vi } from 'vitest';
import { bindApiConnectionFlag } from '../subtensor-api-connection';

function mockApi(initialConnected: boolean) {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const api = {
        isConnected: initialConnected,
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
            const set = listeners.get(event) ?? new Set();
            set.add(handler);
            listeners.set(event, set);
        }),
        off: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
            listeners.get(event)?.delete(handler);
        }),
        emit(event: string) {
            listeners.get(event)?.forEach(handler => handler());
        },
    };
    return api;
}

describe('bindApiConnectionFlag', () => {
    it('sets false and does not subscribe when there is no api', () => {
        const setIsConnected = vi.fn();
        const unbind = bindApiConnectionFlag(null, setIsConnected);

        expect(setIsConnected).toHaveBeenCalledWith(false);
        unbind();
        expect(setIsConnected).toHaveBeenCalledTimes(1);
    });

    it('seeds the flag from the current socket state', () => {
        const setIsConnected = vi.fn();
        bindApiConnectionFlag(mockApi(true), setIsConnected);
        expect(setIsConnected).toHaveBeenCalledWith(true);
    });

    it('updates the flag when the socket drops and reconnects', () => {
        const api = mockApi(true);
        const setIsConnected = vi.fn();
        bindApiConnectionFlag(api, setIsConnected);

        api.isConnected = false;
        api.emit('disconnected');
        expect(setIsConnected).toHaveBeenLastCalledWith(false);

        api.isConnected = true;
        api.emit('connected');
        expect(setIsConnected).toHaveBeenLastCalledWith(true);

        api.emit('ready');
        expect(setIsConnected).toHaveBeenLastCalledWith(true);
    });

    it('unsubscribes on cleanup so later events do not update React', () => {
        const api = mockApi(true);
        const setIsConnected = vi.fn();
        const unbind = bindApiConnectionFlag(api, setIsConnected);

        unbind();
        setIsConnected.mockClear();
        api.emit('disconnected');
        api.emit('connected');
        api.emit('ready');

        expect(setIsConnected).not.toHaveBeenCalled();
        expect(api.off).toHaveBeenCalledWith('connected', expect.any(Function));
        expect(api.off).toHaveBeenCalledWith('disconnected', expect.any(Function));
        expect(api.off).toHaveBeenCalledWith('ready', expect.any(Function));
    });
});
