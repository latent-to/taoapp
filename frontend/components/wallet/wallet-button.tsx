'use client';

import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuPortal,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { useWallet } from '@/context/wallet-context';
import { useSubnetContext } from '@/context/subnet-context';
import { accountKey, formatAddress, sortAccountsByName } from '@/lib/wallet-utils';
import { getAggregatedStakeInfoForColdkey, getColdkeyBalance } from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { FiCopy, FiCheck, FiCreditCard, FiLogOut, FiChevronDown } from 'react-icons/fi';
import { MdOutlineAddCard } from 'react-icons/md';
import Identicon from '@polkadot/react-identicon';
import { cn } from '@/lib/utils';
import { PopoverBackdrop } from '@/components/ui/popover-backdrop';

const FADE_SIZE = '1.25rem';

// react-identicon renders its svg inside a wrapper div, so the blanket
// `[&_svg:not([class*='size-'])]:size-4` rule of Button/DropdownMenuItem beats the `size` prop.
// Restoring intrinsic sizing keeps `size` the single source of truth.
const IDENTICON_INTRINSIC_SIZE = '[&_.ui--IdentityIcon_svg]:!size-auto';

function useScrollEdges() {
    const [element, setElement] = useState<HTMLDivElement | null>(null);
    const [edges, setEdges] = useState({ top: false, bottom: false });

    const measure = useCallback((node: HTMLElement) => {
        const top = node.scrollTop > 1;
        const bottom = node.scrollHeight - node.clientHeight - node.scrollTop > 1;
        setEdges(previous =>
            previous.top === top && previous.bottom === bottom ? previous : { top, bottom }
        );
    }, []);

    useEffect(() => {
        if (!element) return;
        measure(element);
        const observer = new ResizeObserver(() => measure(element));
        observer.observe(element);
        return () => observer.disconnect();
    }, [element, measure]);

    const maskImage = `linear-gradient(to bottom, ${edges.top ? 'transparent' : '#000'} 0, #000 ${FADE_SIZE}, #000 calc(100% - ${FADE_SIZE}), ${edges.bottom ? 'transparent' : '#000'} 100%)`;

    return { setElement, measure, maskImage };
}

function formatTaoAmount(value: number, decimals: number) {
    return value.toLocaleString(undefined, {
        minimumFractionDigits: Math.min(2, decimals),
        maximumFractionDigits: decimals,
    });
}

function AccountFunds({
    balance,
    stake,
    isLoading,
}: {
    balance?: number;
    stake?: number;
    isLoading?: boolean;
}) {
    if (balance === undefined) {
        if (isLoading) {
            return (
                <div className="flex shrink-0 flex-col items-end gap-0.5 leading-tight">
                    <span className="bg-muted h-2.5 w-16 animate-pulse rounded-sm" />
                    <span className="bg-muted h-2.5 w-12 animate-pulse rounded-sm" />
                </div>
            );
        }

        // Chain unreachable: show placeholders rather than pretending the account is empty.
        return (
            <div className="text-muted-foreground flex shrink-0 flex-col items-end font-mono text-[10px] leading-tight [font-variant-ligatures:none]">
                <span>Balance: —</span>
                <span>Stake: —</span>
            </div>
        );
    }

    return (
        <div className="flex shrink-0 flex-col items-end font-mono text-[10px] leading-tight tabular-nums [font-variant-ligatures:none]">
            <span className="text-foreground">Balance: {formatTaoAmount(balance, 4)} τ</span>
            <span className="text-muted-foreground">Stake: {formatTaoAmount(stake ?? 0, 3)} τ</span>
        </div>
    );
}

