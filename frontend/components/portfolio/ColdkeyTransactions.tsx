'use client';

import { useState, useCallback, useEffect } from 'react';
import { FiList } from 'react-icons/fi';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { usePortfolioSelection } from '@/context/portfolio-context';
import { TradesTab } from './tabs/TradesTab';
import { TransfersTab } from './tabs/TransfersTab';
import { StakeTransfersTab } from './tabs/StakeTransfersTab';
import { StakeMovesTab } from './tabs/StakeMovesTab';
import { ExtrinsicsTab } from './tabs/ExtrinsicsTab';
import { TabType } from './shared/utils';
import { PositionsTab } from './tabs/PositionsTab';
import { LocksTab } from './tabs/LocksTab';

export function ColdkeyTransactions({ initialTab = 'positions' }: { initialTab?: TabType }) {
    const { coldkey } = usePortfolioSelection();

    // Shared state - initialize with URL-provided tab
    const [activeTab, setActiveTab] = useState<TabType>(initialTab);

    // Sync state when initialTab changes (e.g., browser back/forward navigation)
    useEffect(() => {
        setActiveTab(initialTab);
    }, [initialTab]);

    // Listen for browser back/forward navigation (popstate)
    useEffect(() => {
        const handlePopState = () => {
            // Parse tab from current URL pathname
            const pathParts = window.location.pathname.split('/');
            // URL structure: /portfolio/[coldkey]/[tab?]
            const tabFromUrl = pathParts[3]?.toLowerCase() as TabType | undefined;
            const validTabs: TabType[] = [
                'positions',
                'trades',
                'transfers',
                'internal',
                'external',
                'extrinsics',
                'locks',
            ];

            if (tabFromUrl && validTabs.includes(tabFromUrl)) {
                setActiveTab(tabFromUrl);
            } else {
                setActiveTab('positions');
            }
        };

        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, []);

    // Handle tab change - update state and URL without page reload
    const handleTabChange = useCallback(
        (value: string) => {
            const newTab = value as TabType;
            setActiveTab(newTab);

            // Update the URL without reloading the page; use default path for 'positions' to keep it cleaner
            const newPath =
                newTab === 'positions'
                    ? `/portfolio/${coldkey}`
                    : `/portfolio/${coldkey}/${newTab}`;

            window.history.pushState(null, '', newPath);
        },
        [coldkey]
    );

    return (
        <div className="space-y-3" key={`transactions-${coldkey}`}>
            <div className="flex items-center justify-between">
                <h3 className="flex items-center text-sm font-semibold text-zinc-200">
                    <FiList className="mr-2 text-emerald-400" size={16} />
                    Transactions
                </h3>
            </div>

            <Tabs value={activeTab} onValueChange={handleTabChange}>
                <div className="flex items-center justify-between">
                    <div className="overflow-x-auto">
                        <TabsList className="flex w-max min-w-fit gap-1 rounded-lg border border-zinc-700/50 bg-zinc-800/30 p-1">
                            <TabsTrigger
                                value="positions"
                                className="rounded-md px-3 py-1.5 text-xs whitespace-nowrap data-[state=active]:bg-emerald-500/20 data-[state=active]:text-emerald-300"
                            >
                                Positions
                            </TabsTrigger>
                            <TabsTrigger
                                value="trades"
                                className="rounded-md px-3 py-1.5 text-xs whitespace-nowrap data-[state=active]:bg-emerald-500/20 data-[state=active]:text-emerald-300"
                            >
                                Trades
                            </TabsTrigger>
                            <TabsTrigger
                                value="transfers"
                                className="rounded-md px-3 py-1.5 text-xs whitespace-nowrap data-[state=active]:bg-emerald-500/20 data-[state=active]:text-emerald-300"
                            >
                                Transfers
                            </TabsTrigger>
                            <TabsTrigger
                                value="internal"
                                className="rounded-md px-3 py-1.5 text-xs whitespace-nowrap data-[state=active]:bg-emerald-500/20 data-[state=active]:text-emerald-300"
                            >
                                Internal
                            </TabsTrigger>
                            <TabsTrigger
                                value="external"
                                className="rounded-md px-3 py-1.5 text-xs whitespace-nowrap data-[state=active]:bg-emerald-500/20 data-[state=active]:text-emerald-300"
                            >
                                External
                            </TabsTrigger>
                            <TabsTrigger
                                value="extrinsics"
                                className="rounded-md px-3 py-1.5 text-xs whitespace-nowrap data-[state=active]:bg-emerald-500/20 data-[state=active]:text-emerald-300"
                            >
                                Extrinsics
                            </TabsTrigger>
                            <TabsTrigger
                                value="locks"
                                className="rounded-md px-3 py-1.5 text-xs whitespace-nowrap data-[state=active]:bg-emerald-500/20 data-[state=active]:text-emerald-300"
                            >
                                Locks
                            </TabsTrigger>
                        </TabsList>
                    </div>
                </div>

                <TabsContent value="positions" forceMount hidden={activeTab !== 'positions'}>
                    <PositionsTab />
                </TabsContent>

                <TabsContent value="trades" forceMount hidden={activeTab !== 'trades'}>
                    <TradesTab coldkey={coldkey || ''} />
                </TabsContent>

                <TabsContent value="transfers" forceMount hidden={activeTab !== 'transfers'}>
                    <TransfersTab coldkey={coldkey || ''} />
                </TabsContent>

                <TabsContent value="internal" forceMount hidden={activeTab !== 'internal'}>
                    <StakeMovesTab coldkey={coldkey || ''} />
                </TabsContent>

                <TabsContent value="external" forceMount hidden={activeTab !== 'external'}>
                    <StakeTransfersTab coldkey={coldkey || ''} />
                </TabsContent>

                <TabsContent value="extrinsics" forceMount hidden={activeTab !== 'extrinsics'}>
                    <ExtrinsicsTab coldkey={coldkey || ''} />
                </TabsContent>

                <TabsContent value="locks" forceMount hidden={activeTab !== 'locks'}>
                    <LocksTab />
                </TabsContent>
            </Tabs>
        </div>
    );
}
