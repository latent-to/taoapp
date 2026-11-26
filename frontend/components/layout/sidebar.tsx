'use client';

import React, { useState, useEffect, useRef, useCallback, createContext, useContext } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import {
    FiActivity,
    FiSearch,
    FiBook,
    FiBookOpen,
    FiFileText,
    FiList,
    FiPieChart,
    FiCode,
    FiLoader,
    FiMessageCircle,
    FiMenu,
    FiChevronLeft,
    FiChevronDown,
    FiBell,
    FiBarChart,
    FiMonitor,
    FiGrid,
    FiLayers,
    FiGitBranch,
    FiShuffle,
    FiUsers,
    FiUserCheck,
    FiCompass,
    FiShield,
    FiCreditCard,
    FiTool,
    FiPackage,
} from 'react-icons/fi';
import { RxDiscordLogo } from 'react-icons/rx';
import { FaXTwitter as XLogo, FaYoutube } from 'react-icons/fa6';

import { cn } from '@/lib/utils';
import { SAVANT_ENABLED } from '@/lib/constants';
import { Button } from '@/components/ui/button';
import { useWallet } from '@/context/wallet-context';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { WalletCard } from '@/components/wallet-card';
import { AddProxyAccountModal } from '@/components/AddProxyAccountModal';

// Custom hook to manage localStorage safely with SSR
function useSidebarCollapse() {
    const [isCollapsed, setIsCollapsed] = useState(false);
    const [isLoaded, setIsLoaded] = useState(false);

    // Initialize from localStorage after component mounts
    useEffect(() => {
        const savedState = localStorage.getItem('sidebar-collapsed');
        if (savedState !== null) {
            setIsCollapsed(JSON.parse(savedState));
        }
        setIsLoaded(true);
    }, []);

    // Save to localStorage when state changes
    useEffect(() => {
        if (isLoaded) {
            localStorage.setItem('sidebar-collapsed', JSON.stringify(isCollapsed));
        }
    }, [isCollapsed, isLoaded]);

    const toggleSidebar = () => setIsCollapsed(!isCollapsed);

    return { isCollapsed, toggleSidebar, isLoaded };
}

// Context for sidebar collapse state
const SidebarContext = createContext<{ isCollapsed: boolean }>({ isCollapsed: false });
const useSidebar = () => useContext(SidebarContext);

// Higher-order component for collapsible items
const withCollapse = <T extends object>(Component: React.ComponentType<T>) => {
    const WrappedComponent = React.forwardRef<any, T & { tooltip?: string }>((props, ref) => {
        const { isCollapsed } = useSidebar();
        const { tooltip, ...restProps } = props;

        if (isCollapsed && tooltip) {
            return (
                <Tooltip>
                    <TooltipTrigger asChild>
                        <div>
                            <Component ref={ref} {...(restProps as T)} />
                        </div>
                    </TooltipTrigger>
                    <TooltipContent side="right" className="font-mono">
                        {tooltip}
                    </TooltipContent>
                </Tooltip>
            );
        }

        return <Component ref={ref} {...(restProps as T)} />;
    });

    WrappedComponent.displayName = `withCollapse(${Component.displayName || Component.name || 'Component'})`;
    return WrappedComponent;
};

// Simplified NavItem component
interface NavItemProps {
    href: string;
    icon: React.ReactNode;
    children: React.ReactNode;
    onNavigate?: () => void;
    target?: string;
    rel?: string;
    className?: string;
}

