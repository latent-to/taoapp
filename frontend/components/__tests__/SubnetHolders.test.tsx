import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Suspense } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SubnetHoldersTable from '@/components/SubnetHolders';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DataError } from '@/lib/data-error';
import {
    fetchSubnetHoldersPageClient,
    fetchSubnetHoldersSummaryClient,
} from '@/lib/explorer-client';
import type { SubnetHolder, SubnetHoldersPage, SubnetHoldersSummary } from '@/lib/subnet-holders';

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetHoldersPageClient: vi.fn(),
    fetchSubnetHoldersSummaryClient: vi.fn(),
}));

// Each pie lists its slices so a test can read what it was given.
vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    PieChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Pie: ({ data }: { data: { name: string; percent: number }[] }) => (
        <ul data-testid="pie">
            {data.map(slice => (
                <li key={slice.name}>{`${slice.name}:${Math.round(slice.percent * 100)}`}</li>
            ))}
        </ul>
    ),
    Cell: () => null,
    Tooltip: () => null,
}));

vi.mock('@/hooks/useTaoMetricsQuery', () => ({
    useTaoMetricsQuery: () => ({ data: { price: 100 } }),
}));

vi.mock('@/components/ui/address-display', () => ({
    AddressDisplay: ({ address }: { address: string }) => (
        <a href={`/portfolio/${address}`}>{`${address.slice(0, 6)}...`}</a>
    ),
}));

vi.stubGlobal(
    'ResizeObserver',
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
);

const pageClient = vi.mocked(fetchSubnetHoldersPageClient);
const summaryClient = vi.mocked(fetchSubnetHoldersSummaryClient);

function holder(coldkey: string, totalAlphaStake: number, rank: number): SubnetHolder {
    return {
        coldkey,
        total_alpha_stake: totalAlphaStake,
        pct: 1,
        total_tao_stake: totalAlphaStake,
        total_usd_stake: totalAlphaStake,
        identity: 'Hodler',
        realized_pnl_tao: 0,
        unrealized_pnl_tao: 0,
        net_volume_tao_1h: 0,
        net_volume_tao_24h: 0,
        net_volume_tao_7d: 0,
        net_volume_tao_1m: 0,
        net_volume_tao_3m: 0,
        rank,
    };
}

function pageOf(rows: SubnetHolder[], total = rows.length, page = 1): SubnetHoldersPage {
    const pages = Math.ceil(total / 100);
    return {
        data: rows,
        total,
        page,
        page_size: 100,
        next_page: page < pages ? page + 1 : null,
    };
}

function summaryOf(overrides: Partial<SubnetHoldersSummary> = {}): SubnetHoldersSummary {
    return {
        netuid: 9,
        holder_count: 3,
        total_alpha_stake: 200,
        total_tao_stake: 20,
        total_usd_stake: 8000,
        by_identity: [
            { identity: 'Hodler', holder_count: 2, total_alpha_stake: 150, pct: 75 },
            { identity: 'Miner', holder_count: 1, total_alpha_stake: 50, pct: 25 },
        ],
        top_holders: [
            { coldkey: '5TOPAA', identity: 'Hodler', total_alpha_stake: 100, pct: 50 },
            { coldkey: '5TOPBB', identity: 'Miner', total_alpha_stake: 50, pct: 25 },
        ],
        others_alpha_stake: 50,
        others_pct: 25,
        abs_max: {
            realized_pnl_tao: 4,
            unrealized_pnl_tao: 1,
            net_volume_tao_1h: 1,
            net_volume_tao_24h: 1,
            net_volume_tao_7d: 1,
            net_volume_tao_1m: 1,
            net_volume_tao_3m: 1,
        },
        ...overrides,
    };
}

const largest = holder('5AAAA1holder', 100, 1);
const middle = holder('5BBBB2holder', 50, 2);

