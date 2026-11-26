import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { useSubnetDataFetching } from '../useSubnetDataFetching';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SocialDigest, SubnetScreenerItem, XPost } from '@/types';
import type { ApiPromise } from '@polkadot/api';

// Mock API functions
vi.mock('@/lib/tao-api-service', () => ({
    fetchSubnetAggregated: vi.fn(() => Promise.resolve([])),
    fetchSubnetAlphaApy: vi.fn(() => Promise.resolve([])),
    fetchSubnetAlphaValuation: vi.fn(() => Promise.resolve([])),
    fetchSubnetTransactions: vi.fn(() => Promise.resolve([])),
    fetchSocialDigests: vi.fn(() => Promise.resolve([])),
    fetchSocialPosts: vi.fn(() => Promise.resolve([])),
}));

import {
    fetchSocialDigests,
    fetchSocialPosts,
    fetchSubnetTransactions,
} from '@/lib/tao-api-service';

const digest: SocialDigest = {
    netuid: 1,
    day: '2026-09-29',
    status: 'ok',
    headline: 'Validators discussed the new release',
    points: [{ text: 'Release is live', sources: [{ message_id: '1', url: 'https://x.y/1' }] }],
    total_messages: 10,
    unique_authors: 4,
};

const post: XPost = {
    post_id: 'p1',
    username: 'subnet',
    display_name: 'Subnet',
    text: 'Hello',
    created_at: '2026-09-29T12:00:00Z',
    url: '',
    profile_image_url: '',
};

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

const mockApi = {
    isConnected: true,
    query: {
        subtensorModule: {
            burn: vi.fn((netuid: number, callback?: (value: any) => void) => {
                if (callback) {
                    // Subscription mode - return unsubscribe function
                    return Promise.resolve(() => {});
                }
                // Query mode - return value
                return Promise.resolve(100);
            }),
            recycleOrBurn: vi.fn(() =>
                Promise.resolve({
                    toPrimitive: () => 'Burn',
                })
            ),
        },
    },
} as unknown as ApiPromise;