const BaseNavItem = ({
    href,
    icon,
    children,
    className,
    onNavigate,
    target,
    rel,
    ...props
}: NavItemProps) => {
    const { isCollapsed } = useSidebar();
    const pathname = usePathname();
    const [isLoading, setIsLoading] = useState(false);
    const isActive = pathname ? pathname === href || pathname.startsWith(`${href}/`) : false;

    useEffect(() => {
        setIsLoading(false);
    }, [pathname]);

    const handleClick = () => {
        // Already on this page — no navigation needed, skip spinner
        if (pathname === href) return;

        if (!target || target === '_self') {
            setIsLoading(true);
            // Safety timeout in case pathname change doesn't fire
            setTimeout(() => {
                setIsLoading(false);
            }, 7000);
        }
        onNavigate?.();
    };

    return (
        <Link href={href} prefetch={false} onClick={handleClick} target={target} rel={rel}>
            <div
                className={cn(
                    'group hover:bg-accent/30 flex items-center rounded-sm py-1.5 font-mono text-sm transition-all duration-200',
                    'px-4', // default padding
                    isActive && 'bg-accent/30 text-accent-foreground font-medium',
                    isCollapsed && 'justify-center px-2',
                    className
                )}
                {...props}
            >
                <span
                    className={cn(
                        'text-muted-foreground group-hover:text-foreground transition-colors',
                        isActive && 'text-foreground',
                        isCollapsed ? 'mr-0' : 'mr-2'
                    )}
                >
                    {isLoading ? <FiLoader size={16} className="animate-spin" /> : icon}
                </span>
                {!isCollapsed && children}
            </div>
        </Link>
    );
};

const NavItem = withCollapse(BaseNavItem);

// Collapsible NavSection component
interface NavSectionProps {
    title: string;
    isOpen: boolean;
    onToggle: () => void;
    children?: React.ReactNode;
}

const NavSection = ({ title, isOpen, onToggle, children }: NavSectionProps) => {
    const { isCollapsed } = useSidebar();

    // Icon-only mode has no header to click, so every section stays visible.
    if (isCollapsed) {
        return (
            <div className="mb-4">
                <div className="border-border/30 border-b px-2 py-2">
                    <div className="bg-border/50 h-1 w-full rounded" />
                </div>
                {children && <div className="mt-2">{children}</div>}
            </div>
        );
    }

    return (
        <div className="mb-2">
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={isOpen}
                className="border-border/30 hover:bg-accent/10 flex w-full cursor-pointer items-center justify-between border-b px-3 py-2"
            >
                <span className="text-muted-foreground font-mono text-xs font-semibold tracking-wider uppercase">
                    {title}
                </span>
                <FiChevronDown
                    size={14}
                    className={cn(
                        'text-muted-foreground transition-transform duration-200',
                        !isOpen && '-rotate-90'
                    )}
                />
            </button>
            {isOpen && children && <div className="mt-2 mb-2">{children}</div>}
        </div>
    );
};

// Search Button Component
const SearchButton = ({ onClick }: { onClick?: () => void }) => {
    const { isCollapsed } = useSidebar();

    if (isCollapsed) {
        return (
            <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                    <div
                        className="group hover:bg-accent/10 flex cursor-pointer items-center justify-center rounded-sm px-2 py-1.5 font-mono text-sm"
                        onClick={onClick}
                    >
                        <span className="text-muted-foreground group-hover:text-foreground">
                            <FiSearch size={16} />
                        </span>
                    </div>
                </TooltipTrigger>
                <TooltipContent side="right" className="font-mono">
                    Search
                </TooltipContent>
            </Tooltip>
        );
    }

    return (
        <div
            className="group hover:bg-accent/10 flex cursor-pointer items-center rounded-sm px-4 py-1 font-mono text-sm"
            onClick={onClick}
        >
            <span className="text-muted-foreground group-hover:text-foreground mr-2">
                <FiSearch size={16} />
            </span>
            <span className="text-muted-foreground">Search</span>
            <span className="border-muted-foreground/30 bg-muted/50 text-muted-foreground ml-2 rounded border px-1 py-0.5 text-xs">
                /
            </span>
        </div>
    );
};

