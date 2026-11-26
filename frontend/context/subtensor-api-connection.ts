type ConnectionEvent = 'connected' | 'disconnected' | 'ready';

type ConnectionApi = {
    isConnected: boolean;
    on: (event: ConnectionEvent, handler: () => void) => unknown;
    off: (event: ConnectionEvent, handler: () => void) => unknown;
};

/**
 * Drive a React connected flag from Polkadot socket events.
 *
 * `api.isConnected` is a mutable getter on a stable object, so putting it in a
 * React dep array never re-renders. Subscribe to the events instead.
 */
export function bindApiConnectionFlag(
    api: ConnectionApi | null,
    setIsConnected: (connected: boolean) => void
): () => void {
    if (!api) {
        setIsConnected(false);
        return () => {};
    }

    const onConnected = () => setIsConnected(true);
    const onDisconnected = () => setIsConnected(false);

    api.on('connected', onConnected);
    api.on('disconnected', onDisconnected);
    api.on('ready', onConnected);
    setIsConnected(api.isConnected);

    return () => {
        api.off('connected', onConnected);
        api.off('disconnected', onDisconnected);
        api.off('ready', onConnected);
    };
}