function renderTable(
    props: Partial<React.ComponentProps<typeof SubnetHoldersTable>> = {},
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
    const element = (extra: Partial<React.ComponentProps<typeof SubnetHoldersTable>> = {}) => (
        <QueryClientProvider client={client}>
            <TooltipProvider>
                <Suspense fallback={<div>opening-fallback</div>}>
                    <SubnetHoldersTable
                        netuid={9}
                        isMobile={false}
                        ownerColdkey=""
                        {...props}
                        {...extra}
                    />
                </Suspense>
            </TooltipProvider>
        </QueryClientProvider>
    );
    const view = render(element());
    return {
        ...view,
        client,
        rerenderWith: (extra: Partial<React.ComponentProps<typeof SubnetHoldersTable>>) =>
            view.rerender(element(extra)),
    };
}

/** A tab with a server read suspends on it, which React wants inside an awaited act. */
async function renderOpening(props: Partial<React.ComponentProps<typeof SubnetHoldersTable>>) {
    let view: ReturnType<typeof renderTable> | undefined;
    await act(async () => {
        view = renderTable(props);
    });
    return view!;
}

function rankOf(prefix: string) {
    const link = screen.getByRole('link', { name: `${prefix}...` });
    return link.closest('tr')?.querySelector('td')?.textContent;
}

beforeEach(() => {
    pageClient.mockReset();
    summaryClient.mockReset();
    pageClient.mockResolvedValue(pageOf([largest, middle]));
    summaryClient.mockResolvedValue(summaryOf());
});

afterEach(() => {
    vi.useRealTimers();
});

