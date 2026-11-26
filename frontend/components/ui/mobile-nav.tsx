import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
    FiActivity,
    FiServer,
    FiList,
    FiBriefcase,
    FiLoader,
    FiMessageCircle,
    FiBook,
    FiBarChart,
    FiMonitor,
    FiDollarSign,
    FiHash,
    FiGrid,
    FiCreditCard,
    FiMove,
    FiBell,
    FiGitBranch,
    FiLayers,
    FiShuffle,
    FiUsers,
    FiUserCheck,
    FiPieChart,
    FiTool,
    FiPackage,
} from 'react-icons/fi';
import { RxDiscordLogo } from 'react-icons/rx';
import { useSubnetContext } from '@/context/subnet-context';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/components/ui/dialog';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { SAVANT_ENABLED } from '@/lib/constants';

const NAV_ITEMS = [
    {
        href: '#',
        icon: FiBook,
        label: 'Menu',
    },
    {
        href: '/explorer',
        icon: FiList,
        label: 'Subnets',
    },
    ...(SAVANT_ENABLED
        ? [
              {
                  href: '/assistant',
                  icon: FiMessageCircle,
                  label: 'Assistant',
              },
          ]
        : []),
    {
        href: '/portfolio',
        icon: FiBriefcase,
        label: 'Portfolio',
    },
    {
        href: '/metrics',
        icon: FiActivity,
        label: 'Metrics',
    },
] as const;

const DASHBOARD_ITEMS = [
    {
        href: '/blocks',
        icon: FiLayers,
        label: 'Blocks',
        isExternal: false,
    },
    {
        href: '/baskets',
        icon: FiPackage,
        label: 'Baskets',
        isExternal: false,
    },
    {
        href: '/validators',
        icon: FiUsers,
        label: 'Validators',
        isExternal: false,
    },
    {
        href: '/compare',
        icon: FiGrid,
        label: 'Compare',
        isExternal: false,
    },
    {
        href: '/charts',
        icon: FiMonitor,
        label: 'Charts',
        isExternal: false,
    },
    {
        href: '/map',
        icon: FiGitBranch,
        label: 'Map',
        isExternal: false,
    },
    {
        href: 'https://discord.gg/WJuZU5jbRH',
        icon: RxDiscordLogo,
        label: 'Discord',
        isExternal: true,
    },
] as const;

const MORE_ITEMS = [
    {
        href: '/tokenomics',
        icon: FiPieChart,
        label: 'Halvings',
        isExternal: false,
    },
    {
        href: '/pareto',
        icon: FiBarChart,
        label: 'Pareto',
        isExternal: false,
    },
] as const;

const HOLDER_ITEMS = [
    {
        href: '/transfer-alpha',
        icon: FiMove,
        label: 'Transfer Alpha',
        isExternal: false,
    },
    {
        href: '/bridge',
        icon: FiShuffle,
        label: 'Bridge',
        isExternal: false,
    },
    {
        href: '/alerts',
        icon: FiBell,
        label: 'Alerts',
        isExternal: false,
    },
    {
        href: '/gamma',
        icon: FiPackage,
        label: 'Gamma',
        isExternal: false,
    },
    {
        href: '/wallet',
        icon: FiCreditCard,
        label: 'Wallet',
        isExternal: false,
    },
] as const;

const OPERATOR_ITEMS = [
    {
        href: '/my-validators',
        icon: FiUserCheck,
        label: 'My Validators',
        isExternal: false,
    },
    {
        href: '/subnet-admin',
        icon: FiTool,
        label: 'Subnet Admin',
        isExternal: false,
    },
] as const;

const MENU_SECTIONS = [
    { title: 'Explore', items: DASHBOARD_ITEMS },
    { title: 'Holders', items: HOLDER_ITEMS },
    { title: 'Operators', items: OPERATOR_ITEMS },
    { title: 'More', items: MORE_ITEMS },
] as const;

