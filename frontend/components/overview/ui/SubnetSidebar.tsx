import { memo, useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { FiChevronDown, FiShuffle, FiTrendingUp } from 'react-icons/fi';
import SubnetSwap from '@/components/SubnetSwap';
import SubnetTWAP from '@/components/SubnetTWAP';
import SubnetInfo from '@/components/SubnetInfo';
import { OrdersTable } from '@/components/OrdersTable';
import type { SubnetScreenerItem, SubnetIdentityChange, SubnetRead } from '@/types';
import { EMPTY_IDENTITY_CHANGES } from '@/lib/subnet-decorative';

interface SubnetSidebarProps {
    subnetInfo?: SubnetScreenerItem;
    activeTab: string; // 'swap' | 'TWAP' | 'orders' | 'info'
    // False while the saved tab and the URL tab are still being applied.
    tabsReady: boolean;
    onTabChange: (tab: string) => void;
    isMobile: boolean;
    alphaApyData: any[];
    registrationCost: number;
    identityChanges?: Promise<SubnetRead<SubnetIdentityChange[]>>;
    isLoading: boolean;
    width: string; // from split ratio
}

function SubnetSidebarInner({
    subnetInfo,
    activeTab,
    tabsReady,
    onTabChange,
    isMobile,
    alphaApyData,
    registrationCost,
    identityChanges = EMPTY_IDENTITY_CHANGES,
    isLoading,
    width,
}: SubnetSidebarProps) {
    const [popoverOpen, setPopoverOpen] = useState(false);
    // Same as the main tabs: mount a panel the first time it is opened, once
    // the saved tab is known, then forceMount so Radix leaves it mounted.
    // The active panel is rendered immediately, so a change does not wait for this.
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

    return (
        <div
            className="h-full w-full overflow-y-auto"
            style={{
                width: isMobile ? '100%' : width,
            }}
        >
            <Tabs value={activeTab} onValueChange={onTabChange} className="flex h-full flex-col">
                <TabsList className="mb-2 flex w-full p-0">
                    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
                        <PopoverTrigger asChild>
                            <Button
                                type="button"
                                variant={
                                    activeTab === 'swap' ||
                                    activeTab === 'TWAP' ||
                                    activeTab === 'limit'
                                        ? 'default'
                                        : 'outline'
                                }
                                className={cn(
                                    'border-border flex h-10 flex-1 items-center justify-center rounded-none rounded-l-md border border-r-0 font-semibold transition-colors',
                                    activeTab === 'swap' ||
                                        activeTab === 'TWAP' ||
                                        activeTab === 'limit'
                                        ? 'bg-background text-foreground shadow-sm'
                                        : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                                    'group relative'
                                )}
                                tabIndex={0}
                                aria-haspopup="listbox"
                                aria-expanded={popoverOpen}
                                onFocus={() => setPopoverOpen(true)}
                                onBlur={() => setPopoverOpen(false)}
                            >
                                Trade
                                <FiChevronDown className="ml-2 h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent
                            align="start"
                            className="border-border/50 w-56 bg-[#0c101c] p-1.5 shadow-xl"
                            sideOffset={4}
                        >
                            <div
                                role="listbox"
                                aria-label="Trade Options"
                                className="flex flex-col gap-0.5"
                            >
                                <button
                                    type="button"
                                    className={cn(
                                        'flex w-full items-center gap-3 rounded-md px-4 py-2.5 text-left text-sm font-medium transition-all outline-none',
                                        activeTab === 'swap'
                                            ? 'bg-primary/10 text-primary'
                                            : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                                    )}
                                    onClick={() => {
                                        onTabChange('swap');
                                        setPopoverOpen(false);
                                    }}
                                    role="option"
                                    aria-selected={activeTab === 'swap'}
                                >
                                    <FiShuffle className="size-4 shrink-0" />
                                    <span>Swap</span>
                                </button>
                                <button
                                    type="button"
                                    className={cn(
                                        'flex w-full items-center gap-3 rounded-md px-4 py-2.5 text-left text-sm font-medium transition-all outline-none',
                                        activeTab === 'TWAP'
                                            ? 'bg-primary/10 text-primary'
                                            : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                                    )}
                                    onClick={() => {
                                        onTabChange('TWAP');
                                        setPopoverOpen(false);
                                    }}
                                    role="option"
                                    aria-selected={activeTab === 'TWAP'}
                                >
                                    <FiTrendingUp className="size-4 shrink-0" />
                                    <span>TWAP</span>
                                </button>
                            </div>
                        </PopoverContent>
                    </Popover>
                    <TabsTrigger
                        value="orders"
                        className={cn(
                            'border-border h-10 flex-1 rounded-none rounded-r-md border border-l-0 font-semibold transition-colors',
                            'data-[state=active]:bg-background data-[state=active]:text-foreground',
                            'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                            activeTab === 'orders' && 'bg-background text-foreground shadow-sm'
                        )}
                    >
                        Orders
                    </TabsTrigger>
                    {/* Mobile: Add Info tab */}
                    {isMobile && (
                        <TabsTrigger
                            value="info"
                            className={cn(
                                'border-border h-10 flex-1 rounded-md border font-semibold transition-colors',
                                'data-[state=active]:bg-background data-[state=active]:text-foreground',
                                'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                                activeTab === 'info' && 'bg-background text-foreground shadow-sm'
                            )}
                        >
                            Info
                        </TabsTrigger>
                    )}
                </TabsList>

                {showTab('orders') && (
                    <TabsContent
                        value="orders"
                        forceMount
                        style={{ display: activeTab === 'orders' ? 'flex' : 'none' }}
                        className="flex-1 overflow-hidden data-[state=active]:flex"
                    >
                        <OrdersTable
                            isLoading={isLoading}
                            isMobile={isMobile}
                            active={activeTab === 'orders'}
                        />
                    </TabsContent>
                )}

                {showTab('swap') && (
                    <TabsContent
                        value="swap"
                        forceMount
                        style={{ display: activeTab === 'swap' ? 'flex' : 'none' }}
                        className="flex-1 data-[state=active]:flex"
                    >
                        {subnetInfo && (
                            <SubnetSwap
                                subnetInfo={subnetInfo}
                                initialAlphaApyData={alphaApyData}
                            />
                        )}
                    </TabsContent>
                )}

                {showTab('TWAP') && (
                    <TabsContent
                        value="TWAP"
                        forceMount
                        style={{ display: activeTab === 'TWAP' ? 'flex' : 'none' }}
                        className="flex-1 data-[state=active]:flex"
                    >
                        {subnetInfo && (
                            <SubnetTWAP
                                subnetInfo={subnetInfo}
                                initialAlphaApyData={alphaApyData}
                                active={activeTab === 'TWAP'}
                            />
                        )}
                    </TabsContent>
                )}

                {/* Mobile: Info tab content */}
                {isMobile && showTab('info') && (
                    <TabsContent
                        value="info"
                        forceMount
                        style={{ display: activeTab === 'info' ? 'flex' : 'none' }}
                        className="flex-1 overflow-hidden data-[state=active]:flex"
                    >
                        {subnetInfo && (
                            <SubnetInfo
                                subnetInfo={subnetInfo}
                                registration_cost={registrationCost}
                                identityChanges={identityChanges}
                            />
                        )}
                    </TabsContent>
                )}
            </Tabs>
        </div>
    );
}

export const SubnetSidebar = memo(SubnetSidebarInner, (prev, next) => {
    return (
        prev.subnetInfo?.netuid === next.subnetInfo?.netuid &&
        prev.activeTab === next.activeTab &&
        prev.tabsReady === next.tabsReady &&
        prev.isMobile === next.isMobile &&
        prev.alphaApyData === next.alphaApyData &&
        prev.registrationCost === next.registrationCost &&
        prev.identityChanges === next.identityChanges &&
        prev.isLoading === next.isLoading &&
        prev.width === next.width
    );
});
