import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Tabs } from '@/components/ui/tabs';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import { SubnetTabsContent } from '../SubnetTabsContent';
import { SubnetSidebar } from '../SubnetSidebar';

vi.mock('@/components/about/SubnetAbout', () => ({
    default: () => <div>about-panel</div>,
}));

vi.mock('@/components/overview/SubnetConvictionSection', () => ({
    SubnetConvictionSection: () => <div>conviction-panel</div>,
}));

vi.mock('@/components/social/SubnetSocial', () => ({
    SubnetSocial: () => <div>social-panel</div>,
}));

vi.mock('@/components/SubnetSwap', () => ({
    default: () => <div>swap-panel</div>,
}));

vi.mock('@/components/SubnetTWAP', () => ({
    default: () => <div>twap-panel</div>,
}));

vi.mock('@/components/SubnetInfo', () => ({
    default: () => <div>info-panel</div>,
}));

vi.mock('@/components/OrdersTable', () => ({
    OrdersTable: () => <div>orders-panel</div>,
}));

const contentProps = {
    subnetInfo: undefined,
    socialDigests: [],
    socialDigestsLoading: false,
    socialDigestsLoaded: false,
    socialDigestsError: null,
    socialPosts: [],
    socialPostsLoading: false,
    socialPostsLoaded: false,
    socialPostsError: null,
    holdersData: [],
    holdersLoading: false,
    registrationCost: 0,
    transactionsData: [],
    transactionsLoading: false,
    chartData: [],
    volumeLoading: false,
    alphaValuationData: [],
    valuationLoading: false,
    appliedMetagraphTimestamp: undefined,
    subnetInfo_: undefined,
    isMobile: false,
    showInUSD: false,
    dataError: null,
    midnightTicks: [],
};

describe('visited subnet tabs stay mounted', () => {
    it('keeps the about panel mounted after leaving it', () => {
        const { rerender } = render(
            <Tabs value="about">
                <SubnetTabsContent activeTab="about" tabsReady {...contentProps} />
            </Tabs>
        );

        expect(screen.getByText('about-panel')).toBeInTheDocument();

        rerender(
            <Tabs value="social">
                <SubnetTabsContent activeTab="social" tabsReady {...contentProps} />
            </Tabs>
        );

        expect(screen.getByText('about-panel')).toBeInTheDocument();
        expect(screen.getByText('social-panel')).toBeInTheDocument();
    });

    it('does not keep a tab that was only shown before the saved tab was known', () => {
        const { rerender } = render(
            <Tabs value="about">
                <SubnetTabsContent activeTab="about" tabsReady={false} {...contentProps} />
            </Tabs>
        );

        rerender(
            <Tabs value="social">
                <SubnetTabsContent activeTab="social" tabsReady {...contentProps} />
            </Tabs>
        );

        expect(screen.queryByText('about-panel')).not.toBeInTheDocument();
        expect(screen.getByText('social-panel')).toBeInTheDocument();
    });

    it('keeps the swap panel mounted and does not mount a sidebar tab until it is opened', () => {
        const subnet = { ...defaultSubnetScreenerItem(), netuid: 1 };
        const sidebarProps = {
            subnetInfo: subnet,
            tabsReady: true,
            onTabChange: () => {},
            isMobile: false,
            alphaApyData: [],
            registrationCost: 0,
            holdersData: [],
            isLoading: false,
            width: '320px',
        };

        const { rerender } = render(<SubnetSidebar activeTab="swap" {...sidebarProps} />);

        expect(screen.getByText('swap-panel')).toBeInTheDocument();
        expect(screen.queryByText('orders-panel')).not.toBeInTheDocument();
        expect(screen.queryByText('twap-panel')).not.toBeInTheDocument();

        rerender(<SubnetSidebar activeTab="orders" {...sidebarProps} />);

        expect(screen.getByText('swap-panel')).toBeInTheDocument();
        expect(screen.getByText('orders-panel')).toBeInTheDocument();
        expect(screen.queryByText('twap-panel')).not.toBeInTheDocument();
    });

    it('does not keep the default swap panel when the saved sidebar tab is something else', () => {
        const subnet = { ...defaultSubnetScreenerItem(), netuid: 1 };
        const sidebarProps = {
            subnetInfo: subnet,
            onTabChange: () => {},
            isMobile: false,
            alphaApyData: [],
            registrationCost: 0,
            holdersData: [],
            isLoading: false,
            width: '320px',
        };

        const { rerender } = render(
            <SubnetSidebar activeTab="swap" tabsReady={false} {...sidebarProps} />
        );

        rerender(<SubnetSidebar activeTab="orders" tabsReady {...sidebarProps} />);

        expect(screen.queryByText('swap-panel')).not.toBeInTheDocument();
        expect(screen.getByText('orders-panel')).toBeInTheDocument();
    });
});