export function MobileNav() {
    const pathname = usePathname();
    const router = useRouter();
    const [isVisible, setIsVisible] = useState(true);
    const [lastScrollY, setLastScrollY] = useState(0);
    const [showMenu, setShowMenu] = useState(false);
    const { subnetScreenerItems } = useSubnetContext();
    const [activeNavItem, setActiveNavItem] = useState<string | null>(null);
    const [isNavigating, setIsNavigating] = useState(false);
    const [isMounted, setIsMounted] = useState(false);
    const [watchlist, setWatchlist] = useState<Set<number>>(new Set());
    const [sortByPrice, setSortByPrice] = useState(false); // false = netuid, true = price

    useEffect(() => {
        setIsMounted(true);
    }, []);

    // Load watchlist from localStorage
    const loadWatchlist = () => {
        const savedWatchlist = localStorage.getItem('subnet-watchlist-v0');
        if (savedWatchlist) {
            try {
                const parsedWatchlist = JSON.parse(savedWatchlist);
                if (Array.isArray(parsedWatchlist)) {
                    const numericIds = parsedWatchlist.map(id =>
                        typeof id === 'string' ? parseInt(id, 10) : id
                    );
                    setWatchlist(new Set(numericIds));
                } else {
                    setWatchlist(new Set());
                }
            } catch (e) {
                console.error('Failed to parse watchlist from localStorage', e);
                setWatchlist(new Set());
            }
        } else {
            setWatchlist(new Set());
        }
    };

    // Load watchlist on mount and whenever menu is opened
    useEffect(() => {
        if (isMounted) {
            loadWatchlist();
        }
    }, [isMounted]);

    useEffect(() => {
        if (showMenu && isMounted) {
            loadWatchlist();
        }
    }, [showMenu, isMounted]);

    useEffect(() => {
        if (!isMounted) return;

        const handleScroll = () => {
            const currentScrollY = window.scrollY;
            setIsVisible(currentScrollY <= lastScrollY || currentScrollY <= 100);
            setLastScrollY(currentScrollY);
        };

        window.addEventListener('scroll', handleScroll);
        return () => window.removeEventListener('scroll', handleScroll);
    }, [lastScrollY, isMounted]);

    useEffect(() => {
        setIsNavigating(false);
        setActiveNavItem(null);
        setShowMenu(false); // Close menu after navigation completes
    }, [pathname]);

    // Only show subnets that are in the watchlist
    const watchlistSubnets = subnetScreenerItems
        .filter(subnet => watchlist.has(subnet.netuid))
        .sort((a, b) => {
            if (sortByPrice) {
                const priceA = a.price || 0;
                const priceB = b.price || 0;
                return priceB - priceA;
            } else {
                return a.netuid - b.netuid;
            }
        });

    // All subnets sorted
    const allSubnets = subnetScreenerItems
        .filter(subnet => subnet.alpha_in >= 100 || subnet.netuid === 0)
        .sort((a, b) => {
            if (sortByPrice) {
                const priceA = a.price || 0;
                const priceB = b.price || 0;
                return priceB - priceA;
            } else {
                return a.netuid - b.netuid;
            }
        });

    const handleNavigation = (href: string) => {
        if (href !== '#') {
            setIsNavigating(true);
            setActiveNavItem(href);
            router.push(href);
        }
    };

    if (!isMounted || (typeof window !== 'undefined' && window.innerWidth >= 768)) {
        return null;
    }

    return (
        <>
            <div
                className={`bg-background/95 border-border fixed right-0 bottom-0 left-0 z-40 border-t backdrop-blur-sm transition-transform duration-300 md:hidden ${
                    isVisible ? 'translate-y-0' : 'translate-y-full'
                }`}
            >
                <div className="flex justify-around py-2">
                    {NAV_ITEMS.map(item => {
                        const isActive =
                            item.href !== '#' &&
                            (pathname === item.href ||
                                (item.href !== '/explorer' && pathname?.startsWith(item.href)));
                        const isLoading = isNavigating && activeNavItem === item.href;

                        return (
                            <div
                                key={item.href}
                                className={`flex flex-col items-center justify-center rounded-md px-2 py-1 transition-colors ${
                                    isActive
                                        ? 'text-primary'
                                        : 'text-muted-foreground hover:text-primary/80'
                                } ${isLoading ? 'pointer-events-none' : ''}`}
                            >
                                {item.href !== '#' ? (
                                    <Link
                                        href={item.href}
                                        prefetch={false}
                                        onClick={e => {
                                            e.preventDefault();
                                            handleNavigation(item.href);
                                        }}
                                        className="flex flex-col items-center"
                                    >
                                        {isLoading ? (
                                            <FiLoader className="h-5 w-5 animate-spin" />
                                        ) : (
                                            <item.icon className="h-5 w-5" />
                                        )}
                                        <span className="mt-1 text-[10px]">{item.label}</span>
                                    </Link>
                                ) : (
                                    <button
                                        onClick={() => setShowMenu(true)}
                                        className="flex flex-col items-center border-0 bg-transparent p-0"
                                    >
                                        <item.icon className="h-5 w-5" />
                                        <span className="mt-1 text-[10px]">{item.label}</span>
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            <Dialog open={showMenu} onOpenChange={setShowMenu}>
                <DialogContent className="max-h-[85vh] max-w-[90vw] sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Menu</DialogTitle>
                        <DialogDescription className="sr-only">Navigation menu</DialogDescription>
                    </DialogHeader>
                    <div className="max-h-[calc(85vh-5rem)] space-y-4 overflow-y-auto">
                        {/* Watchlist Section */}
                        <div>
                            <div className="mb-3 flex items-center justify-between">
                                <h3 className="text-muted-foreground text-sm font-medium">
                                    Watchlist
                                </h3>
                                <button
                                    onClick={() => setSortByPrice(!sortByPrice)}
                                    className="hover:bg-muted border-primary/10 flex items-center rounded border px-2 py-1 text-xs"
                                    title={sortByPrice ? 'Sort by Netuid' : 'Sort by Price'}
                                >
                                    Sort:{' '}
                                    {sortByPrice ? (
                                        <>
                                            <FiDollarSign className="mr-1 h-3 w-3" />
                                            Price
                                        </>
                                    ) : (
                                        <>
                                            <FiHash className="mr-1 h-3 w-3" />
                                            ID
                                        </>
                                    )}
                                </button>
                            </div>
                            {watchlistSubnets.length > 0 ? (
                                <div className="w-full overflow-x-auto">
                                    <div className="flex space-x-3 pb-2">
                                        {watchlistSubnets.map(subnet => {
                                            const isLoading =
                                                isNavigating &&
                                                activeNavItem === `/subnets/${subnet.netuid}`;

                                            return (
                                                <Link
                                                    key={subnet.netuid}
                                                    href={`/subnets/${subnet.netuid}`}
                                                    prefetch={false}
                                                    onClick={e => {
                                                        e.preventDefault();
                                                        handleNavigation(
                                                            `/subnets/${subnet.netuid}`
                                                        );
                                                    }}
                                                    className={`hover:bg-muted flex w-16 flex-shrink-0 flex-col items-center rounded border p-2 transition-colors ${
                                                        pathname === `/subnets/${subnet.netuid}`
                                                            ? 'border-primary bg-muted'
                                                            : 'border-border'
                                                    } ${isLoading ? 'pointer-events-none opacity-70' : ''}`}
                                                >
                                                    <div className="mb-1 flex h-6 w-6 items-center justify-center">
                                                        {!isLoading ? (
                                                            <SubnetLogo
                                                                netuid={subnet.netuid}
                                                                size="md"
                                                                className="rounded"
                                                            />
                                                        ) : (
                                                            <FiLoader className="mt-0.5 h-2 w-2 animate-spin" />
                                                        )}
                                                    </div>
                                                    <div className="w-full text-center">
                                                        <div className="text-muted-foreground font-mono text-[9px]">
                                                            SN {subnet.netuid}
                                                        </div>
                                                        <div className="w-full truncate text-[10px] leading-tight font-medium">
                                                            {subnet.subnet_name}
                                                        </div>
                                                    </div>
                                                </Link>
                                            );
                                        })}
                                    </div>
                                </div>
                            ) : (
                                <div className="text-muted-foreground flex items-center justify-center rounded border border-dashed py-4 text-center">
                                    <div>
                                        <FiServer className="mx-auto mb-1 h-4 w-4" />
                                        <p className="text-xs">No watchlist items</p>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* All Subnets Section */}
                        <div>
                            <div className="mb-3 flex items-center justify-between">
                                <h3 className="text-muted-foreground text-sm font-medium">
                                    All Active Subnets
                                </h3>
                            </div>
                            {allSubnets.length > 0 ? (
                                <div className="w-full overflow-x-auto">
                                    <div
                                        className="grid grid-rows-2 gap-1 pb-2"
                                        style={{
                                            gridTemplateColumns: `repeat(${Math.ceil(allSubnets.length / 2)}, minmax(56px, 1fr))`,
                                        }}
                                    >
                                        {allSubnets.map((subnet, index) => {
                                            const isLoading =
                                                isNavigating &&
                                                activeNavItem === `/subnets/${subnet.netuid}`;

                                            return (
                                                <Link
                                                    key={subnet.netuid}
                                                    href={`/subnets/${subnet.netuid}`}
                                                    prefetch={false}
                                                    onClick={e => {
                                                        e.preventDefault();
                                                        handleNavigation(
                                                            `/subnets/${subnet.netuid}`
                                                        );
                                                    }}
                                                    className={`hover:bg-muted flex w-14 flex-shrink-0 flex-col items-center rounded border p-1.5 transition-colors ${
                                                        pathname === `/subnets/${subnet.netuid}`
                                                            ? 'border-primary bg-muted'
                                                            : 'border-border'
                                                    } ${isLoading ? 'pointer-events-none opacity-70' : ''}`}
                                                    style={{
                                                        gridColumn: Math.floor(index / 2) + 1,
                                                        gridRow: (index % 2) + 1,
                                                    }}
                                                >
                                                    <div className="mb-1 flex h-5 w-5 items-center justify-center">
                                                        {!isLoading ? (
                                                            <SubnetLogo
                                                                netuid={subnet.netuid}
                                                                size="sm"
                                                                className="rounded"
                                                            />
                                                        ) : (
                                                            <FiLoader className="h-2 w-2 animate-spin" />
                                                        )}
                                                    </div>
                                                    <div className="w-full text-center">
                                                        <div className="text-muted-foreground font-mono text-[8px]">
                                                            SN {subnet.netuid}
                                                        </div>
                                                        <div className="w-full truncate text-[9px] leading-tight font-medium">
                                                            {subnet.subnet_name}
                                                        </div>
                                                    </div>
                                                </Link>
                                            );
                                        })}
                                    </div>
                                </div>
                            ) : (
                                <div className="text-muted-foreground flex items-center justify-center rounded border border-dashed py-4 text-center">
                                    <div>
                                        <FiServer className="mx-auto mb-1 h-4 w-4" />
                                        <p className="text-xs">No subnets available</p>
                                    </div>
                                </div>
                            )}
                        </div>

                        {MENU_SECTIONS.map(section => (
                            <div key={section.title}>
                                <h3 className="text-muted-foreground mb-3 text-sm font-medium">
                                    {section.title}
                                </h3>
                                <div className="space-y-2">
                                    {section.items.map(item => {
                                        const isLoading =
                                            isNavigating && activeNavItem === item.href;
                                        const isActive = !item.isExternal && pathname === item.href;

                                        return (
                                            <Link
                                                key={item.href}
                                                href={item.href}
                                                prefetch={false}
                                                target={item.isExternal ? '_blank' : undefined}
                                                rel={
                                                    item.isExternal
                                                        ? 'noopener noreferrer'
                                                        : undefined
                                                }
                                                onClick={e => {
                                                    if (!item.isExternal) {
                                                        e.preventDefault();
                                                        handleNavigation(item.href);
                                                    } else {
                                                        setShowMenu(false);
                                                    }
                                                }}
                                                className={`hover:bg-muted flex w-full items-center rounded px-3 py-2 transition-colors ${
                                                    isActive ? 'bg-muted text-primary' : ''
                                                } ${isLoading ? 'pointer-events-none opacity-70' : ''}`}
                                            >
                                                <item.icon className="mr-3 h-4 w-4 flex-shrink-0" />
                                                <span className="flex-1 truncate text-sm font-medium">
                                                    {item.label}
                                                </span>
                                                {isLoading && (
                                                    <FiLoader className="ml-3 h-3 w-3 flex-shrink-0 animate-spin" />
                                                )}
                                            </Link>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