// Navigation sections data.
// Sections are grouped by audience so the header says who each group is for.
// `defaultOpen` is the first-visit state; the user's choice is persisted per section.
const navigationConfig = [
    {
        id: 'explore',
        title: 'EXPLORE',
        defaultOpen: true,
        items: [
            { href: '/explorer', icon: <FiList size={16} />, label: 'Subnets' },
            { href: '/baskets', icon: <FiPackage size={16} />, label: 'Baskets' },
            { href: '/validators', icon: <FiUsers size={16} />, label: 'Validators' },
            { href: '/metrics', icon: <FiActivity size={16} />, label: 'Metrics' },
            { href: '/blocks', icon: <FiLayers size={16} />, label: 'Blocks' },
            { href: '/compare', icon: <FiGrid size={16} />, label: 'Compare' },
            { href: '/map', icon: <FiGitBranch size={16} />, label: 'Map' },
        ],
    },
    {
        id: 'holders',
        title: 'HOLDERS',
        defaultOpen: true,
        items: [
            { href: '/bridge', icon: <FiShuffle size={16} />, label: 'Bridge' },
            { href: '/alerts', icon: <FiBell size={16} />, label: 'Alerts' },
            { href: '/gamma', icon: <FiPackage size={16} />, label: 'Gamma' },
        ],
    },
    {
        id: 'operators',
        title: 'OPERATORS',
        defaultOpen: false,
        items: [
            { href: '/my-validators', icon: <FiUserCheck size={16} />, label: 'My Validators' },
            { href: '/subnet-admin', icon: <FiTool size={16} />, label: 'Subnet Admin' },
        ],
    },
    {
        id: 'developers',
        title: 'DEVELOPERS',
        defaultOpen: false,
        items: [
            { href: '/developer/dashboard', icon: <FiCode size={16} />, label: 'API Dashboard' },
            { href: '/runtime', icon: <FiCode size={16} />, label: 'Runtime' },
            {
                href: 'https://api.tao.app/docs',
                icon: <FiBook size={16} />,
                label: 'API Docs',
                target: '_blank',
                rel: 'noopener noreferrer',
            },
        ],
    },
    {
        id: 'more',
        title: 'MORE',
        defaultOpen: false,
        items: [
            ...(SAVANT_ENABLED
                ? [{ href: '/savant', icon: <FiMessageCircle size={16} />, label: 'Savant' }]
                : []),
            { href: '/tokenomics', icon: <FiPieChart size={16} />, label: 'Halvings' },
            {
                href: '/pareto',
                icon: <FiBarChart className="scale-x-[-1]" size={16} />,
                label: 'Pareto',
            },
            { href: '/charts', icon: <FiMonitor size={16} />, label: 'Charts' },
        ],
    },
    {
        id: 'links',
        title: 'LINKS',
        defaultOpen: false,
        items: [
            {
                href: 'https://wallet.tao.app',
                icon: <FiCreditCard size={16} />,
                label: 'Wallet',
                target: '_blank',
                rel: 'noopener noreferrer',
            },
            {
                href: 'https://evm.tao.app/',
                icon: <FiCompass size={16} />,
                label: 'EVM Block Explorer',
                target: '_blank',
                rel: 'noopener noreferrer',
            },
            {
                href: 'https://docs.bittensor.com/',
                icon: <FiBook size={16} />,
                label: 'Bittensor Docs',
                target: '_blank',
                rel: 'noopener noreferrer',
            },
            {
                href: 'https://learnbittensor.org/',
                icon: <FiBookOpen size={16} />,
                label: 'Learn Bittensor',
                target: '_blank',
                rel: 'noopener noreferrer',
            },
            { href: '/team', icon: <FiUsers size={16} />, label: 'Team' },
            { href: '/tos', icon: <FiFileText size={16} />, label: 'Terms of Service' },
            { href: '/privacy', icon: <FiShield size={16} />, label: 'Privacy Policy' },
        ],
    },
];

type SectionOpenState = Record<string, boolean>;

const DEFAULT_SECTION_STATE: SectionOpenState = Object.fromEntries(
    navigationConfig.map(section => [section.id, section.defaultOpen])
);

const isPathActive = (pathname: string | null, href: string) =>
    !!pathname && (pathname === href || pathname.startsWith(`${href}/`));

