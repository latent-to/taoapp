'use client';

import { Fragment, useState, useRef, useMemo, useEffect, type UIEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
    FiCreditCard,
    FiPieChart,
    FiMove,
    FiShuffle,
    FiLoader,
    FiChevronDown,
    FiLayers,
    FiSearch,
    FiLogOut,
    FiLink,
} from 'react-icons/fi';
import { MdManageAccounts, MdOutlineAddCard } from 'react-icons/md';
import Identicon from '@polkadot/react-identicon';

import { cn } from '@/lib/utils';
import { relayAvailable, relayFeeCopy, useRelayConfig } from '@/lib/relay-client';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import {
    formatAddress,
    deduplicateAccounts,
    accountKey,
    resolveSourceKey,
} from '@/lib/wallet-utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { KNOWN_EXTENSIONS } from '@/lib/wallet-extensions';
import { CopyButton } from '@/components/CopyButton';
import { PopoverBackdrop } from '@/components/ui/popover-backdrop';

export interface WalletCardProps {
    selectedAccount: any;
    accounts: any[];
    onSelectAccount: (account: any) => void;
    onNavigate?: () => void;
    isLoading: boolean;
    error: string | null;
    onConnect: () => void | Promise<void>;
    onAddWallet?: () => void;
    onAddProxy?: () => void;
    onDisconnectAll?: () => void;
    isCollapsed?: boolean;
}

/** Map canonical extension key → display label */
function getProviderLabel(source?: string): string {
    if (!source) return '';
    const meta = KNOWN_EXTENSIONS.find(m => m.key === source);
    return meta?.name ? meta.name : resolveSourceKey(source);
}

const ActionButton = ({
    href,
    icon,
    label,
    onClose,
    onNavigate,
}: {
    href: string;
    icon: React.ReactNode;
    label: string;
    onClose: () => void;
    onNavigate?: () => void;
}) => {
    const [isLoading, setIsLoading] = useState(false);
    const router = useRouter();

    const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        e.preventDefault();
        setIsLoading(true);
        onClose();
        onNavigate?.();
        router.push(href);
        setTimeout(() => setIsLoading(false), 2000);
    };

    return (
        <Link
            href={href}
            prefetch={false}
            onClick={handleClick}
            className="text-muted-foreground hover:text-foreground hover:bg-wallet-popover-hover flex items-center gap-2.5 rounded px-2 py-2 text-xs transition-colors"
        >
            {isLoading ? <FiLoader size={14} className="animate-spin" /> : icon}
            <span>{label}</span>
        </Link>
    );
};

// `label` is the short caption under the sidebar shortcut icon; `menuLabel` is the
// full text used in the popover menu, the tooltip, and the accessible name.
function getWalletActions(address: string) {
    return [
        {
            href: `/portfolio/${address}`,
            icon: FiPieChart,
            label: 'Portfolio',
            menuLabel: 'View Portfolio',
        },
        {
            href: '/transfer-alpha',
            icon: FiMove,
            label: 'Transfer',
            menuLabel: 'Transfer Alpha',
        },
        {
            href: '/subnets/0?active_tab=transactions',
            icon: FiShuffle,
            label: 'Root',
            menuLabel: 'Stake to Root',
        },
    ];
}

function WalletShortcuts({
    address,
    isCollapsed = false,
    onNavigate,
}: {
    address: string;
    isCollapsed?: boolean;
    onNavigate?: () => void;
}) {
    return (
        <div
            role="group"
            aria-label="Wallet shortcuts"
            className={cn('mt-2 grid gap-1', isCollapsed ? 'grid-cols-1' : 'grid-cols-3')}
        >
            {getWalletActions(address).map(({ href, icon: Icon, label, menuLabel }) => {
                const link = (
                    <Link
                        href={href}
                        prefetch={false}
                        onClick={() => onNavigate?.()}
                        aria-label={menuLabel}
                        className={cn(
                            'text-muted-foreground hover:text-foreground hover:bg-accent/10 focus-visible:ring-ring flex min-w-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
                            isCollapsed
                                ? 'h-9'
                                : 'flex-col gap-1.5 px-1 py-2 text-[11px] font-medium'
                        )}
                    >
                        <Icon size={16} aria-hidden="true" />
                        {!isCollapsed && <span>{label}</span>}
                    </Link>
                );
                // Expanded shortcuts already show their caption; only the icon-only
                // collapsed variant needs a tooltip.
                if (!isCollapsed) return <Fragment key={href}>{link}</Fragment>;
                return (
                    <Tooltip key={href}>
                        <TooltipTrigger asChild>{link}</TooltipTrigger>
                        <TooltipContent side="right">{menuLabel}</TooltipContent>
                    </Tooltip>
                );
            })}
        </div>
    );
}