describe('SubnetHoldersTable', () => {
    it('opens on the biggest holders, hiding balances that render as zero', async () => {
        renderTable();

        await screen.findByRole('link', { name: '5AAAA1...' });
        expect(pageClient).toHaveBeenCalledWith({
            netuid: 9,
            page: 1,
            pageSize: 100,
            orderBy: 'total_alpha_stake',
            order: 'desc',
            minAlphaStake: 0.005,
        });
        expect(summaryClient).toHaveBeenCalledWith({ netuid: 9, minAlphaStake: 0.005, top: 20 });
    });

    it('does not suspend when no server read was passed', () => {
        renderTable();

        // Straight to the tab's own loading state, not the Suspense fallback.
        expect(screen.queryByText('opening-fallback')).not.toBeInTheDocument();
        expect(screen.getByText('Loading holders data...')).toBeInTheDocument();
    });

    it('shows the rank the API computed, not the row position', async () => {
        // Sorted by PnL, the biggest holder is not first.
        pageClient.mockResolvedValue(pageOf([holder('5CCCC3holder', 3, 2503), largest]));
        renderTable();

        await screen.findByRole('link', { name: '5CCCC3...' });
        expect(rankOf('5CCCC3')).toBe('2503');
        expect(rankOf('5AAAA1')).toBe('1');
    });

    it('counts holders and draws both charts from the summary', async () => {
        pageClient.mockResolvedValue(pageOf([largest], 250));
        renderTable();

        // 250 rows are in the table's total; the summary's count and slices are the subnet's.
        await screen.findByRole('link', { name: '5AAAA1...' });
        expect(screen.getByText('unique hodlers').previousElementSibling).toHaveTextContent('3');
        const [topHolders, identities] = screen.getAllByTestId('pie');
        expect(topHolders).toHaveTextContent('5TOP...OPAA:50');
        expect(topHolders).toHaveTextContent('Others:25');
        expect(identities).toHaveTextContent('Hodler:75');
        expect(identities).toHaveTextContent('Miner:25');
    });

    it('scales the bars to the subnet-wide maximum, not to the rows on the page', async () => {
        pageClient.mockResolvedValue(
            pageOf([
                { ...largest, realized_pnl_tao: -1 },
                { ...middle, realized_pnl_tao: 1 },
            ])
        );
        const { container } = renderTable();

        await screen.findByRole('link', { name: '5AAAA1...' });
        // |1| against the subnet's largest realized PnL of 4.
        const bars = container.querySelectorAll<HTMLElement>('.bg-rose-500, .bg-emerald-500');
        const widths = Array.from(bars).map(bar => bar.style.width);
        expect(widths).toContain('calc(25% - 4px)');
        expect(widths).not.toContain('calc(100% - 4px)');
    });

    it('sorts on the server and flips the direction on a second click', async () => {
        renderTable();
        await screen.findByRole('link', { name: '5AAAA1...' });

        fireEvent.click(screen.getByText('rPNL'));
        await waitFor(() =>
            expect(pageClient).toHaveBeenLastCalledWith(
                expect.objectContaining({ orderBy: 'realized_pnl_tao', order: 'desc', page: 1 })
            )
        );

        fireEvent.click(screen.getByText('rPNL'));
        await waitFor(() =>
            expect(pageClient).toHaveBeenLastCalledWith(
                expect.objectContaining({ orderBy: 'realized_pnl_tao', order: 'asc' })
            )
        );
    });

    it('pages from the API total and reads the page asked for', async () => {
        pageClient.mockImplementation(async ({ page }) =>
            pageOf([holder(`5PAGE${page}holder`, 10, page)], 250, page)
        );
        renderTable();

        await screen.findByRole('link', { name: '5PAGE1...' });
        expect(screen.getAllByText('Page 1 of 3').length).toBeGreaterThan(0);

        fireEvent.click(screen.getAllByRole('button', { name: 'Last' })[0]);
        await screen.findByRole('link', { name: '5PAGE3...' });
        expect(screen.getAllByText('Page 3 of 3').length).toBeGreaterThan(0);
        expect(pageClient).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3 }));
    });

    it('reads the next page ahead of the click', async () => {
        pageClient.mockImplementation(async ({ page }) =>
            pageOf([holder(`5PAGE${page}holder`, 10, page)], 250, page)
        );
        renderTable();

        await screen.findByRole('link', { name: '5PAGE1...' });
        await waitFor(() =>
            expect(pageClient).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }))
        );
        pageClient.mockClear();

        fireEvent.click(screen.getAllByRole('button', { name: 'Next page' })[0]);
        await screen.findByRole('link', { name: '5PAGE2...' });
        // The click did not have to wait for a read of its own.
        expect(pageClient).not.toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
    });

    it('keeps the rows on screen, dimmed, while the next page loads', async () => {
        let release: (page: SubnetHoldersPage) => void = () => {};
        pageClient.mockImplementation(({ page }) =>
            page === 1
                ? Promise.resolve(pageOf([largest], 250, 1))
                : new Promise<SubnetHoldersPage>(resolve => (release = resolve))
        );
        const { container } = renderTable();
        await screen.findByRole('link', { name: '5AAAA1...' });

        fireEvent.click(screen.getAllByRole('button', { name: 'Last' })[0]);

        await waitFor(() => expect(container.querySelector('.opacity-60')).not.toBeNull());
        expect(screen.getByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();

        await act(async () => release(pageOf([holder('5LAST3holder', 1, 201)], 250, 3)));
        await screen.findByRole('link', { name: '5LAST3...' });
        expect(container.querySelector('.opacity-60')).toBeNull();
    });

    it('shows zero balances and returns to the first page when the toggle is pressed', async () => {
        pageClient.mockImplementation(async ({ page }) =>
            pageOf([holder(`5PAGE${page}holder`, 10, page)], 250, page)
        );
        renderTable();
        await screen.findByRole('link', { name: '5PAGE1...' });
        fireEvent.click(screen.getAllByRole('button', { name: 'Last' })[0]);
        await screen.findByRole('link', { name: '5PAGE3...' });

        fireEvent.click(screen.getByRole('button', { name: 'Toggle zero values' }));

        await screen.findByRole('link', { name: '5PAGE1...' });
        expect(pageClient).toHaveBeenCalledWith(
            expect.objectContaining({ page: 1, minAlphaStake: 0 })
        );
        expect(summaryClient).toHaveBeenLastCalledWith(
            expect.objectContaining({ minAlphaStake: 0 })
        );
    });

    it('clamps to the last page when the total shrinks below the current one', async () => {
        pageClient.mockImplementation(async ({ page }) =>
            pageOf([holder(`5PAGE${page}holder`, 10, page)], 250, page)
        );
        const { client } = renderTable();
        await screen.findByRole('link', { name: '5PAGE1...' });
        fireEvent.click(screen.getAllByRole('button', { name: 'Last' })[0]);
        await screen.findByRole('link', { name: '5PAGE3...' });

        // Holders left: page 3 no longer exists, and the refetch says so.
        pageClient.mockImplementation(async ({ page }) =>
            pageOf([holder(`5PAGE${page}holder`, 10, page)], 150, Math.min(page, 2))
        );
        await act(async () => {
            await client.invalidateQueries({ queryKey: ['subnet-holders', 'page'] });
        });

        await waitFor(() => expect(screen.getAllByText('Page 2 of 2').length).toBeGreaterThan(0));
    });

    it('does not show another subnet while its holders load', async () => {
        const { rerenderWith } = renderTable();
        await screen.findByRole('link', { name: '5AAAA1...' });

        pageClient.mockImplementation(() => new Promise(() => {}));
        summaryClient.mockImplementation(() => new Promise(() => {}));
        rerenderWith({ netuid: 10 });

        await screen.findByText('Loading holders data...');
        expect(screen.queryByRole('link', { name: '5AAAA1...' })).not.toBeInTheDocument();
    });

    it('says so when there are no holders', async () => {
        pageClient.mockResolvedValue(pageOf([]));
        summaryClient.mockResolvedValue(
            summaryOf({ holder_count: 0, by_identity: [], top_holders: [], others_alpha_stake: 0 })
        );
        renderTable();

        expect(await screen.findByText('No holders data available')).toBeInTheDocument();
        expect(screen.getAllByText('No data available')).toHaveLength(2);
    });

    it('shows plain copy, not the error detail, when a read fails', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        pageClient.mockRejectedValue(
            new DataError('Explorer client fetch failed: 500 Internal Server Error', {
                kind: 'http',
                source: 'subnet holders',
                status: 500,
            })
        );
        renderTable();

        expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
        expect(screen.queryByText(/500/)).not.toBeInTheDocument();
        expect(consoleError).toHaveBeenCalled();
        consoleError.mockRestore();
    });

    describe('refresh', () => {
        beforeEach(() => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
        });

        it('refetches every minute while the tab is on screen', async () => {
            renderTable({ active: true });
            await screen.findByRole('link', { name: '5AAAA1...' });
            const reads = pageClient.mock.calls.length;

            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });

            expect(pageClient.mock.calls.length).toBe(reads + 1);
            expect(summaryClient.mock.calls.length).toBeGreaterThan(1);
        });

        it('reads the current page and its summary once a minute, not the next page again', async () => {
            pageClient.mockImplementation(async ({ page }) =>
                pageOf([holder(`5PAGE${page}holder`, 10, page)], 250, page)
            );
            renderTable({ active: true });
            await screen.findByRole('link', { name: '5PAGE1...' });
            // The next page is read ahead once, when the page arrives.
            await waitFor(() =>
                expect(pageClient).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }))
            );
            pageClient.mockClear();

            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
            expect(pageClient).toHaveBeenCalledTimes(1);
            expect(pageClient).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }));

            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
            expect(pageClient).toHaveBeenCalledTimes(2);
        });

        it('does not refetch while another tab is showing', async () => {
            const { rerenderWith } = renderTable({ active: true });
            await screen.findByRole('link', { name: '5AAAA1...' });
            rerenderWith({ active: false });
            const reads = pageClient.mock.calls.length;

            await act(async () => {
                await vi.advanceTimersByTimeAsync(180_000);
            });

            expect(pageClient.mock.calls.length).toBe(reads);
        });

        it('refreshes what went stale while it was hidden, once it is shown again', async () => {
            const { rerenderWith } = renderTable({ active: true });
            await screen.findByRole('link', { name: '5AAAA1...' });
            rerenderWith({ active: false });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(120_000);
            });
            pageClient.mockClear();
            summaryClient.mockClear();

            rerenderWith({ active: true });

            await waitFor(() => expect(pageClient).toHaveBeenCalledTimes(1));
            expect(summaryClient).toHaveBeenCalledTimes(1);
        });
    });

    describe('while another tab is showing', () => {
        it('reads nothing for a tab that is mounted but not on screen', async () => {
            renderTable({ active: false });
            await act(async () => {
                await Promise.resolve();
            });

            expect(pageClient).not.toHaveBeenCalled();
            expect(summaryClient).not.toHaveBeenCalled();
        });

        it('reads when it is shown', async () => {
            const { rerenderWith } = renderTable({ active: false });
            expect(pageClient).not.toHaveBeenCalled();

            rerenderWith({ active: true });

            expect(await screen.findByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();
            expect(pageClient).toHaveBeenCalledTimes(1);
            expect(summaryClient).toHaveBeenCalledTimes(1);
        });

        it('does not read a new subnet until the tab is shown again', async () => {
            // Opened once on subnet 9, then hidden: the tab stays mounted across subnets.
            const { rerenderWith } = renderTable({ active: true });
            await screen.findByRole('link', { name: '5AAAA1...' });
            pageClient.mockClear();
            summaryClient.mockClear();

            rerenderWith({ active: false, netuid: 10 });
            await act(async () => {
                await Promise.resolve();
            });
            expect(pageClient).not.toHaveBeenCalled();
            expect(summaryClient).not.toHaveBeenCalled();

            rerenderWith({ active: true, netuid: 10 });
            await waitFor(() =>
                expect(pageClient).toHaveBeenCalledWith(expect.objectContaining({ netuid: 10 }))
            );
            expect(summaryClient).toHaveBeenCalledWith(expect.objectContaining({ netuid: 10 }));
        });

        it('does not read the next page ahead when the page lands after the tab was hidden', async () => {
            let landPage: (page: SubnetHoldersPage) => void = () => {};
            pageClient.mockImplementation(
                () => new Promise<SubnetHoldersPage>(resolve => (landPage = resolve))
            );
            const { rerenderWith } = renderTable({ active: true });
            await waitFor(() => expect(pageClient).toHaveBeenCalledTimes(1));

            rerenderWith({ active: false });
            await act(async () => landPage(pageOf([holder('5PAGE1holder', 10, 1)], 250, 1)));
            // The page has landed and rendered, and has a next page to read ahead.
            await screen.findByRole('link', { name: '5PAGE1...' });
            await act(async () => {
                await Promise.resolve();
            });

            expect(pageClient).toHaveBeenCalledTimes(1);
        });
    });

    describe('server-rendered opening view', () => {
        const opened = (
            page = pageOf([largest, middle]),
            summary = summaryOf(),
            readAt = Date.now()
        ) => Promise.resolve({ status: 'ready' as const, data: { page, summary, readAt } });

        it('shows the page and summary read on the server without asking again', async () => {
            await renderOpening({ opening: opened() });

            expect(await screen.findByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();
            expect(screen.getByText('unique hodlers').previousElementSibling).toHaveTextContent(
                '3'
            );
            await act(async () => {
                await Promise.resolve();
            });
            expect(pageClient).not.toHaveBeenCalled();
            expect(summaryClient).not.toHaveBeenCalled();
        });

        it('shows a server read that is already old at once, and reads again', async () => {
            // Read on the server five minutes ago: fine to show, not fresh enough to keep.
            const refreshed = pageOf([holder('5NEWERholder', 70, 1)]);
            let finishRead: (page: SubnetHoldersPage) => void = () => {};
            pageClient.mockImplementation(
                () => new Promise<SubnetHoldersPage>(resolve => (finishRead = resolve))
            );
            await renderOpening({
                opening: opened(pageOf([largest]), summaryOf(), Date.now() - 5 * 60_000),
            });

            expect(screen.getByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();
            expect(pageClient).toHaveBeenCalledTimes(1);
            expect(summaryClient).toHaveBeenCalledTimes(1);

            await act(async () => finishRead(refreshed));
            expect(await screen.findByRole('link', { name: '5NEWER...' })).toBeInTheDocument();
            expect(screen.queryByRole('link', { name: '5AAAA1...' })).not.toBeInTheDocument();
            expect(pageClient).toHaveBeenCalledTimes(1);
            expect(summaryClient).toHaveBeenCalledTimes(1);
        });

        it('dates the seeded data by when the server read it, and never in the future', async () => {
            const readAt = Date.now() - 20_000;
            const { client } = await renderOpening({
                opening: opened(pageOf([largest]), summaryOf(), readAt),
            });
            const pageState = () =>
                client.getQueryCache().find({ queryKey: ['subnet-holders', 'page'], exact: false })
                    ?.state;
            expect(pageState()?.dataUpdatedAt).toBe(readAt);
            expect(pageClient).not.toHaveBeenCalled();
        });

        it('does not trust a read date later than now', async () => {
            const { client } = await renderOpening({
                opening: opened(pageOf([largest]), summaryOf(), Date.now() + 60 * 60_000),
            });

            const state = client
                .getQueryCache()
                .find({ queryKey: ['subnet-holders', 'page'], exact: false })?.state;
            expect(state?.dataUpdatedAt).toBeLessThanOrEqual(Date.now());
        });

        it('waits for the server read inside the tab, not the whole page', async () => {
            let finish: (read: Awaited<ReturnType<typeof opened>>) => void = () => {};
            await renderOpening({ opening: new Promise(resolve => (finish = resolve)) });

            expect(screen.getByText('opening-fallback')).toBeInTheDocument();

            await act(async () => finish(await opened()));
            expect(await screen.findByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();
            expect(pageClient).not.toHaveBeenCalled();
        });

        it('asks for itself when the server read failed', async () => {
            await renderOpening({
                opening: Promise.resolve({
                    status: 'error' as const,
                    message: 'Something went wrong.',
                }),
            });

            expect(await screen.findByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();
            expect(pageClient).toHaveBeenCalledTimes(1);
            expect(summaryClient).toHaveBeenCalledTimes(1);
        });

        it('reads normally when the server had nothing for this tab', async () => {
            await renderOpening({
                opening: Promise.resolve({ status: 'ready' as const, data: null }),
            });

            expect(await screen.findByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();
            expect(pageClient).toHaveBeenCalledTimes(1);
        });

        it('does not seed another subnet with the opening read', async () => {
            // The read was for subnet 3; the tab now belongs to subnet 9.
            const otherSubnet = summaryOf({ netuid: 3, holder_count: 77 });
            await renderOpening({
                opening: opened(pageOf([holder('5OTHERholder', 1, 1)]), otherSubnet),
            });

            expect(await screen.findByRole('link', { name: '5AAAA1...' })).toBeInTheDocument();
            expect(screen.queryByRole('link', { name: '5OTHER...' })).not.toBeInTheDocument();
            expect(screen.getByText('unique hodlers').previousElementSibling).toHaveTextContent(
                '3'
            );
            expect(pageClient).toHaveBeenCalledTimes(1);
        });

        it('does not seed a different sort with the opening page', async () => {
            pageClient.mockResolvedValue(pageOf([holder('5SORTEholder', 1, 9)]));
            await renderOpening({ opening: opened(pageOf([largest])) });
            await screen.findByRole('link', { name: '5AAAA1...' });

            fireEvent.click(screen.getByText('rPNL'));

            await screen.findByRole('link', { name: '5SORTE...' });
            expect(pageClient).toHaveBeenCalledWith(
                expect.objectContaining({ orderBy: 'realized_pnl_tao' })
            );
        });

        it('does not seed the zero-balance view with the opening summary', async () => {
            summaryClient.mockResolvedValue(summaryOf({ holder_count: 9 }));
            await renderOpening({ opening: opened() });
            await screen.findByRole('link', { name: '5AAAA1...' });

            fireEvent.click(screen.getByRole('button', { name: 'Toggle zero values' }));

            await waitFor(() =>
                expect(summaryClient).toHaveBeenCalledWith(
                    expect.objectContaining({ minAlphaStake: 0 })
                )
            );
        });
    });
});
