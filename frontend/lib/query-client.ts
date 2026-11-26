import { isServer, QueryClient, type QueryClientConfig } from '@tanstack/react-query';

import { queryRetryDelay, shouldRetryQuery } from '@/lib/data-error';

/** Retry policy is `shouldRetryQuery`. Queries set their own freshness. */
const queryClientConfig: QueryClientConfig = {
    defaultOptions: {
        queries: {
            retry: shouldRetryQuery,
            retryDelay: queryRetryDelay,
        },
    },
};

/** The browser's one shared client. Server renders must not use it: see `getQueryClient`. */
export const queryClient = new QueryClient(queryClientConfig);

/**
 * The client a `QueryClientProvider` should hold. In the browser that is the shared
 * `queryClient`. On the server it is a new client for each render: the server keeps queries
 * forever (`gcTime` defaults to `Infinity` there), so a client shared by all requests keeps
 * every query a page rendered (its key, its `initialData` and the closures it captured) until
 * the pod runs out of memory.
 */
export function getQueryClient(): QueryClient {
    return isServer ? new QueryClient(queryClientConfig) : queryClient;
}
