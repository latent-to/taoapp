import { afterEach, describe, expect, it, vi } from 'vitest';
import { callWithTimeout, fetchWithTimeout } from '../request-timeout';

describe('fetchWithTimeout', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('throws a timeout DataError instead of hanging', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                return new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => {
                        reject(
                            init.signal?.reason instanceof Error
                                ? init.signal.reason
                                : new DOMException(
                                      'The operation was aborted due to timeout',
                                      'TimeoutError'
                                  )
                        );
                    });
                });
            })
        );

        await expect(
            fetchWithTimeout(
                'https://example.test/api',
                {},
                { source: 'TAO metrics', timeoutMs: 20 }
            )
        ).rejects.toMatchObject({
            name: 'DataError',
            kind: 'timeout',
            source: 'TAO metrics',
        });
    });

    it('throws a network DataError on fetch failure', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.reject(new TypeError('fetch failed')))
        );

        await expect(
            fetchWithTimeout('https://example.test/api', {}, { source: 'TAO metrics' })
        ).rejects.toMatchObject({
            name: 'DataError',
            kind: 'network',
            source: 'TAO metrics',
        });
    });
});

describe('callWithTimeout', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('does not turn an RPC rejection into a sentinel value', async () => {
        await expect(
            callWithTimeout(() => Promise.reject(new Error('rpc died')), { source: 'stake info' })
        ).rejects.toMatchObject({
            name: 'DataError',
            kind: 'rpc',
            source: 'stake info',
        });
    });

    it('times out a stalled RPC', async () => {
        await expect(
            callWithTimeout(() => new Promise(() => {}), {
                source: 'SN1 price',
                timeoutMs: 20,
            })
        ).rejects.toMatchObject({
            name: 'DataError',
            kind: 'timeout',
            source: 'SN1 price',
        });
    });
});
