// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { queryRetryDelay, shouldRetryQuery } from '@/lib/data-error';
import { getQueryClient, queryClient } from '@/lib/query-client';

describe('query defaults', () => {
    it('retries twice and does not set a shared freshness window', () => {
        for (const client of [queryClient, getQueryClient()]) {
            const queries = client.getDefaultOptions().queries;
            expect(queries?.staleTime).toBeUndefined();
            expect(queries?.refetchOnWindowFocus).toBeUndefined();
            expect(queries?.retry).toBe(shouldRetryQuery);
            expect(queries?.retryDelay).toBe(queryRetryDelay);
        }
    });
});

describe('getQueryClient on the server', () => {
    // A client shared by all server renders keeps every query a page rendered for the life of
    // the process (gcTime is Infinity on the server), which ran the frontend out of memory.
    it('returns a new client each time, never the shared browser client', () => {
        const first = getQueryClient();
        const second = getQueryClient();

        expect(first).not.toBe(second);
        expect(first).not.toBe(queryClient);
        expect(second).not.toBe(queryClient);
    });
});
