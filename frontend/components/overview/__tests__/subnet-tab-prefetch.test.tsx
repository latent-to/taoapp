import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TransactionDisplayProvider } from '@/context/transaction-display-context';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import SubnetOverview from '@/components/overview/SubnetOverview';

vi.mock('@/components/SubnetSwap', () => ({ default: () => <div>swap-panel</div> }));
vi.mock('@/context/subnet-context', async importOriginal => ({
    ...(await importOriginal<typeof import('@/context/subnet-context')>()),
    useSubnetContext: () => ({ subnetScreenerItems: [] }),
}));
vi.mock('@/context/wallet-context', () => ({
    useWallet: () => ({ isConnected: false, selectedAccount: null }),
}));
vi.mock('@/hooks/useTaoMetricsQuery', () => ({
    useTaoMetricsQuery: () => ({ data: undefined }),
}));
vi.mock('@/hooks/use-owner-payload', () => ({
    useOwnerPayload: () => ({ payload: null, additional: '', settled: true }),
}));
vi.mock('@/hooks/use-subtensor-api', () => ({
    useSubtensorApi: () => ({ api: null, isConnected: false }),
}));
vi.mock('@/hooks/subtensor', () => ({
    useSubnetConviction: () => ({ data: undefined, isLoading: false }),
    useLockRates: () => ({ data: undefined }),
}));
// Focusing a tab also opens it (Radix activates a focused tab), so the real Holders and
// Transactions tabs mount in these tests. They read nothing and draw nothing here.
vi.stubGlobal(
    'ResizeObserver',
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
);
vi.mock('recharts', () => ({
    ResponsiveContainer: () => null,
    PieChart: () => null,
    Pie: () => null,
    Cell: () => null,
    Tooltip: () => null,
}));
vi.mock('@/lib/explorer-client', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/explorer-client')>()),
    fetchSubnetHoldersPageClient: () => new Promise(() => {}),
    fetchSubnetHoldersSummaryClient: () => new Promise(() => {}),
}));

const prefetchTransactions = vi.fn();
vi.mock('@/components/overview/hooks/useSubnetDataFetching', () => ({
    useSubnetDataFetching: () => ({
        chartData: [],
        alphaApyData: [],
        alphaValuationData: [],
        transactionsData: [],
        socialDigests: [],
        socialPosts: [],
        registrationCost: 0,
        subnetInfo_: undefined,
        volumeLoading: false,
        valuationLoading: false,
        transactionsLoading: false,
        socialDigestsLoading: false,
        socialPostsLoading: false,
        socialDigestsLoaded: false,
        socialPostsLoaded: false,
        dataError: null,
        socialDigestsError: null,
        socialPostsError: null,
        fetchData: vi.fn(),
        prefetchTransactions,
    }),
}));
vi.mock('@/components/overview/hooks/useSubnetTradingView', () => ({
    useSubnetTradingView: () => ({ shouldRenderTradingView: false, defaultWidgetProps: {} }),
}));
vi.mock('@/components/overview/hooks/useSubnetLayout', () => ({
    useSubnetLayout: () => ({
        isMobile: true,
        handleRightMouseDown: () => {},
        containerRef: { current: null },
        scrollRef: { current: 0 },
    }),
}));
vi.mock('@polkadot/react-identicon', () => ({ Identicon: () => null }));
vi.mock('@/components/ui/address-name-tag', async importOriginal => ({
    ...(await importOriginal<typeof import('@/components/ui/address-name-tag')>()),
    useAddressLabel: () => ({ data: null, isError: false }),
}));

vi.mock('@/hooks/useSubnetHolders', async importOriginal => ({
    ...(await importOriginal<typeof import('@/hooks/useSubnetHolders')>()),
    prefetchSubnetHolders: vi.fn(),
}));
import { prefetchSubnetHolders } from '@/hooks/useSubnetHolders';

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('subnet-active-tab-v0', JSON.stringify('about'));
    localStorage.setItem('subnet-sidebar-tab-v0', JSON.stringify('info'));
    window.scrollTo = () => {};
});

function renderOverview(netuid: number) {
    const subnet = { ...defaultSubnetScreenerItem(), netuid, subnet_name: 'Vanta' };
    const client = new QueryClient();
    render(
        <QueryClientProvider client={client}>
            <TooltipProvider>
                <TransactionDisplayProvider>
                    <SubnetOverview subnetInfo={subnet} initialStartDate="2026-01-01 00:00" />
                </TransactionDisplayProvider>
            </TooltipProvider>
        </QueryClientProvider>
    );
    return client;
}

describe('subnet tab prefetch', () => {
    it('reads the holders when the pointer reaches the tab, with the page query client', async () => {
        const client = renderOverview(8);

        fireEvent.pointerEnter(await screen.findByRole('tab', { name: 'Holders' }));

        expect(prefetchSubnetHolders).toHaveBeenCalledWith(client, 8);
        expect(prefetchTransactions).not.toHaveBeenCalled();
    });

    it('reads the holders when the tab takes keyboard focus', async () => {
        const client = renderOverview(8);

        fireEvent.focus(await screen.findByRole('tab', { name: 'Holders' }));

        expect(prefetchSubnetHolders).toHaveBeenCalledWith(client, 8);
    });

    it('reads the transactions when the pointer reaches that tab', async () => {
        renderOverview(8);

        fireEvent.pointerEnter(await screen.findByRole('tab', { name: 'Transactions' }));

        expect(prefetchTransactions).toHaveBeenCalledTimes(1);
        expect(prefetchSubnetHolders).not.toHaveBeenCalled();
    });

    it('reads nothing for tabs that load on the page', async () => {
        renderOverview(8);

        fireEvent.pointerEnter(await screen.findByRole('tab', { name: 'Volume' }));

        expect(prefetchSubnetHolders).not.toHaveBeenCalled();
        expect(prefetchTransactions).not.toHaveBeenCalled();
    });
});