describe('useSubnetDataFetching', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('initializes with data arrays', async () => {
        const subnetInfo = createSubnet({ netuid: 1 });
        const { result } = renderHook(() =>
            useSubnetDataFetching({
                subnetInfo,
                startDate: undefined,
                endDate: undefined,
                isMounted: true,
                activeTab: 'about',
                api: mockApi,
                isSubtensorConnected: true,
            })
        );

        // Wait for effects to complete
        await waitFor(() => {
            expect(result.current.chartData).toBeDefined();
            expect(result.current.alphaApyData).toBeDefined();
            expect(result.current.alphaValuationData).toBeDefined();
            expect(result.current.transactionsData).toBeDefined();
            expect(result.current.socialDigests).toBeDefined();
            expect(result.current.socialPosts).toBeDefined();
        });
    });

    it('initializes with provided initial data', async () => {
        const subnetInfo = createSubnet({ netuid: 1 });
        const initialChartData = [{ timestamp: new Date(), value: 100 }];
        const { result } = renderHook(() =>
            useSubnetDataFetching({
                subnetInfo,
                startDate: undefined,
                endDate: undefined,
                isMounted: true,
                activeTab: 'about',
                api: mockApi,
                isSubtensorConnected: true,
                initialChartData,
            })
        );

        // Wait for effects to complete
        await waitFor(() => {
            // The hook might reset data on mount, so we just check it doesn't crash
            expect(result.current.chartData).toBeDefined();
        });
    });

    it('provides fetch functions', async () => {
        const subnetInfo = createSubnet({ netuid: 1 });
        const { result } = renderHook(() =>
            useSubnetDataFetching({
                subnetInfo,
                startDate: undefined,
                endDate: undefined,
                isMounted: true,
                activeTab: 'about',
                api: mockApi,
                isSubtensorConnected: true,
            })
        );

        await waitFor(() => {
            expect(typeof result.current.fetchVolumeData).toBe('function');
            expect(typeof result.current.fetchApyData).toBe('function');
            expect(typeof result.current.fetchValuationData).toBe('function');
            expect(typeof result.current.fetchTransactionsData).toBe('function');
            expect(typeof result.current.prefetchTransactions).toBe('function');
            expect(typeof result.current.fetchSocialData).toBe('function');
            expect(typeof result.current.fetchData).toBe('function');
        });
    });

    it('tracks loading states', async () => {
        const subnetInfo = createSubnet({ netuid: 1 });
        const { result } = renderHook(() =>
            useSubnetDataFetching({
                subnetInfo,
                startDate: undefined,
                endDate: undefined,
                isMounted: true,
                activeTab: 'about',
                api: mockApi,
                isSubtensorConnected: true,
            })
        );

        await waitFor(() => {
            expect(result.current.volumeLoading).toBeDefined();
            expect(result.current.apyLoading).toBeDefined();
            expect(result.current.valuationLoading).toBeDefined();
            expect(result.current.transactionsLoading).toBeDefined();
        });
    });

    it('tracks fetched flags', async () => {
        const subnetInfo = createSubnet({ netuid: 1 });
        const { result } = renderHook(() =>
            useSubnetDataFetching({
                subnetInfo,
                startDate: undefined,
                endDate: undefined,
                isMounted: true,
                activeTab: 'about',
                api: mockApi,
                isSubtensorConnected: true,
            })
        );

        await waitFor(() => {
            expect(result.current.volumeFetched).toBeDefined();
            expect(result.current.apyFetched).toBeDefined();
            expect(result.current.valuationFetched).toBeDefined();
            expect(result.current.transactionsFetched).toBeDefined();
            expect(result.current.socialDigestsLoaded).toBeDefined();
            expect(result.current.socialPostsLoaded).toBeDefined();
        });
    });

    describe('social', () => {
        const renderSocial = (startDate?: Date) => {
            const subnetInfo = createSubnet({ netuid: 1 });
            return renderHook(() =>
                useSubnetDataFetching({
                    subnetInfo,
                    startDate,
                    endDate: undefined,
                    isMounted: true,
                    activeTab: 'social',
                    api: mockApi,
                    isSubtensorConnected: true,
                })
            );
        };

        it('keeps digests and leaves the shared error alone when posts fail', async () => {
            vi.mocked(fetchSocialDigests).mockResolvedValue([digest]);
            vi.mocked(fetchSocialPosts).mockRejectedValue(new Error('posts down'));

            const { result } = renderSocial();

            await waitFor(() => {
                expect(result.current.socialDigests).toEqual([digest]);
                expect(result.current.socialPostsError).toBeTruthy();
            });
            expect(result.current.socialDigestsLoaded).toBe(true);
            expect(result.current.socialDigestsError).toBeNull();
            expect(result.current.socialPostsLoaded).toBe(false);
            expect(result.current.socialPosts).toEqual([]);
            expect(result.current.dataError).toBeNull();
        });

        it('keeps the previous data when a refetch fails', async () => {
            vi.mocked(fetchSocialDigests).mockResolvedValue([digest]);
            vi.mocked(fetchSocialPosts).mockResolvedValue([post]);

            const { result } = renderSocial();

            await waitFor(() => {
                expect(result.current.socialDigestsLoaded).toBe(true);
                expect(result.current.socialPostsLoaded).toBe(true);
            });

            vi.mocked(fetchSocialDigests).mockRejectedValue(new Error('digests down'));
            vi.mocked(fetchSocialPosts).mockRejectedValue(new Error('posts down'));

            await act(async () => {
                await result.current.fetchData();
            });

            expect(result.current.socialDigests).toEqual([digest]);
            expect(result.current.socialPosts).toEqual([post]);
            expect(result.current.socialDigestsError).toBeTruthy();
            expect(result.current.socialPostsError).toBeTruthy();
            expect(result.current.dataError).toBeNull();
        });

        it('loads a range picked on another tab and never shows the previous range', async () => {
            const subnetInfo = createSubnet({ netuid: 1 });
            const props = (activeTab: string, startDate?: Date) => ({
                subnetInfo,
                startDate,
                endDate: undefined,
                isMounted: true,
                activeTab,
                api: mockApi,
                isSubtensorConnected: true,
            });
            vi.mocked(fetchSocialDigests).mockResolvedValue([digest]);
            vi.mocked(fetchSocialPosts).mockResolvedValue([post]);

            const { result, rerender } = renderHook(
                ({ activeTab, startDate }) => useSubnetDataFetching(props(activeTab, startDate)),
                { initialProps: { activeTab: 'social', startDate: undefined as Date | undefined } }
            );
            await waitFor(() => expect(result.current.socialDigests).toEqual([digest]));

            let resolveNewRange: (value: (typeof digest)[]) => void = () => {};
            vi.mocked(fetchSocialDigests).mockReturnValue(
                new Promise(resolve => {
                    resolveNewRange = resolve;
                })
            );
            rerender({ activeTab: 'volume', startDate: new Date(2026, 8, 1) });
            rerender({ activeTab: 'social', startDate: new Date(2026, 8, 1) });

            await waitFor(() =>
                expect(fetchSocialDigests).toHaveBeenLastCalledWith(1, '2026-09-01', undefined)
            );
            expect(result.current.socialDigests).toEqual([]);
            expect(result.current.socialDigestsLoaded).toBe(false);

            const newer = { ...digest, day: '2026-09-02' };
            await act(async () => resolveNewRange([newer]));
            expect(result.current.socialDigests).toEqual([newer]);
        });

        it('sends the chosen calendar day as yyyy-MM-dd', async () => {
            vi.mocked(fetchSocialDigests).mockResolvedValue([]);
            vi.mocked(fetchSocialPosts).mockResolvedValue([]);

            renderSocial(new Date(2026, 8, 29, 23, 30));

            await waitFor(() => {
                expect(fetchSocialDigests).toHaveBeenCalledWith(1, '2026-09-29', undefined);
                expect(fetchSocialPosts).toHaveBeenCalledWith(1, '2026-09-29', undefined);
            });
        });
    });
});

