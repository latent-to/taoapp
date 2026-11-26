import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransactionItem } from '@/types';
import { fetchSubnetTransactions } from '@/lib/tao-api-service';

vi.mock('@/lib/tao-api-service', () => ({
    fetchSubnetTransactions: vi.fn(async () => []),
}));

vi.mock('@/components/ui/address-name-tag', async importOriginal => ({
    ...(await importOriginal<typeof import('@/components/ui/address-name-tag')>()),
    useAddressLabel: () => ({ data: null, isError: false }),
}));

vi.mock('@polkadot/react-identicon', () => ({
    Identicon: () => null,
}));

import { SubnetTransactionsTable } from '../SubnetTransactionsTable';

const SEARCH_TERM = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';

function searchInput() {
    return within(screen.getByTestId('subnet-transactions-search')).getByRole('textbox');
}

const existingTx: TransactionItem = {
    timestamp: new Date('2026-09-01T00:00:00Z'),
    netuid: 17,
    price: 1.2,
    event_id: 'StakeAdded',
    coldkey: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY',
    hotkey: '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty',
    amount_in: 1,
    amount_out: 2,
    extrinsics: '123-01',
    op_type: 'trade',
};

let intersectionCallback: IntersectionObserverCallback | undefined;

class TestIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '0px';
    readonly thresholds = [0.1];
    disconnect = vi.fn();
    observe = vi.fn();
    takeRecords = vi.fn(() => []);
    unobserve = vi.fn();

    constructor(callback: IntersectionObserverCallback) {
        intersectionCallback = callback;
    }
}

function fireSentinelVisible() {
    intersectionCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
    );
}

describe('SubnetTransactionsTable search', () => {
    beforeEach(() => {
        intersectionCallback = undefined;
        vi.mocked(fetchSubnetTransactions).mockReset();
        vi.mocked(fetchSubnetTransactions).mockResolvedValue([]);
        vi.stubGlobal('IntersectionObserver', TestIntersectionObserver);
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            }
        );
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ text: async () => '' }) as Response)
        );
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('queries the API for a hotkey and does not keep paging through unfiltered rows', async () => {
        vi.useFakeTimers();
        render(
            <SubnetTransactionsTable
                transactionsData={[existingTx]}
                isLoading={false}
                netuid={17}
            />
        );

        fireEvent.change(searchInput(), {
            target: { value: SEARCH_TERM },
        });
        expect(fetchSubnetTransactions).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(300);
        vi.useRealTimers();

        await waitFor(() => {
            expect(fetchSubnetTransactions).toHaveBeenCalledWith(
                expect.objectContaining({
                    netuid: 17,
                    page: 1,
                    search: SEARCH_TERM,
                    start: '2025-02-13T00:00:00Z',
                })
            );
        });

        expect(await screen.findByText('No matching transactions found')).toBeInTheDocument();
        expect(screen.queryByText('Loading more transactions...')).not.toBeInTheDocument();

        fireSentinelVisible();
        expect(fetchSubnetTransactions).toHaveBeenCalledTimes(1);
    });

    it('keeps server hits whose displayed hotkey is a validator name', async () => {
        vi.mocked(fetchSubnetTransactions).mockResolvedValue([
            {
                timestamp: new Date('2026-09-01T00:00:00Z'),
                netuid: 17,
                price: 1.1,
                event_id: 'StakeAdded',
                coldkey: existingTx.coldkey,
                hotkey: 'RoundTable21',
                amount_in: 3,
                amount_out: 4,
                extrinsics: '456-02',
                op_type: 'trade',
            },
        ]);
        vi.useFakeTimers();

        render(
            <SubnetTransactionsTable
                transactionsData={[existingTx]}
                isLoading={false}
                netuid={17}
            />
        );

        fireEvent.change(searchInput(), {
            target: { value: SEARCH_TERM },
        });
        await vi.advanceTimersByTimeAsync(300);
        vi.useRealTimers();

        expect(await screen.findByText('RoundTable21')).toBeInTheDocument();
        expect(screen.queryByText('No matching transactions found')).not.toBeInTheDocument();
    });

    it('searches root subnet with netuid 0', async () => {
        const rootTx: TransactionItem = { ...existingTx, netuid: 0 };
        vi.useFakeTimers();
        render(
            <SubnetTransactionsTable transactionsData={[rootTx]} isLoading={false} netuid={0} />
        );

        fireEvent.change(searchInput(), {
            target: { value: SEARCH_TERM },
        });
        await vi.advanceTimersByTimeAsync(300);
        vi.useRealTimers();

        await waitFor(() => {
            expect(fetchSubnetTransactions).toHaveBeenCalledWith(
                expect.objectContaining({
                    netuid: 0,
                    page: 1,
                    search: SEARCH_TERM,
                })
            );
        });
    });

    it('does not append a live-feed page that resolves after search starts', async () => {
        const page = Array.from({ length: 100 }, (_, index) => ({
            ...existingTx,
            extrinsics: `123-${String(index).padStart(2, '0')}`,
        }));
        const strayFeedTx = {
            timestamp: new Date('2026-09-01T00:00:00Z'),
            netuid: 17,
            price: 9,
            event_id: 'StakeAdded',
            coldkey: '5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM',
            hotkey: 'FeedPageTwoHotkeyThatShouldNotRender',
            amount_in: 1,
            amount_out: 2,
            extrinsics: '999-99',
            op_type: 'trade',
        };
        const searchHit = {
            timestamp: new Date('2026-09-01T00:00:00Z'),
            netuid: 17,
            price: 1.1,
            event_id: 'StakeAdded',
            coldkey: existingTx.coldkey,
            hotkey: 'RoundTable21',
            amount_in: 3,
            amount_out: 4,
            extrinsics: '456-02',
            op_type: 'trade',
        };

        let resolveFeed: (value: (typeof strayFeedTx)[]) => void = () => {};
        const feedPromise = new Promise<(typeof strayFeedTx)[]>(resolve => {
            resolveFeed = resolve;
        });
        vi.mocked(fetchSubnetTransactions).mockImplementation(async params => {
            if (params.search) return [searchHit];
            return feedPromise;
        });

        render(<SubnetTransactionsTable transactionsData={page} isLoading={false} netuid={17} />);

        await waitFor(() => expect(intersectionCallback).toBeDefined());
        fireSentinelVisible();
        await waitFor(() => {
            expect(fetchSubnetTransactions).toHaveBeenCalledWith(
                expect.objectContaining({ page: 2, netuid: 17 })
            );
        });
        expect(fetchSubnetTransactions).not.toHaveBeenCalledWith(
            expect.objectContaining({ search: SEARCH_TERM })
        );

        vi.useFakeTimers();
        fireEvent.change(searchInput(), {
            target: { value: SEARCH_TERM },
        });
        await vi.advanceTimersByTimeAsync(300);
        vi.useRealTimers();

        expect(await screen.findByText('RoundTable21')).toBeInTheDocument();
        resolveFeed([strayFeedTx]);
        await waitFor(() => {
            expect(
                screen.queryByText('FeedPageTwoHotkeyThatShouldNotRender')
            ).not.toBeInTheDocument();
        });
        expect(screen.getByText('RoundTable21')).toBeInTheDocument();
    });
});
