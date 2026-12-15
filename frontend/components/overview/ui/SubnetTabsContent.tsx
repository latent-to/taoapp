import { memo, Suspense, useMemo, useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { TabsContent } from '@/components/ui/tabs';
import { NetTradingVolume } from '@/components/charts/NetTradingVolume';
import { TradingVolume } from '@/components/charts/TradingVolume';
import { TotalSubnetTradingVolume } from '@/components/charts/TotalSubnetTradingVolume';
import { AlphaValuationChart } from '@/components/charts/AlphaValuationChart';
import SubnetAbout from '@/components/about/SubnetAbout';
import { SubnetConvictionSection } from '@/components/overview/SubnetConvictionSection';
import { SubnetSocial } from '@/components/social/SubnetSocial';
import SubnetHyperparams from '@/components/SubnetHyperparams';
import SubnetHoldersTable from '@/components/SubnetHolders';

const TabSkeleton = () => (
    <div className="bg-surface flex min-h-[300px] w-full animate-pulse items-center justify-center rounded-lg">
        <FiLoader className="size-icon-xl text-muted-foreground animate-spin" />
    </div>
);

const SubnetMetagraphs = dynamic(() => import('@/components/overview/SubnetMetagraphs'), {
    loading: TabSkeleton,
});

const SubnetLiquidity = dynamic(
    () =>
        import('@/components/liquidity/SubnetLiquidity').then(m => ({
            default: m.SubnetLiquidity,
        })),
    { loading: TabSkeleton }
);

const SubnetTransactionsTable = dynamic(
    () =>
        import('@/components/charts/SubnetTransactionsTable').then(m => ({
            default: m.SubnetTransactionsTable,
        })),
    { loading: TabSkeleton }
);
import { EMPTY_IDENTITY_CHANGES, EMPTY_SUBNET_ABOUT } from '@/lib/subnet-decorative';
import type { SubnetHoldersOpening } from '@/lib/subnet-holders';
import type {
    SubnetScreenerItem,
    SubnetAboutContent,
    SubnetIdentityChange,
    SubnetRead,
    SocialDigest,
    XPost,
    ChartDataPoint,
    SubnetInfo as SubnetInfoType,
} from '@/types';
import { FiLoader } from 'react-icons/fi';

interface SubnetTabsContentProps {
    activeTab: string;
    // False while the saved tab and the URL tab are still being applied.
    tabsReady: boolean;
    subnetInfo?: SubnetScreenerItem;
    socialDigests: SocialDigest[];
    socialDigestsLoading: boolean;
    socialDigestsLoaded: boolean;
    socialDigestsError: unknown;
    socialPosts: XPost[];
    socialPostsLoading: boolean;
    socialPostsLoaded: boolean;
    socialPostsError: unknown;
    aboutContent?: Promise<SubnetRead<SubnetAboutContent | null>>;
    holdersOpening?: Promise<SubnetRead<SubnetHoldersOpening | null>>;
    identityChanges?: Promise<SubnetRead<SubnetIdentityChange[]>>;
    registrationCost: number;
    transactionsData: any[];
    transactionsLoading: boolean;
    chartData: ChartDataPoint[];
    volumeLoading: boolean;
    alphaValuationData: any[];
    valuationLoading: boolean;
    appliedMetagraphTimestamp?: string;
    subnetInfo_: SubnetInfoType | undefined;
    isMobile: boolean;
    showInUSD: boolean;
    dataError: any;
    midnightTicks: string[];
}

// Chart loader component
const ChartLoader = () => (
    <div className="bg-surface flex h-[250px] w-full animate-pulse items-center justify-center rounded-lg">
        <FiLoader className="size-icon-xl text-muted-foreground animate-spin" />
    </div>
);

function SubnetTabsContentInner({
    activeTab,
    tabsReady,
    subnetInfo,
    socialDigests,
    socialDigestsLoading,
    socialDigestsLoaded,
    socialDigestsError,
    socialPosts,
    socialPostsLoading,
    socialPostsLoaded,
    socialPostsError,
    aboutContent = EMPTY_SUBNET_ABOUT,
    holdersOpening,
    identityChanges = EMPTY_IDENTITY_CHANGES,
    registrationCost,
    transactionsData,
    transactionsLoading,
    chartData,
    volumeLoading,
    alphaValuationData,
    valuationLoading,
    appliedMetagraphTimestamp,
    subnetInfo_,
    isMobile,
    showInUSD,
    dataError,
    midnightTicks,
}: SubnetTabsContentProps) {
    // Mount a tab the first time it is opened, once the saved tab is known.
    // forceMount keeps it mounted after that: Radix otherwise unmounts inactive
    // TabsContent, and display:none never gets a chance to preserve it.
    // The active tab is rendered immediately, so a change does not wait for this.
    const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => new Set());
    useEffect(() => {
        if (!tabsReady) return;
        setVisitedTabs(prev => {
            if (prev.has(activeTab)) return prev;
            const next = new Set(prev);
            next.add(activeTab);
            return next;
        });
    }, [activeTab, tabsReady]);
    const showTab = (tab: string) => activeTab === tab || visitedTabs.has(tab);

    // Memoize midnight ticks calculation
    const memoizedMidnightTicks = useMemo(() => midnightTicks, [midnightTicks]);

    return (
        <>
            {showTab('about') && (
                <TabsContent
                    value="about"
                    forceMount
                    style={{ display: activeTab === 'about' ? 'block' : 'none' }}
                >
                    <SubnetAbout
                        subnetInfo={subnetInfo}
                        aboutContent={aboutContent}
                        identityChanges={identityChanges}
                        initialRegistrationCost={registrationCost}
                    />
                    <SubnetConvictionSection subnetInfo={subnetInfo} />
                </TabsContent>
            )}

            {showTab('social') && (
                <TabsContent
                    value="social"
                    forceMount
                    style={{ display: activeTab === 'social' ? 'block' : 'none' }}
                >
                    <SubnetSocial
                        digests={socialDigests}
                        digestsLoading={socialDigestsLoading}
                        digestsLoaded={socialDigestsLoaded}
                        digestsError={socialDigestsError}
                        posts={socialPosts}
                        postsLoading={socialPostsLoading}
                        postsLoaded={socialPostsLoaded}
                        postsError={socialPostsError}
                    />
                </TabsContent>
            )}

            {showTab('hyperparams') && (
                <TabsContent
                    value="hyperparams"
                    forceMount
                    style={{ display: activeTab === 'hyperparams' ? 'block' : 'none' }}
                >
                    <SubnetHyperparams subnetInfo={subnetInfo} />
                </TabsContent>
            )}

            {showTab('liquidity') && (
                <TabsContent
                    value="liquidity"
                    forceMount
                    style={{ display: activeTab === 'liquidity' ? 'block' : 'none' }}
                >
                    <SubnetLiquidity netuid={subnetInfo?.netuid ?? 0} isMobile={isMobile} />
                </TabsContent>
            )}

            {showTab('valuation') && (
                <TabsContent
                    value="valuation"
                    forceMount
                    style={{ display: activeTab === 'valuation' ? 'block' : 'none' }}
                >
                    {valuationLoading ? (
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 lg:grid-cols-3">
                            <ChartLoader />
                            <ChartLoader />
                            <ChartLoader />
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 lg:grid-cols-3">
                            <div className="w-full">
                                <AlphaValuationChart
                                    chartData={alphaValuationData}
                                    loading={valuationLoading}
                                    error={dataError}
                                    title={showInUSD ? 'Alpha Price ($)' : 'Alpha Price (TAO)'}
                                    dataKey={showInUSD ? 'alpha_price_usd' : 'alpha_price'}
                                />
                            </div>
                            <div className="w-full">
                                <AlphaValuationChart
                                    chartData={alphaValuationData}
                                    loading={valuationLoading}
                                    error={dataError}
                                    title={
                                        showInUSD
                                            ? 'Alpha Market Cap ($)'
                                            : 'Alpha Market Cap (TAO)'
                                    }
                                    dataKey={showInUSD ? 'alpha_mc_usd' : 'alpha_mc'}
                                />
                            </div>
                            <div className="w-full">
                                <AlphaValuationChart
                                    chartData={alphaValuationData}
                                    loading={valuationLoading}
                                    error={dataError}
                                    title={showInUSD ? 'Alpha FDV ($)' : 'Alpha FDV (TAO)'}
                                    dataKey={showInUSD ? 'alpha_fdv_usd' : 'alpha_fdv'}
                                />
                            </div>
                        </div>
                    )}
                </TabsContent>
            )}

            {showTab('metagraph') && (
                <TabsContent
                    value="metagraph"
                    forceMount
                    style={{ display: activeTab === 'metagraph' ? 'block' : 'none' }}
                >
                    <SubnetMetagraphs
                        isMobile={isMobile}
                        netuid={subnetInfo?.netuid ?? 0}
                        timestamp={appliedMetagraphTimestamp}
                        subnetInfo={subnetInfo_}
                    />
                </TabsContent>
            )}

            {showTab('holders') && (
                <TabsContent
                    value="holders"
                    forceMount
                    style={{ display: activeTab === 'holders' ? 'block' : 'none' }}
                >
                    <Suspense fallback={<TabSkeleton />}>
                        <SubnetHoldersTable
                            netuid={subnetInfo?.netuid}
                            isMobile={isMobile}
                            ownerColdkey={subnetInfo?.owner_coldkey ?? ''}
                            active={activeTab === 'holders'}
                            opening={holdersOpening}
                        />
                    </Suspense>
                </TabsContent>
            )}

            {showTab('transactions') && (
                <TabsContent
                    value="transactions"
                    forceMount
                    style={{ display: activeTab === 'transactions' ? 'block' : 'none' }}
                >
                    <SubnetTransactionsTable
                        transactionsData={transactionsData}
                        isLoading={transactionsLoading}
                        isMobile={isMobile}
                        netuid={subnetInfo?.netuid}
                        active={activeTab === 'transactions'}
                    />
                </TabsContent>
            )}

            {showTab('volume') && (
                <TabsContent
                    value="volume"
                    forceMount
                    style={{ display: activeTab === 'volume' ? 'block' : 'none' }}
                >
                    {volumeLoading ? (
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 lg:grid-cols-3">
                            <ChartLoader />
                            <ChartLoader />
                            <ChartLoader />
                            {subnetInfo && subnetInfo?.netuid !== 0 && (
                                <>
                                    <ChartLoader />
                                    <ChartLoader />
                                    <ChartLoader />
                                </>
                            )}
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 lg:grid-cols-3">
                            <div className="w-full">
                                <TotalSubnetTradingVolume
                                    chartData={chartData}
                                    customTicks={memoizedMidnightTicks}
                                    loading={volumeLoading}
                                    error={dataError}
                                    title="Total Trading Volume (TAO)"
                                />
                            </div>
                            <div className="w-full">
                                <TradingVolume
                                    chartData={chartData}
                                    loading={volumeLoading}
                                    error={dataError}
                                    title="Trading Volume (TAO)"
                                />
                            </div>
                            <div className="w-full">
                                <NetTradingVolume
                                    chartData={chartData}
                                    loading={volumeLoading}
                                    error={dataError}
                                    dataKey="net_volume_tao"
                                    title="Net Trading Volume (TAO)"
                                />
                            </div>
                            {subnetInfo && subnetInfo?.netuid !== 0 && (
                                <>
                                    <div className="w-full">
                                        <TotalSubnetTradingVolume
                                            chartData={chartData}
                                            customTicks={memoizedMidnightTicks}
                                            loading={volumeLoading}
                                            error={dataError}
                                            title="Total Trading Volume (Alpha)"
                                        />
                                    </div>
                                    <div className="w-full">
                                        <TradingVolume
                                            chartData={chartData}
                                            loading={volumeLoading}
                                            error={dataError}
                                            title="Trading Volume (Alpha)"
                                        />
                                    </div>
                                    <div className="w-full">
                                        <NetTradingVolume
                                            chartData={chartData}
                                            loading={volumeLoading}
                                            error={dataError}
                                            dataKey="net_volume_alpha"
                                            title="Net Trading Volume (Alpha)"
                                        />
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </TabsContent>
            )}
        </>
    );
}

export const SubnetTabsContent = memo(SubnetTabsContentInner, (prev, next) => {
    return (
        prev.activeTab === next.activeTab &&
        prev.tabsReady === next.tabsReady &&
        prev.subnetInfo?.netuid === next.subnetInfo?.netuid &&
        prev.socialDigests === next.socialDigests &&
        prev.socialDigestsLoading === next.socialDigestsLoading &&
        prev.socialDigestsLoaded === next.socialDigestsLoaded &&
        prev.socialDigestsError === next.socialDigestsError &&
        prev.socialPosts === next.socialPosts &&
        prev.socialPostsLoading === next.socialPostsLoading &&
        prev.socialPostsLoaded === next.socialPostsLoaded &&
        prev.socialPostsError === next.socialPostsError &&
        prev.aboutContent === next.aboutContent &&
        prev.holdersOpening === next.holdersOpening &&
        prev.identityChanges === next.identityChanges &&
        prev.registrationCost === next.registrationCost &&
        prev.transactionsData === next.transactionsData &&
        prev.transactionsLoading === next.transactionsLoading &&
        prev.chartData === next.chartData &&
        prev.volumeLoading === next.volumeLoading &&
        prev.alphaValuationData === next.alphaValuationData &&
        prev.valuationLoading === next.valuationLoading &&
        prev.appliedMetagraphTimestamp === next.appliedMetagraphTimestamp &&
        prev.subnetInfo_ === next.subnetInfo_ &&
        prev.isMobile === next.isMobile &&
        prev.showInUSD === next.showInUSD &&
        prev.dataError === next.dataError &&
        prev.midnightTicks === next.midnightTicks
    );
});