// ─── Shared popover body (used for both collapsed and expanded sidebar) ───

interface WalletPopoverBodyProps {
    selectedAccount: any;
    uniqueAccounts: any[];
    onSelectAccount: (account: any) => void;
    onNavigate?: () => void;
    onAddWallet?: () => void;
    onAddProxy?: () => void;
    onDisconnectAll?: () => void;
    closePopover: () => void;
    showInUSD: boolean;
    setShowInUSD: (v: boolean) => void;
    isAdvancedMode: boolean;
    toggleAdvancedMode: () => void;
    isMevShieldOn: boolean;
    toggleMevShield: () => void;
    isRelayEnabled: boolean;
    toggleRelay: () => void;
}

interface ProxyGroup {
    realAddress: string;
    signerAddress: string;
    signerName: string;
    source: string;
    entries: any[];
}

function WalletPopoverBody({
    selectedAccount,
    uniqueAccounts,
    onSelectAccount,
    onNavigate,
    onAddWallet,
    onAddProxy,
    onDisconnectAll,
    closePopover,
    showInUSD,
    setShowInUSD,
    isAdvancedMode,
    toggleAdvancedMode,
    isMevShieldOn,
    toggleMevShield,
    isRelayEnabled,
    toggleRelay,
}: WalletPopoverBodyProps) {
    const [showScrollHint, setShowScrollHint] = useState(false);
    const listRef = useRef<HTMLDivElement>(null);
    const { data: relayConfig } = useRelayConfig(isMevShieldOn);
    const canUseRelay = relayAvailable(relayConfig);
    const relayEnabled = isRelayEnabled && canUseRelay;

    const { directAccounts, proxyGroups } = useMemo(() => {
        const direct: any[] = [];
        const groupMap = new Map<string, ProxyGroup>();
        for (const acc of uniqueAccounts) {
            if (!acc.proxy) {
                direct.push(acc);
            } else {
                const groupKey = `${acc.address}:${acc.signer?.address ?? acc.address}`;
                let group = groupMap.get(groupKey);
                if (!group) {
                    group = {
                        realAddress: acc.address,
                        signerAddress: acc.signer?.address ?? acc.address,
                        signerName: acc.signer?.meta?.name || acc.name || 'Unnamed',
                        source: acc.source || '',
                        entries: [],
                    };
                    groupMap.set(groupKey, group);
                }
                group.entries.push(acc);
            }
        }
        return {
            directAccounts: direct,
            proxyGroups: Array.from(groupMap.values()).filter(g =>
                direct.some(a => a.address === g.signerAddress)
            ),
        };
    }, [uniqueAccounts]);

    useEffect(() => {
        const el = listRef.current;
        if (!el) return;
        setShowScrollHint(el.scrollHeight > el.clientHeight);
    }, [uniqueAccounts.length]);

    const handleListScroll = (e: UIEvent<HTMLDivElement>) => {
        const el = e.currentTarget;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
        setShowScrollHint(!atBottom);
    };

    const isAccountActive = (account: any) =>
        selectedAccount?.address === account.address &&
        account.signer?.address === selectedAccount?.signer?.address &&
        account.proxy?.forceProxyType === selectedAccount?.proxy?.forceProxyType &&
        account.proxy?.delay === selectedAccount?.proxy?.delay;

    return (
        <div
            className="max-h-[80vh] overflow-y-auto px-3 py-3 text-xs"
            style={{ scrollbarWidth: 'thin' }}
        >
            {/* Wallet Selection */}
            <div className="mb-3">
                <div className="relative">
                    <div
                        ref={listRef}
                        className="max-h-72 space-y-1 overflow-y-auto"
                        style={{ scrollbarWidth: 'thin' }}
                        onScroll={handleListScroll}
                    >
                        {/* Direct accounts */}
                        {directAccounts.length > 0 && (
                            <>
                                <div className="text-muted-foreground mb-1 flex items-center gap-1.5 text-[10px] font-medium tracking-wider uppercase">
                                    <span>Connected Accounts</span>
                                    <span className="rounded-full bg-blue-500/15 px-1.5 py-0.5 text-[9px] leading-none font-medium tracking-normal text-blue-400 normal-case">
                                        {directAccounts.length}
                                    </span>
                                </div>
                                {directAccounts.map((account: any) => {
                                    const isActive = isAccountActive(account);
                                    const providerLabel = getProviderLabel(account.source);
                                    return (
                                        <div
                                            key={accountKey(account)}
                                            className={cn(
                                                'hover:bg-wallet-popover-hover flex cursor-pointer items-center gap-2 rounded px-2 py-2 transition-colors',
                                                isActive && 'bg-wallet-popover-hover'
                                            )}
                                            onClick={() => onSelectAccount(account)}
                                        >
                                            <Identicon value={account.address} size={20} />
                                            <div className="min-w-0 flex-1">
                                                <div className="truncate text-xs font-medium">
                                                    {account.name || 'Wallet'}
                                                </div>
                                                <div className="text-muted-foreground font-mono text-[10px]">
                                                    {formatAddress(account.address)}
                                                </div>
                                            </div>
                                            {providerLabel && (
                                                <span className="shrink-0 rounded bg-blue-500/15 px-1.5 py-0.5 text-[9px] font-medium text-blue-400">
                                                    {providerLabel}
                                                </span>
                                            )}
                                            <CopyButton value={account.address} />
                                        </div>
                                    );
                                })}
                            </>
                        )}

                        {/* Proxy account groups */}
                        {proxyGroups.length > 0 && (
                            <>
                                {directAccounts.length > 0 && (
                                    <div className="border-wallet-popover-border my-2 border-t" />
                                )}
                                <div className="text-muted-foreground mb-1 flex items-center gap-1.5 text-[10px] font-medium tracking-wider uppercase">
                                    <span>Proxy Accounts</span>
                                    <span className="rounded-full bg-blue-500/15 px-1.5 py-0.5 text-[9px] leading-none font-medium tracking-normal text-blue-400 normal-case">
                                        {proxyGroups.reduce((sum, g) => sum + g.entries.length, 0)}
                                    </span>
                                </div>
                                {proxyGroups.map(group => {
                                    const anyActive = group.entries.some(isAccountActive);
                                    const signerDirect = directAccounts.find(
                                        a => a.address === group.signerAddress
                                    );
                                    const signerDisplayName =
                                        signerDirect?.name || formatAddress(group.signerAddress);
                                    return (
                                        <div
                                            key={`proxy-group-${group.realAddress}-${group.signerAddress}`}
                                            className={cn(
                                                'hover:bg-wallet-popover-hover cursor-pointer rounded border-l-2 border-blue-500/40 py-2 pr-2 pl-3 transition-colors',
                                                anyActive ? 'bg-wallet-popover-hover' : ''
                                            )}
                                            onClick={() => onSelectAccount(group.entries[0])}
                                        >
                                            <div className="mb-1.5 flex items-center gap-2">
                                                <Identicon value={group.realAddress} size={16} />
                                                <div className="min-w-0 flex-1">
                                                    <div className="text-muted-foreground font-mono text-[10px]">
                                                        {formatAddress(group.realAddress, 6)}
                                                    </div>
                                                </div>
                                                <span className="shrink-0 rounded bg-blue-500/15 px-1.5 py-0.5 text-[9px] font-medium text-blue-400">
                                                    Proxy
                                                </span>
                                                <CopyButton value={group.realAddress} />
                                            </div>
                                            <div className="mb-1.5 flex flex-wrap gap-1">
                                                {group.entries.map((entry: any) => {
                                                    const active = isAccountActive(entry);
                                                    const typeLabel =
                                                        entry.proxy?.forceProxyType || 'Any';
                                                    return (
                                                        <button
                                                            key={accountKey(entry)}
                                                            type="button"
                                                            onClick={e => {
                                                                e.stopPropagation();
                                                                onSelectAccount(entry);
                                                            }}
                                                            className={cn(
                                                                'cursor-pointer rounded-full border px-2.5 py-0.5 text-[10px] font-medium transition-all',
                                                                active
                                                                    ? 'border-blue-500 bg-blue-500/20 text-blue-300'
                                                                    : 'border-wallet-popover-border text-muted-foreground hover:border-blue-500/50 hover:text-blue-400'
                                                            )}
                                                        >
                                                            {typeLabel}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            <div className="text-muted-foreground text-[10px]">
                                                via{' '}
                                                <span className="font-medium text-white/70">
                                                    {signerDisplayName}
                                                </span>
                                                {getProviderLabel(group.source) && (
                                                    <>
                                                        {' · '}
                                                        {getProviderLabel(group.source)}
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </>
                        )}
                    </div>
                    {showScrollHint && (
                        <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-8 rounded-b bg-gradient-to-t from-[var(--wallet-popover)] to-transparent" />
                    )}
                </div>
            </div>

            <div className="border-wallet-popover-border mb-3 border-t" />

            {/* Actions */}
            <div>
                <div className="text-muted-foreground mb-2 text-[10px] font-medium tracking-wider uppercase">
                    Actions
                </div>
                <div className="space-y-0.5">
                    <ActionButton
                        href="/wallet"
                        icon={<MdManageAccounts size={14} />}
                        label="Accounts & Proxies"
                        onClose={closePopover}
                        onNavigate={onNavigate}
                    />
                    <ActionButton
                        href="/multi-wallets"
                        icon={<FiLayers size={14} />}
                        label="Multi Wallets"
                        onClose={closePopover}
                        onNavigate={onNavigate}
                    />
                    {getWalletActions(selectedAccount.address).map(
                        ({ href, icon: Icon, menuLabel }) => (
                            <ActionButton
                                key={href}
                                href={href}
                                icon={<Icon size={14} />}
                                label={menuLabel}
                                onClose={closePopover}
                                onNavigate={onNavigate}
                            />
                        )
                    )}
                </div>
            </div>

            <div className="border-wallet-popover-border my-3 border-t" />

            {/* Preferences */}
            <div className="space-y-3">
                <div>
                    <div className="text-muted-foreground mb-2 text-[10px] font-medium tracking-wider uppercase">
                        Display Currency
                    </div>
                    <div className="border-wallet-popover-border flex overflow-hidden rounded border">
                        <button
                            type="button"
                            onClick={() => setShowInUSD(false)}
                            className={cn(
                                'flex-1 px-3 py-1.5 text-xs font-medium transition-colors',
                                !showInUSD
                                    ? 'bg-wallet-popover-accent text-white'
                                    : 'text-muted-foreground hover:bg-wallet-popover-hover/50'
                            )}
                        >
                            τ TAO
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowInUSD(true)}
                            className={cn(
                                'flex-1 px-3 py-1.5 text-xs font-medium transition-colors',
                                showInUSD
                                    ? 'bg-wallet-popover-accent text-white'
                                    : 'text-muted-foreground hover:bg-wallet-popover-hover/50'
                            )}
                        >
                            $ USD
                        </button>
                    </div>
                </div>

                <div>
                    <div className="text-muted-foreground mb-2 text-[10px] font-medium tracking-wider uppercase">
                        Trading
                    </div>
                    <div className="space-y-1.5">
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <div
                                    className="hover:bg-wallet-popover-hover flex cursor-pointer items-center justify-between rounded px-2 py-1.5 transition-colors"
                                    onClick={toggleAdvancedMode}
                                >
                                    <span className="text-xs text-white">Advanced Mode</span>
                                    <div
                                        className={cn(
                                            'h-4 w-7 rounded-full p-0.5 transition-colors',
                                            isAdvancedMode
                                                ? 'bg-wallet-popover-accent'
                                                : 'bg-wallet-popover-border'
                                        )}
                                    >
                                        <div
                                            className={cn(
                                                'h-3 w-3 rounded-full bg-white transition-transform',
                                                isAdvancedMode && 'translate-x-3'
                                            )}
                                        />
                                    </div>
                                </div>
                            </TooltipTrigger>
                            <TooltipContent side="right" className="max-w-xs text-xs">
                                <p>
                                    Show advanced trading options (e.g. custom validator selection,
                                    slippage tolerance, partial stake settings, etc.)
                                </p>
                            </TooltipContent>
                        </Tooltip>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <div
                                    className="hover:bg-wallet-popover-hover flex cursor-pointer items-center justify-between rounded px-2 py-1.5 transition-colors"
                                    onClick={toggleMevShield}
                                >
                                    <span className="text-xs text-white">MEV Shield</span>
                                    <div
                                        className={cn(
                                            'h-4 w-7 rounded-full p-0.5 transition-colors',
                                            isMevShieldOn
                                                ? 'bg-wallet-popover-accent'
                                                : 'bg-wallet-popover-border'
                                        )}
                                    >
                                        <div
                                            className={cn(
                                                'h-3 w-3 rounded-full bg-white transition-transform',
                                                isMevShieldOn && 'translate-x-3'
                                            )}
                                        />
                                    </div>
                                </div>
                            </TooltipTrigger>
                            <TooltipContent side="right" className="max-w-xs text-xs">
                                <p>
                                    Requires two separate wallet signatures (two transactions) for
                                    each operation, making the process more complex. Consider
                                    turning this off unless you specifically need extra transaction
                                    privacy.
                                </p>
                            </TooltipContent>
                        </Tooltip>
                        {isMevShieldOn && (
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <div
                                        className={cn(
                                            'flex items-center justify-between rounded px-2 py-1.5 transition-colors',
                                            canUseRelay
                                                ? 'hover:bg-wallet-popover-hover cursor-pointer'
                                                : 'cursor-not-allowed opacity-50'
                                        )}
                                        onClick={canUseRelay ? toggleRelay : undefined}
                                        aria-disabled={!canUseRelay}
                                    >
                                        <span className="text-xs text-white">Relay Service</span>
                                        <div
                                            className={cn(
                                                'h-4 w-7 rounded-full p-0.5 transition-colors',
                                                relayEnabled
                                                    ? 'bg-wallet-popover-accent'
                                                    : 'bg-wallet-popover-border'
                                            )}
                                        >
                                            <div
                                                className={cn(
                                                    'h-3 w-3 rounded-full bg-white transition-transform',
                                                    relayEnabled && 'translate-x-3'
                                                )}
                                            />
                                        </div>
                                    </div>
                                </TooltipTrigger>
                                <TooltipContent side="right" className="max-w-xs text-xs">
                                    <p>
                                        Route your encrypted transaction through our relay service
                                        for additional privacy. {relayFeeCopy(relayConfig)} Only
                                        available when MEV Shield is enabled.
                                    </p>
                                </TooltipContent>
                            </Tooltip>
                        )}
                    </div>
                </div>
            </div>

            {/* Add / Disconnect All */}
            <div className="border-wallet-popover-border mt-3 space-y-0.5 border-t pt-3">
                <button
                    type="button"
                    onClick={() => {
                        closePopover();
                        onAddWallet?.();
                    }}
                    className="text-muted-foreground hover:bg-wallet-popover-hover flex w-full items-center gap-2.5 rounded px-2 py-2 text-xs transition-colors hover:text-blue-400"
                >
                    <MdOutlineAddCard size={14} />
                    <span>Manage Wallets</span>
                </button>
                <button
                    type="button"
                    onClick={() => {
                        closePopover();
                        onAddProxy?.();
                    }}
                    className="text-muted-foreground hover:bg-wallet-popover-hover flex w-full items-center gap-2.5 rounded px-2 py-2 text-xs transition-colors hover:text-blue-400"
                >
                    <FiLink size={14} />
                    <span>Add Proxy</span>
                </button>
                <button
                    type="button"
                    onClick={() => {
                        closePopover();
                        onDisconnectAll?.();
                    }}
                    className="flex w-full items-center gap-2.5 rounded px-2 py-2 text-xs text-red-400 transition-colors hover:bg-red-500/10 hover:text-red-300"
                >
                    <FiLogOut size={14} />
                    <span>Disconnect All</span>
                </button>
            </div>
        </div>
    );
}

// ─── Main component ───

export function WalletCard({
    selectedAccount,
    accounts,
    onSelectAccount,
    onNavigate,
    isLoading,
    error,
    onConnect,
    onAddWallet,
    onAddProxy,
    onDisconnectAll,
    isCollapsed = false,
}: WalletCardProps) {
    const router = useRouter();
    const [isOpen, setIsOpen] = useState(false);
    const [isExploreLoading, setIsExploreLoading] = useState(false);
    const [mounted, setMounted] = useState(false);

    // Wait for hydration before rendering Radix components (Popover)
    // so the server/client component tree is identical and Radix IDs match.
    useEffect(() => setMounted(true), []);

    const {
        showInUSD,
        setShowInUSD,
        isAdvancedMode,
        toggleAdvancedMode,
        isMevShieldOn,
        toggleMevShield,
        isRelayEnabled,
        toggleRelay,
    } = useGlobalSettings();

    const closePopover = () => setIsOpen(false);

    const popoverBackdrop = isOpen ? <PopoverBackdrop /> : null;

    const uniqueAccounts = useMemo(() => deduplicateAccounts(accounts), [accounts]);

    // Shared props for the popover body
    const popoverBodyProps: WalletPopoverBodyProps = {
        selectedAccount,
        uniqueAccounts,
        onSelectAccount,
        onNavigate,
        onAddWallet,
        onAddProxy,
        onDisconnectAll,
        closePopover,
        showInUSD,
        setShowInUSD,
        isAdvancedMode,
        toggleAdvancedMode,
        isMevShieldOn,
        toggleMevShield,
        isRelayEnabled,
        toggleRelay,
    };

    if (isCollapsed) {
        return (
            <div className="px-2 py-2">
                {selectedAccount ? (
                    <>
                        {popoverBackdrop}
                        <Popover open={mounted ? isOpen : false} onOpenChange={setIsOpen}>
                            <PopoverTrigger asChild>
                                <button
                                    type="button"
                                    aria-label="Switch wallet or manage accounts"
                                    title="Switch wallet or manage accounts"
                                    className="bg-accent/5 hover:bg-accent/15 border-border/50 focus-visible:ring-ring flex w-full cursor-pointer items-center justify-center rounded border p-2 transition-all focus-visible:ring-2 focus-visible:outline-none"
                                >
                                    <span
                                        aria-hidden="true"
                                        className="pointer-events-none flex shrink-0"
                                    >
                                        <Identicon value={selectedAccount.address} size={20} />
                                    </span>
                                </button>
                            </PopoverTrigger>
                            {mounted && (
                                <PopoverContent
                                    side="right"
                                    align="start"
                                    sideOffset={8}
                                    className="border-wallet-popover-border bg-wallet-popover z-[100] w-96 p-0 shadow-2xl"
                                >
                                    <WalletPopoverBody {...popoverBodyProps} />
                                </PopoverContent>
                            )}
                        </Popover>
                        <WalletShortcuts
                            address={selectedAccount.address}
                            isCollapsed
                            onNavigate={onNavigate}
                        />
                    </>
                ) : (
                    <>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <div
                                    className="group hover:bg-accent/10 flex cursor-pointer items-center justify-center rounded-sm px-2 py-1.5 font-mono text-sm"
                                    onClick={() => onConnect()}
                                >
                                    <span className="text-muted-foreground group-hover:text-foreground relative">
                                        <FiCreditCard
                                            size={16}
                                            className={isLoading ? 'animate-pulse' : ''}
                                        />
                                        <span className="absolute -top-1 -right-1 h-2 w-2 animate-pulse rounded-full bg-yellow-500" />
                                    </span>
                                </div>
                            </TooltipTrigger>
                            <TooltipContent side="right" className="font-mono text-xs">
                                Connect Wallet
                            </TooltipContent>
                        </Tooltip>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Link
                                    href="/portfolio"
                                    prefetch={false}
                                    onClick={() => onNavigate?.()}
                                    className="group hover:bg-accent/10 flex cursor-pointer items-center justify-center rounded-sm px-2 py-1.5"
                                >
                                    <span className="text-muted-foreground group-hover:text-foreground transition-colors">
                                        <FiSearch size={16} />
                                    </span>
                                </Link>
                            </TooltipTrigger>
                            <TooltipContent side="right" className="font-mono text-xs">
                                Explore Wallet
                            </TooltipContent>
                        </Tooltip>
                    </>
                )}
            </div>
        );
    }

    if (error) {
        return (
            <div className="min-h-[80px] px-3 py-2">
                <div className="rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-500/80">
                    {error}
                </div>
            </div>
        );
    }

    if (isLoading) {
        return (
            <div className="min-h-[80px] px-3 py-2">
                <div className="bg-accent/5 border-border/50 flex items-center gap-2.5 rounded border px-3 py-3">
                    <div className="relative">
                        <FiLoader size={18} className="animate-spin text-yellow-500" />
                        <div className="absolute inset-0 animate-ping rounded-full bg-yellow-500/20" />
                    </div>
                    <div className="flex flex-col">
                        <span className="text-foreground text-xs font-medium">Connecting...</span>
                        <span className="text-muted-foreground text-[10px]">
                            Check wallet popup
                        </span>
                    </div>
                </div>
            </div>
        );
    }

    // Connected state — account menu with always-visible wallet shortcuts
    if (selectedAccount) {
        return (
            <div className="px-3 py-2">
                {popoverBackdrop}
                <Popover open={mounted ? isOpen : false} onOpenChange={setIsOpen}>
                    <PopoverTrigger asChild>
                        <button
                            type="button"
                            aria-label={`${selectedAccount.name || 'Wallet'} ${formatAddress(selectedAccount.address)}, switch wallet or manage accounts`}
                            className="bg-accent/5 hover:bg-accent/10 border-border/50 focus-visible:ring-ring w-full cursor-pointer rounded border text-left transition-colors focus-visible:ring-2 focus-visible:outline-none"
                        >
                            <span className="flex items-center gap-2.5 px-3 py-2">
                                <span
                                    aria-hidden="true"
                                    className="pointer-events-none flex shrink-0"
                                >
                                    <Identicon value={selectedAccount.address} size={32} />
                                </span>
                                <span className="flex min-w-0 flex-1 flex-col justify-center">
                                    <span className="truncate text-sm leading-tight font-medium">
                                        {selectedAccount.name || 'Wallet'}
                                    </span>
                                    <span className="text-muted-foreground font-mono text-[10px] leading-tight">
                                        {formatAddress(selectedAccount.address)}
                                    </span>
                                </span>
                                <FiChevronDown
                                    size={14}
                                    aria-hidden="true"
                                    className={cn(
                                        'text-muted-foreground shrink-0 transition-transform duration-200',
                                        isOpen && 'rotate-180'
                                    )}
                                />
                            </span>
                        </button>
                    </PopoverTrigger>

                    {mounted && (
                        <PopoverContent
                            side="bottom"
                            align="start"
                            sideOffset={6}
                            className="border-wallet-popover-border bg-wallet-popover z-[100] w-96 p-0 shadow-2xl"
                        >
                            <WalletPopoverBody {...popoverBodyProps} />
                        </PopoverContent>
                    )}
                </Popover>
                <WalletShortcuts address={selectedAccount.address} onNavigate={onNavigate} />
            </div>
        );
    }

    // Disconnected state
    const handleExploreClick = (e: React.MouseEvent) => {
        e.preventDefault();
        setIsExploreLoading(true);
        onNavigate?.();
        router.push('/portfolio');
        setTimeout(() => setIsExploreLoading(false), 7000);
    };

    return (
        <div className="min-h-[80px] py-2">
            <div
                className="group hover:bg-accent/10 flex cursor-pointer items-center rounded-sm px-4 py-1.5 font-mono text-sm transition-all duration-200"
                onClick={() => onConnect()}
            >
                <span className="text-muted-foreground group-hover:text-foreground relative mr-2">
                    <FiCreditCard size={16} className={isLoading ? 'animate-pulse' : ''} />
                </span>
                <span className="relative flex items-center">
                    Connect Wallet
                    <span className="ml-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-yellow-500" />
                </span>
            </div>
            <Link
                href="/portfolio"
                prefetch={false}
                onClick={handleExploreClick}
                className="group hover:bg-accent/10 flex items-center rounded-sm px-4 py-1.5 font-mono text-sm transition-all duration-200"
            >
                <span className="text-muted-foreground group-hover:text-foreground mr-2 transition-colors">
                    {isExploreLoading ? (
                        <FiLoader size={16} className="animate-spin" />
                    ) : (
                        <FiSearch size={16} />
                    )}
                </span>
                <span className="text-muted-foreground group-hover:text-foreground transition-colors">
                    Explore Wallet
                </span>
            </Link>
        </div>
    );
}
