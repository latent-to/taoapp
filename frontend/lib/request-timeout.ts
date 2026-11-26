import {
    DataError,
    type DataErrorKind,
    DEFAULT_REQUEST_TIMEOUT_MS,
    toDataError,
} from './data-error';

export { DEFAULT_REQUEST_TIMEOUT_MS };

function isTimeoutError(error: unknown): boolean {
    return error instanceof Error && error.name === 'TimeoutError';
}

function timeoutError(source: string, timeoutMs: number, cause?: unknown): DataError {
    return new DataError(`Timed out after ${timeoutMs}ms`, {
        kind: 'timeout',
        source,
        cause,
    });
}

/** fetch with AbortSignal.timeout; failures become DataError. */
export async function fetchWithTimeout(
    url: string,
    init: RequestInit,
    options: { source: string; timeoutMs?: number }
): Promise<Response> {
    const { source } = options;
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const signal = AbortSignal.timeout(timeoutMs);

    try {
        return await fetch(url, { ...init, signal });
    } catch (error) {
        if (isTimeoutError(error) || signal.aborted) {
            throw timeoutError(source, timeoutMs, error);
        }
        throw toDataError(error, source, 'network');
    }
}

/** Deadline for chain RPC calls, which have no abort signal. */
export async function callWithTimeout<T>(
    operation: () => Promise<T>,
    options: { source: string; timeoutMs?: number; kind?: DataErrorKind }
): Promise<T> {
    const { source, kind = 'rpc' } = options;
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const timeout = AbortSignal.timeout(timeoutMs);

    try {
        return await Promise.race([
            operation(),
            new Promise<never>((_, reject) => {
                timeout.addEventListener('abort', () => reject(timeoutError(source, timeoutMs)), {
                    once: true,
                });
            }),
        ]);
    } catch (error) {
        throw toDataError(error, source, kind);
    }
}