export function WalletButton() {
    const {
        isConnected,
        accounts,
        selectedAccount,
        isLoading,
        openModal,
        connect,
        selectAccount,
        disconnect,
    } = useWallet();
    const { api, isConnected: isSubtensorApiConnected } = useSubtensorApi();
    const { subnetScreenerItems } = useSubnetContext();
    const [copied, setCopied] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const {
        setElement: setAccountList,
        measure: measureAccountList,
        maskImage: accountListMask,
    } = useScrollEdges();
    const selectedRowRef = useRef<HTMLDivElement | null>(null);
    const wasPointerInteractionRef = useRef(false);
    const lastClickTimeRef = useRef(0);
    const DEBOUNCE_DELAY = 1000; // 1 second debounce

    const priceByNetuid = useMemo(() => {
        const map = new Map<number, number>();
        for (const subnet of subnetScreenerItems) {
            map.set(subnet.netuid, subnet.price);
        }
        // Root is denominated 1:1 in TAO; the screener's root entry carries a placeholder price of 0.
        map.set(0, 1);
        return map;
    }, [subnetScreenerItems]);

    const accountAddresses = useMemo(() => {
        const addresses = new Set<string>();
        if (selectedAccount?.address) addresses.add(selectedAccount.address);
        for (const account of accounts) {
            if (account.address) addresses.add(account.address);
        }
        return Array.from(addresses);
    }, [accounts, selectedAccount?.address]);
    const sortedAccounts = useMemo(() => sortAccountsByName(accounts), [accounts]);

    const fundsQueries = useQueries({
        queries: accountAddresses.map(address => ({
            queryKey: ['wallet-account-funds', address],
            queryFn: async () => {
                if (!api) throw new Error('API not connected');
                const [balance, stakeInfo] = await Promise.all([
                    getColdkeyBalance(api, address),
                    getAggregatedStakeInfoForColdkey(api, address),
                ]);
                return { balance, stakeInfo };
            },
            enabled: isConnected && isSubtensorApiConnected && !!api && !!address,
            staleTime: 30_000,
            // Fetch once on load so the menu opens with values already in place, but only keep
            // polling while it's actually open.
            refetchInterval: menuOpen ? 60_000 : false,
        })),
    });

    const fundsByAddress = useMemo(() => {
        const map = new Map<string, { balance?: number; stake?: number; isLoading: boolean }>();
        accountAddresses.forEach((address, index) => {
            const query = fundsQueries[index];
            const hasData = !!query?.data;
            const stakeInfo = query?.data?.stakeInfo ?? [];
            const stake = hasData
                ? stakeInfo.reduce(
                      (sum, item) => sum + item.stake * (priceByNetuid.get(item.netuid) ?? 0),
                      0
                  )
                : undefined;
            map.set(address, {
                balance: query?.data?.balance,
                stake,
                // fetchStatus, not isPending: a disabled query stays pending forever.
                isLoading: !hasData && query?.fetchStatus === 'fetching',
            });
        });
        return map;
    }, [accountAddresses, fundsQueries, priceByNetuid]);

    const handleConnect = async () => {
        const now = Date.now();
        const timeSinceLastClick = now - lastClickTimeRef.current;

        // Prevent rapid clicks
        if (isLoading || timeSinceLastClick < DEBOUNCE_DELAY) {
            return;
        }

        lastClickTimeRef.current = now;

        try {
            await connect();
        } catch (error) {
            // Silent error handling
        }
    };

    // The list opens at scroll position zero, so a selection further down would stay out of sight.
    useEffect(() => {
        if (!menuOpen) return;
        const row = selectedRowRef.current;
        const list = row?.closest<HTMLElement>('[data-wallet-account-list]');
        if (!row || !list) return;

        list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
        row.focus({ preventScroll: true });
        measureAccountList(list);
    }, [menuOpen, measureAccountList]);

    const copyAddress = () => {
        if (selectedAccount) {
            navigator.clipboard.writeText(selectedAccount.address);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }
    };

    // Return button for disconnected state
    if (!isConnected || !selectedAccount) {
        return (
            <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-foreground relative after:absolute after:-inset-1 after:content-['']"
                onClick={handleConnect}
                disabled={isLoading}
                title={isLoading ? 'Connecting...' : 'Connect Wallet'}
            >
                <FiCreditCard size={16} className={cn(isLoading && 'animate-pulse')} />
                <span className="sr-only">{isLoading ? 'Connecting...' : 'Connect Wallet'}</span>
                <span
                    className={cn(
                        'absolute top-1 right-1 h-2 w-2 rounded-full',
                        isLoading ? 'animate-pulse bg-blue-500' : 'bg-yellow-500'
                    )}
                />
            </Button>
        );
    }

    const selectedFunds = fundsByAddress.get(selectedAccount.address);

    // Return UI for connected state
    return (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="outline"
                    aria-label="Wallet menu"
                    className={cn(
                        "border-border relative gap-2 rounded-lg px-1 py-0 after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] has-[>svg]:px-1 sm:gap-2.5",
                        IDENTICON_INTRINSIC_SIZE
                    )}
                    onPointerDownCapture={() => {
                        wasPointerInteractionRef.current = true;
                    }}
                >
                    <Identicon value={selectedAccount.address} size={28} className="shrink-0" />
                    <span className="flex min-w-0 flex-col items-start text-left leading-tight">
                        <span className="truncate text-xs font-medium sm:text-sm">
                            {selectedAccount.name || 'Wallet'}
                        </span>
                        <span className="text-muted-foreground font-mono text-[10px] [font-variant-ligatures:none]">
                            {formatAddress(selectedAccount.address)}
                        </span>
                    </span>
                    <FiChevronDown className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
                </Button>
            </DropdownMenuTrigger>
            {/* Backdrop blur sits at z-99, so the menu itself has to stay above it. */}
            <DropdownMenuPortal>
                <PopoverBackdrop />
            </DropdownMenuPortal>
            <DropdownMenuContent
                align="end"
                data-wallet-menu
                className="z-[100] w-80 border-white/10 bg-[#212125] p-1 shadow-xl shadow-black/30"
                onPointerDownCapture={() => {
                    wasPointerInteractionRef.current = true;
                }}
                onPointerDownOutside={() => {
                    wasPointerInteractionRef.current = true;
                }}
                onKeyDownCapture={() => {
                    wasPointerInteractionRef.current = false;
                }}
                onCloseAutoFocus={event => {
                    if (wasPointerInteractionRef.current) event.preventDefault();
                    wasPointerInteractionRef.current = false;
                }}
            >
                <div className="flex items-center gap-2.5 px-2 py-2">
                    <Identicon value={selectedAccount.address} size={28} className="shrink-0" />
                    <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">
                            {selectedAccount.name || 'Wallet'}
                        </div>
                        <div className="text-muted-foreground font-mono text-[10px] [font-variant-ligatures:none]">
                            {formatAddress(selectedAccount.address)}
                        </div>
                    </div>
                    <AccountFunds
                        balance={selectedFunds?.balance}
                        stake={selectedFunds?.stake}
                        isLoading={selectedFunds?.isLoading}
                    />
                    <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 shrink-0"
                        onClick={copyAddress}
                    >
                        {copied ? <FiCheck size={12} /> : <FiCopy size={12} />}
                    </Button>
                </div>

                {accounts.length > 1 && (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel className="text-muted-foreground text-[10px]">
                            Switch Account
                        </DropdownMenuLabel>
                        {/* Height tracks the space Radix reports minus the fixed header and footer
                            rows, so only the account list scrolls. */}
                        <div
                            data-wallet-account-list
                            ref={setAccountList}
                            onScroll={event => measureAccountList(event.currentTarget)}
                            style={{ maskImage: accountListMask, WebkitMaskImage: accountListMask }}
                            className="scrollbar-hide relative max-h-[clamp(7rem,calc(var(--radix-dropdown-menu-content-available-height,100vh)_-_12rem),24rem)] [touch-action:pan-y] overflow-y-auto overscroll-contain"
                        >
                            {sortedAccounts.map(account => {
                                const funds = fundsByAddress.get(account.address);
                                const key = accountKey(account);
                                const isSelected = key === accountKey(selectedAccount);
                                return (
                                    <DropdownMenuItem
                                        key={key}
                                        ref={isSelected ? selectedRowRef : undefined}
                                        onClick={() => selectAccount(account)}
                                        className={cn(
                                            'cursor-pointer gap-2.5 px-2 py-2 focus:bg-white/10 data-[highlighted]:bg-white/10',
                                            IDENTICON_INTRINSIC_SIZE,
                                            isSelected && 'bg-white/5'
                                        )}
                                    >
                                        <Identicon
                                            value={account.address}
                                            size={28}
                                            className="shrink-0"
                                        />
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-sm font-medium">
                                                {account.name || 'Wallet'}
                                            </div>
                                            <div className="text-muted-foreground font-mono text-[10px] [font-variant-ligatures:none]">
                                                {formatAddress(account.address)}
                                            </div>
                                        </div>
                                        <AccountFunds
                                            balance={funds?.balance}
                                            stake={funds?.stake}
                                            isLoading={funds?.isLoading}
                                        />
                                    </DropdownMenuItem>
                                );
                            })}
                        </div>
                    </>
                )}

                <DropdownMenuSeparator />

                <DropdownMenuItem
                    className="cursor-pointer font-mono text-xs focus:bg-white/10 data-[highlighted]:bg-white/10"
                    onClick={openModal}
                >
                    <MdOutlineAddCard className="mr-2 h-4 w-4" />
                    Manage Wallets
                </DropdownMenuItem>

                <DropdownMenuSeparator />

                <DropdownMenuItem
                    className="cursor-pointer font-mono text-xs text-red-400 focus:bg-red-500/15 focus:text-red-300 data-[highlighted]:bg-red-500/15 data-[highlighted]:text-red-300"
                    onClick={disconnect}
                >
                    <FiLogOut className="mr-2 h-4 w-4 text-red-400" />
                    Disconnect
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
