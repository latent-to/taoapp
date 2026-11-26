import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TransactionDisplayProvider } from '@/context/transaction-display-context';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetIdentityChange } from '@/types';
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
        prefetchTransactions: vi.fn(),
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

const history: SubnetIdentityChange[] = [
    {
        block: 7991477,
        netuid: 8,
        sn_name: 'Past Name',
        sn_info: { url: 'https://vanta.example' },
    },
];

beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('subnet-active-tab-v0', JSON.stringify('about'));
    localStorage.setItem('subnet-sidebar-tab-v0', JSON.stringify('info'));
    window.scrollTo = () => {};
});

describe('subnet page identity props', () => {
    it('shows a supplied name history in the about panel and the sidebar', async () => {
        const subnet = { ...defaultSubnetScreenerItem(), netuid: 8, subnet_name: 'Vanta' };
        render(
            <QueryClientProvider client={new QueryClient()}>
                <TooltipProvider>
                    <TransactionDisplayProvider>
                        <SubnetOverview
                            subnetInfo={subnet}
                            initialStartDate="2026-01-01 00:00"
                            aboutContent={Promise.resolve({ status: 'ready', data: null })}
                            identityChanges={Promise.resolve({ status: 'ready', data: history })}
                        />
                    </TransactionDisplayProvider>
                </TooltipProvider>
            </QueryClientProvider>
        );

        await waitFor(() => {
            expect(screen.getAllByRole('link', { name: 'Block #7,991,477' })).toHaveLength(2);
        });
        expect(screen.getAllByText('Past Name')).toHaveLength(2);
    });
});
