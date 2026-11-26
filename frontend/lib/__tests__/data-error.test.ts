import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DataError,
    USER_DATA_ERROR,
    USER_DATA_TIMEOUT,
    dataErrorMessage,
    isDataError,
    logDataError,
    queryRetryDelay,
    shouldRetryQuery,
    toDataError,
} from '../data-error';

describe('DataError', () => {
    it('never puts status codes or implementation detail in the user message', () => {
        const httpError = new DataError('Internal Server Error', {
            kind: 'http',
            source: 'TAO metrics',
            status: 500,
        });
        expect(dataErrorMessage(httpError)).toBe(USER_DATA_ERROR);
        expect(httpError.status).toBe(500);
        expect(httpError.message).toBe('Internal Server Error');

        expect(
            dataErrorMessage(new DataError('boom', { kind: 'timeout', source: 'subnet screener' }))
        ).toBe(USER_DATA_TIMEOUT);
        expect(dataErrorMessage(new DataError('boom', { kind: 'rpc', source: 'stake info' }))).toBe(
            USER_DATA_ERROR
        );
    });

    it('wraps unknown throws without inventing a value', () => {
        const error = toDataError(new Error('ECONNREFUSED'), 'TAO metrics', 'network');
        expect(isDataError(error)).toBe(true);
        expect(error.kind).toBe('network');
        expect(error.source).toBe('TAO metrics');
        expect(dataErrorMessage(error)).toBe(USER_DATA_ERROR);
    });

    it('logs technical detail to the console', () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        logDataError(
            new DataError('Internal Server Error', {
                kind: 'http',
                source: 'TAO metrics',
                status: 500,
            })
        );
        expect(spy).toHaveBeenCalledWith(
            '%s',
            '[TAO metrics] http 500: Internal Server Error',
            expect.objectContaining({ cause: expect.anything() })
        );
        spy.mockRestore();
    });

    it('does not log a load skipped during the production build', () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        logDataError(
            new DataError('subnet screener is unavailable during the production build', {
                kind: 'network',
                source: 'subnet screener',
                skippedDuringBuild: true,
            })
        );
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
});

describe('shouldRetryQuery', () => {
    const blip = new Error('node blip');
    const timeout = new DataError('Timed out', {
        kind: 'timeout',
        source: 'stake availability',
    });

    it('retries the first two fast failures', () => {
        expect(shouldRetryQuery(0, blip)).toBe(true);
        expect(shouldRetryQuery(1, blip)).toBe(true);
        expect(shouldRetryQuery(2, blip)).toBe(false);
    });

    it('does not retry a timeout thrown in the browser', () => {
        expect(shouldRetryQuery(0, timeout)).toBe(false);
    });

    it('retries a plain error, which is how a server action reports a timeout', () => {
        expect(shouldRetryQuery(0, new Error('timed out'))).toBe(true);
    });

    it('backs off and then caps the delay', () => {
        expect(queryRetryDelay(0)).toBe(1000);
        expect(queryRetryDelay(1)).toBe(2000);
        expect(queryRetryDelay(4)).toBe(5000);
    });
});
