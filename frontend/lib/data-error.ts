/**
 * Shared error shape and user-facing copy for data loaders.
 *
 * Loaders throw DataError on failure; the UI shows the last real value with a
 * stale marker or abstract copy — never a fabricated value.
 */

/** Default deadline passed to request-timeout helpers. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export type DataErrorKind = 'timeout' | 'http' | 'network' | 'rpc' | 'unknown';

interface DataErrorOptions {
    kind: DataErrorKind;
    /** What was being loaded, in user-facing words, e.g. 'TAO metrics'. */
    source: string;
    status?: number;
    cause?: unknown;
    /** The load was skipped on purpose while `next build` prerenders; logDataError ignores it. */
    skippedDuringBuild?: boolean;
}

export class DataError extends Error {
    readonly kind: DataErrorKind;
    readonly source: string;
    readonly status?: number;
    readonly skippedDuringBuild: boolean;

    constructor(message: string, options: DataErrorOptions) {
        super(message);
        this.name = 'DataError';
        this.kind = options.kind;
        this.source = options.source;
        this.status = options.status;
        this.cause = options.cause;
        this.skippedDuringBuild = options.skippedDuringBuild ?? false;
    }
}

export function isDataError(value: unknown): value is DataError {
    return value instanceof DataError;
}

/**
 * Two retries after the first attempt. `failureCount` starts at 0. A timeout
 * thrown in the browser is not tried again, because that call already waited
 * out its deadline. A server action does not keep the DataError class, so a
 * timeout from one is retried like any other error.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
    if (isDataError(error) && error.kind === 'timeout') return false;
    return failureCount < 2;
}

/** 1s, then 2s, then 4s, capped at 5s. */
export function queryRetryDelay(failureCount: number): number {
    return Math.min(1000 * 2 ** failureCount, 5_000);
}

/** Wraps anything thrown by a loader so callers always see the same shape. */
export function toDataError(
    error: unknown,
    source: string,
    kind: DataErrorKind = 'unknown'
): DataError {
    if (isDataError(error)) return error;

    const message = error instanceof Error ? error.message : String(error);
    return new DataError(message || `Failed to load ${source}`, { kind, source, cause: error });
}

/** User-facing copy when a load failed for any reason other than a timeout. */
export const USER_DATA_ERROR = 'Something went wrong.';

/** User-facing copy when a load never answered. */
export const USER_DATA_TIMEOUT = "This isn't loading right now.";

/**
 * What the user sees. Never include status codes, RPC names, or other
 * implementation detail — those belong in the console via logDataError.
 */
export function dataErrorMessage(error: unknown, fallbackSource = 'data'): string {
    const dataError = isDataError(error) ? error : toDataError(error, fallbackSource);
    if (dataError.kind === 'timeout') return USER_DATA_TIMEOUT;
    return USER_DATA_ERROR;
}

/** Technical detail for developers. Call at the catch site; do not render this. */
export function logDataError(error: unknown, fallbackSource = 'data'): void {
    const dataError = isDataError(error) ? error : toDataError(error, fallbackSource);
    if (dataError.skippedDuringBuild) return;
    const status = dataError.status != null ? ` ${dataError.status}` : '';
    // The first console argument is a format string; keep the message out of it
    // because it can contain untrusted text (e.g. an HTTP response body).
    console.error('%s', `[${dataError.source}] ${dataError.kind}${status}: ${dataError.message}`, {
        cause: dataError.cause ?? error,
    });
}