// Per-section open/closed state, persisted. The section that holds the current
// route is opened on navigation; the user can still collapse it afterwards.
function useSectionOpenState(pathname: string | null) {
    const [stored, setStored] = useLocalStorage<SectionOpenState>(
        'sidebar-sections',
        DEFAULT_SECTION_STATE,
        { initializeWithValue: false }
    );
    const openState: SectionOpenState = { ...DEFAULT_SECTION_STATE, ...stored };

    const activeSectionId = navigationConfig.find(section =>
        section.items.some(item => isPathActive(pathname, item.href))
    )?.id;

    useEffect(() => {
        if (!activeSectionId) return;
        setStored(prev => {
            const merged = { ...DEFAULT_SECTION_STATE, ...prev };
            return merged[activeSectionId] ? merged : { ...merged, [activeSectionId]: true };
        });
    }, [activeSectionId, setStored]);

    const toggleSection = (id: string) =>
        setStored(prev => {
            const merged = { ...DEFAULT_SECTION_STATE, ...prev };
            return { ...merged, [id]: !merged[id] };
        });

    return { openState, toggleSection };
}

// Tracks whether the scroll container has more content below the fold.
function useScrollHint() {
    const scrollRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const [hasMoreBelow, setHasMoreBelow] = useState(false);

    const update = useCallback(() => {
        const el = scrollRef.current;
        if (!el) return;
        setHasMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
    }, []);

    useEffect(() => {
        const el = scrollRef.current;
        const content = contentRef.current;
        if (!el || !content) return;
        update();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(update);
        observer.observe(el);
        observer.observe(content);
        return () => observer.disconnect();
    }, [update]);

    return { scrollRef, contentRef, hasMoreBelow, onScroll: update };
}

interface SidebarProps {
    onNavigate?: () => void;
    onOpenCommandPalette?: () => void;
}