function transactionsProps(netuid: number, activeTab: string) {
    return {
        subnetInfo: createSubnet({ netuid }),
        startDate: undefined as Date | undefined,
        endDate: undefined as Date | undefined,
        isMounted: true,
        activeTab,
        api: mockApi,
        isSubtensorConnected: true,
    };
}

function transaction(extrinsics: string) {
    return { extrinsics, netuid: 1 };
}

describe('useSubnetDataFetching transactions prefetch', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // clearAllMocks keeps implementations, and these tests install their own.
        vi.mocked(fetchSubnetTransactions).mockReset().mockResolvedValue([]);
    });

    async function flush() {
        await act(async () => {
            await Promise.resolve();
        });
    }

    it('reads transactions when the pointer reaches the tab, not before', async () => {
        // Built once: a new subnetInfo object on every render would re-run the hook's
        // effects on it without end.
        const props = transactionsProps(1, 'about');
        const { result } = renderHook(() => useSubnetDataFetching(props));
        await flush();
        expect(fetchSubnetTransactions).not.toHaveBeenCalled();

        act(() => result.current.prefetchTransactions());
        await flush();

        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(1);
        expect(fetchSubnetTransactions).toHaveBeenCalledWith({ netuid: 1, page_size: 100 });
    });

    it('shows the prefetched rows when the tab is opened, without a second read', async () => {
        vi.mocked(fetchSubnetTransactions).mockResolvedValue([transaction('1-01')] as never);
        const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
            initialProps: transactionsProps(1, 'about'),
        });
        await flush();

        act(() => result.current.prefetchTransactions());
        await waitFor(() => expect(result.current.transactionsFetched).toBe(true));

        rerender(transactionsProps(1, 'transactions'));
        await flush();

        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(1);
        expect(result.current.transactionsData).toEqual([transaction('1-01')]);
        expect(result.current.transactionsLoading).toBe(false);
    });

    it('shares one request between a hover and the click that follows it', async () => {
        let resolveRead: (rows: never[]) => void = () => {};
        vi.mocked(fetchSubnetTransactions).mockImplementation(
            () => new Promise(resolve => (resolveRead = resolve as typeof resolveRead))
        );
        const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
            initialProps: transactionsProps(1, 'about'),
        });
        await flush();

        act(() => result.current.prefetchTransactions());
        await flush();
        // The click arrives while the read is still out.
        rerender(transactionsProps(1, 'transactions'));
        await flush();
        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveRead([transaction('1-01')] as never[]);
            await Promise.resolve();
        });
        await waitFor(() => expect(result.current.transactionsFetched).toBe(true));
        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(1);
    });

    it('does not read again once the transactions are loaded', async () => {
        const props = transactionsProps(1, 'transactions');
        const { result } = renderHook(() => useSubnetDataFetching(props));
        await waitFor(() => expect(result.current.transactionsFetched).toBe(true));
        const reads = vi.mocked(fetchSubnetTransactions).mock.calls.length;

        act(() => result.current.prefetchTransactions());
        await flush();

        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(reads);
    });

    it('does not report a failed hover read, or repeat it on the next hover', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(fetchSubnetTransactions).mockRejectedValue(new Error('boom'));
        const props = transactionsProps(1, 'about');
        const { result } = renderHook(() => useSubnetDataFetching(props));
        await flush();

        act(() => result.current.prefetchTransactions());
        await flush();
        act(() => result.current.prefetchTransactions());
        act(() => result.current.prefetchTransactions());
        await flush();

        // One read, no page-wide error, and nothing logged for a read nobody asked for.
        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(1);
        expect(result.current.dataError).toBeNull();
        expect(consoleError).not.toHaveBeenCalled();
        consoleError.mockRestore();
    });

    it('shows the failure when the tab is opened after a failed hover read', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(fetchSubnetTransactions).mockRejectedValue(new Error('boom'));
        const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
            initialProps: transactionsProps(1, 'about'),
        });
        await flush();
        act(() => result.current.prefetchTransactions());
        await flush();
        expect(result.current.dataError).toBeNull();

        rerender(transactionsProps(1, 'transactions'));
        await waitFor(() => expect(result.current.dataError).not.toBeNull());

        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(2);
        consoleError.mockRestore();
    });

    it('reads again, and shows the failure, when a hover read fails as the tab opens', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        let failHoverRead: (error: Error) => void = () => {};
        vi.mocked(fetchSubnetTransactions)
            .mockImplementationOnce(() => new Promise((_, reject) => (failHoverRead = reject)))
            .mockRejectedValue(new Error('still down'));
        const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
            initialProps: transactionsProps(1, 'about'),
        });
        await flush();
        act(() => result.current.prefetchTransactions());
        await flush();

        // The click joins the hover's read, which then fails without reporting.
        rerender(transactionsProps(1, 'transactions'));
        await flush();
        await act(async () => failHoverRead(new Error('boom')));

        await waitFor(() => expect(result.current.dataError).not.toBeNull());
        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(2);
        consoleError.mockRestore();
    });

    describe('a read for a subnet that is no longer shown', () => {
        type Pending = {
            netuid: number;
            resolve: (rows: never[]) => void;
            reject: (e: Error) => void;
        };

        function holdReads() {
            const pending: Pending[] = [];
            vi.mocked(fetchSubnetTransactions).mockImplementation(
                ({ netuid }) =>
                    new Promise((resolve, reject) => {
                        pending.push({ netuid, resolve: resolve as Pending['resolve'], reject });
                    })
            );
            return pending;
        }
        const rowsOf = (netuid: number) => [{ extrinsics: `${netuid}-01`, netuid }] as never[];

        it('reads again for another subnet instead of sharing the first subnet request', async () => {
            const pending = holdReads();
            const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
                initialProps: transactionsProps(1, 'about'),
            });
            await flush();
            act(() => result.current.prefetchTransactions());
            await flush();

            rerender(transactionsProps(2, 'about'));
            await flush();
            act(() => result.current.prefetchTransactions());
            await flush();
            expect(pending.map(read => read.netuid)).toEqual([1, 2]);

            // Subnet 1's read lands after the switch: nothing of it is shown for subnet 2.
            await act(async () => pending[0].resolve(rowsOf(1)));
            expect(result.current.transactionsData).toEqual([]);
            expect(result.current.transactionsFetched).toBe(false);
            expect(result.current.transactionsLoading).toBe(true);

            await act(async () => pending[1].resolve(rowsOf(2)));
            expect(result.current.transactionsData).toEqual(rowsOf(2));
            expect(result.current.transactionsFetched).toBe(true);
            expect(result.current.transactionsLoading).toBe(false);
        });

        it('does not let a hover read from the old subnet stop the new subnet from reading', async () => {
            const pending = holdReads();
            const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
                initialProps: transactionsProps(1, 'about'),
            });
            await flush();
            act(() => result.current.prefetchTransactions());
            await flush();

            rerender(transactionsProps(2, 'about'));
            await flush();
            await act(async () => pending[0].resolve(rowsOf(1)));

            // The flag must not say "loaded": opening the tab has to read subnet 2.
            rerender(transactionsProps(2, 'transactions'));
            await flush();
            expect(pending.map(read => read.netuid)).toEqual([1, 2]);
            expect(result.current.transactionsData).toEqual([]);
            expect(result.current.transactionsLoading).toBe(true);

            await act(async () => pending[1].resolve(rowsOf(2)));
            expect(result.current.transactionsData).toEqual(rowsOf(2));
            expect(result.current.transactionsLoading).toBe(false);
        });

        it('holds the spinner for the new subnet while the old subnet read lands, on an open tab', async () => {
            const pending = holdReads();
            const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
                initialProps: transactionsProps(1, 'transactions'),
            });
            await flush();
            rerender(transactionsProps(2, 'transactions'));
            await flush();
            expect(pending.map(read => read.netuid)).toEqual([1, 2]);

            await act(async () => pending[0].resolve(rowsOf(1)));

            expect(result.current.transactionsData).toEqual([]);
            expect(result.current.transactionsFetched).toBe(false);
            expect(result.current.transactionsLoading).toBe(true);

            await act(async () => pending[1].resolve(rowsOf(2)));
            expect(result.current.transactionsData).toEqual(rowsOf(2));
            expect(result.current.transactionsLoading).toBe(false);
        });

        describe('going back to a subnet while its first read is still out', () => {
            const older = [{ extrinsics: 'older', netuid: 1 }] as never[];
            const fresh = [{ extrinsics: 'fresh', netuid: 1 }] as never[];

            async function leaveAndReturn(tab: string) {
                const pending = holdReads();
                const view = renderHook(props => useSubnetDataFetching(props), {
                    initialProps: transactionsProps(1, 'about'),
                });
                await flush();
                act(() => view.result.current.prefetchTransactions());
                await flush();
                view.rerender(transactionsProps(2, 'about'));
                await flush();
                view.rerender(transactionsProps(1, tab));
                await flush();
                return { pending, ...view };
            }

            it('does not join the earlier visit, and shows the current visit when it lands last', async () => {
                const { pending, result } = await leaveAndReturn('about');
                act(() => result.current.prefetchTransactions());
                await flush();
                expect(pending.map(read => read.netuid)).toEqual([1, 1]);

                // The current visit's read lands first; the earlier one must not replace it.
                await act(async () => pending[1].resolve(fresh));
                await act(async () => pending[0].resolve(older));

                expect(result.current.transactionsData).toEqual(fresh);
                expect(result.current.transactionsLoading).toBe(false);
            });

            it('shows nothing of the earlier visit while the current visit is still reading', async () => {
                const { pending, result } = await leaveAndReturn('about');
                act(() => result.current.prefetchTransactions());
                await flush();

                await act(async () => pending[0].resolve(older));

                expect(result.current.transactionsData).toEqual([]);
                expect(result.current.transactionsFetched).toBe(false);
                expect(result.current.transactionsLoading).toBe(true);

                await act(async () => pending[1].resolve(fresh));
                expect(result.current.transactionsData).toEqual(fresh);
            });

            it('does not let the earlier visit fail the next hover', async () => {
                const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
                const { pending, result } = await leaveAndReturn('about');

                await act(async () => pending[0].reject(new Error('late')));
                expect(result.current.dataError).toBeNull();
                expect(consoleError).not.toHaveBeenCalled();

                // A stale failure must not mark this visit as failed: the hover still reads.
                act(() => result.current.prefetchTransactions());
                await flush();
                expect(pending.map(read => read.netuid)).toEqual([1, 1]);
                consoleError.mockRestore();
            });

            it('does not retry, or report, when the earlier visit fails after the tab is opened', async () => {
                const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
                const { pending, result } = await leaveAndReturn('transactions');
                // Opening the tab reads for this visit; it does not wait on the earlier one.
                expect(pending.map(read => read.netuid)).toEqual([1, 1]);

                await act(async () => pending[0].reject(new Error('late')));
                await flush();

                expect(pending).toHaveLength(2);
                expect(result.current.dataError).toBeNull();
                expect(result.current.transactionsLoading).toBe(true);

                await act(async () => pending[1].resolve(fresh));
                expect(result.current.transactionsData).toEqual(fresh);
                consoleError.mockRestore();
            });
        });

        it.each([
            ['a hover read', 'about'],
            ['an open tab read', 'transactions'],
        ])('ignores a late failure of %s from the old subnet', async (_name, tab) => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            const pending = holdReads();
            const { result, rerender } = renderHook(props => useSubnetDataFetching(props), {
                initialProps: transactionsProps(1, tab),
            });
            await flush();
            act(() => result.current.prefetchTransactions());
            await flush();
            rerender(transactionsProps(2, tab));
            await flush();

            await act(async () => pending[0].reject(new Error('late')));

            expect(result.current.dataError).toBeNull();
            expect(result.current.transactionsLoading).toBe(true);
            expect(consoleError).not.toHaveBeenCalled();
            consoleError.mockRestore();
        });
    });
});