export function Sidebar({ onNavigate, onOpenCommandPalette }: SidebarProps) {
    const router = useRouter();
    const pathname = usePathname();
    const { isCollapsed, toggleSidebar, isLoaded } = useSidebarCollapse();
    const { openState, toggleSection } = useSectionOpenState(pathname);
    const { scrollRef, contentRef, hasMoreBelow, onScroll } = useScrollHint();

    // Hooks
    const {
        isConnected,
        selectedAccount,
        accounts,
        connect,
        selectAccount,
        isLoading,
        error,
        openModal,
        disconnect,
        addProxyAccount,
    } = useWallet();

    const [isAddProxyModalOpen, setIsAddProxyModalOpen] = useState(false);

    const handleConnectWallet = async () => {
        await connect();
    };

    return (
        <SidebarContext.Provider value={{ isCollapsed }}>
            <TooltipProvider>
                <aside
                    className={cn(
                        'border-border bg-background flex h-full flex-col border-r font-mono transition-all duration-300 ease-in-out',
                        !isLoaded ? 'w-56' : isCollapsed ? 'w-16' : 'w-56'
                    )}
                >
                    {/* Header */}
                    <div className="border-border border-b px-3 py-3">
                        <div className="flex items-center justify-between">
                            {!isCollapsed && (
                                <Link
                                    href="/explorer"
                                    prefetch={false}
                                    className="transition-opacity hover:opacity-80"
                                    onClick={onNavigate}
                                >
                                    <Image
                                        src="/Logo.svg"
                                        alt="TAOApp"
                                        width={127}
                                        height={32}
                                        className="h-8 w-auto"
                                    />
                                </Link>
                            )}
                            <Button
                                variant="ghost"
                                size="icon"
                                onClick={toggleSidebar}
                                className={cn(
                                    'h-8 w-8 transition-all duration-200',
                                    isCollapsed && 'mx-auto'
                                )}
                            >
                                {isCollapsed ? <FiMenu size={16} /> : <FiChevronLeft size={16} />}
                            </Button>
                        </div>
                    </div>

                    {/* Scrollable Content */}
                    <div className="relative flex min-h-0 flex-1 flex-col">
                        <div
                            ref={scrollRef}
                            onScroll={onScroll}
                            className="flex-1 overflow-y-auto py-2"
                            style={{ scrollbarWidth: 'none' }}
                        >
                            <style jsx>{`
                                div::-webkit-scrollbar {
                                    display: none;
                                }
                            `}</style>

                            <div ref={contentRef}>
                                {/* Search Button */}
                                <div className="mb-2">
                                    <SearchButton onClick={onOpenCommandPalette} />
                                </div>

                                {/* Wallet Card - Between Search and the nav sections */}
                                <WalletCard
                                    selectedAccount={selectedAccount}
                                    accounts={accounts}
                                    onSelectAccount={selectAccount}
                                    onNavigate={onNavigate}
                                    isLoading={isLoading}
                                    error={error}
                                    onConnect={handleConnectWallet}
                                    onAddWallet={openModal}
                                    onAddProxy={() => setIsAddProxyModalOpen(true)}
                                    onDisconnectAll={disconnect}
                                    isCollapsed={isCollapsed}
                                />

                                {navigationConfig.map(section => (
                                    <NavSection
                                        key={section.id}
                                        title={section.title}
                                        isOpen={openState[section.id]}
                                        onToggle={() => toggleSection(section.id)}
                                    >
                                        {section.items.map(item => (
                                            <NavItem
                                                key={item.href}
                                                href={item.href}
                                                icon={item.icon}
                                                onNavigate={onNavigate}
                                                tooltip={item.label}
                                                target={item.target}
                                                rel={item.rel}
                                            >
                                                {item.label}
                                            </NavItem>
                                        ))}
                                    </NavSection>
                                ))}
                            </div>
                        </div>

                        {/* Scroll hint: fade + chevron when content continues below the fold */}
                        <div
                            aria-hidden="true"
                            className={cn(
                                'from-background pointer-events-none absolute inset-x-0 bottom-0 flex h-10 items-end justify-center bg-gradient-to-t to-transparent pb-1 transition-opacity duration-200',
                                hasMoreBelow ? 'opacity-100' : 'opacity-0'
                            )}
                        >
                            <FiChevronDown
                                size={14}
                                className="text-muted-foreground animate-bounce"
                            />
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="border-border border-t p-3">
                        <div
                            className={cn(
                                'flex items-center gap-2',
                                isCollapsed && 'flex-col gap-1'
                            )}
                        >
                            <Button variant="ghost" size="icon" className="h-8 w-8" asChild>
                                <Link
                                    href="https://x.com/latentholdings"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    <XLogo size={16} />
                                    <span className="sr-only">X</span>
                                </Link>
                            </Button>

                            <Button variant="ghost" size="icon" className="h-8 w-8" asChild>
                                <Link
                                    href="https://discord.gg/WJuZU5jbRH"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    <RxDiscordLogo size={16} />
                                    <span className="sr-only">Discord</span>
                                </Link>
                            </Button>

                            <Button variant="ghost" size="icon" className="h-8 w-8" asChild>
                                <Link
                                    href="https://www.youtube.com/@taoapp-eco"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    <FaYoutube size={16} />
                                    <span className="sr-only">YouTube</span>
                                </Link>
                            </Button>
                            {/* SOC1 Badge: Only show when sidebar is expanded */}
                            {!isCollapsed && (
                                <a
                                    href="https://x.com/taoapp_/status/1941238900288364780"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="ml-1 flex items-center"
                                >
                                    <img
                                        src="/SOC1-Badge.png"
                                        alt="AICPA SOC1 Type II Badge"
                                        width={40}
                                        height={40}
                                        className="h-8 w-8 object-contain"
                                        loading="lazy"
                                    />
                                </a>
                            )}
                            {!isCollapsed && process.env.NEXT_PUBLIC_APP_VERSION && (
                                <span className="text-muted-foreground ml-auto font-mono text-xs">
                                    {process.env.NEXT_PUBLIC_APP_VERSION}
                                </span>
                            )}
                        </div>
                    </div>
                </aside>
            </TooltipProvider>

            <AddProxyAccountModal
                isOpen={isAddProxyModalOpen}
                accounts={accounts}
                onClose={() => setIsAddProxyModalOpen(false)}
                onAddProxyAccount={addProxyAccount}
            />
        </SidebarContext.Provider>
    );
}
