'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useWallet } from '@/context/wallet-context';
import { usePortfolioSelection } from '@/context/portfolio-context';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
    FiSearch,
    FiChevronDown,
    FiX,
    FiLoader,
    FiCopy,
    FiCheck,
    FiGitBranch,
    FiEye,
    FiEyeOff,
} from 'react-icons/fi';
import { Identicon } from '@polkadot/react-identicon';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatAddress } from '@/lib/wallet-utils';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import Link from 'next/link';

interface SavedAddress {
    address: string;
    label?: string;
    timestamp: number;
}

function LocalBadge({ className, children }: { className?: string; children: React.ReactNode }) {
    return (
        <div
            className={cn(
                'inline-flex items-center justify-center rounded-full px-2 py-0.5 text-xs font-medium',
                'border border-zinc-600 text-zinc-400',
                className
            )}
        >
            {children}
        </div>
    );
}

export function InlineWalletSelector() {
    const { accounts } = useWallet();
    const { coldkey, setColdkey, hideValues, setHideValues } = usePortfolioSelection();

    const [customInput, setCustomInput] = useState('');
    const [customLabel, setCustomLabel] = useState('');
    const [showCustomInput, setShowCustomInput] = useState(false);
    const [isLoadingState, setIsLoading] = useState(false);
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [activeAddress, setActiveAddress] = useState<string | null>(null);
    const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
    const hydrated = useRef(false);
    const [isCopied, setIsCopied] = useState(false);
    const [isMapLoading, setIsMapLoading] = useState(false);

    const uniqueAccounts = useMemo(
        () =>
            accounts
                .filter(a => !a.proxy)
                .filter(
                    (account, index, self) =>
                        index === self.findIndex(a => a.address === account.address)
                ),
        [accounts]
    );

    // Creates a unique key for each account item to prevent React key duplication by combining address, name, and signer address.
    const getAccountKey = useCallback(
        (account: { address: string; name?: string; signer?: { address: string } }) => {
            const name = account.name || '';
            const signerAddress = account.signer?.address || '';
            return `${account.address}-${name}-${signerAddress}`;
        },
        []
    );

    const filteredSavedAddresses = useMemo(
        () =>
            savedAddresses.filter(
                item => !uniqueAccounts.some(acc => acc.address === item.address)
            ),
        [savedAddresses, uniqueAccounts]
    );

    const getAccountLabel = useCallback(
        (address: string) => accounts.find(acc => acc.address === address)?.name,
        [accounts]
    );

    const getSavedAddress = useCallback(
        (address: string) => savedAddresses.find(item => item.address === address),
        [savedAddresses]
    );

    useEffect(() => {
        setIsLoading(true);
        try {
            const stored = localStorage.getItem('savedColdkeys');
            if (stored) {
                const parsed = JSON.parse(stored) as SavedAddress[];
                const sorted = parsed.sort((a, b) => b.timestamp - a.timestamp);
                setSavedAddresses(sorted);
                if (sorted.length > 0 && !coldkey && !accounts.some(a => !a.proxy)) {
                    setColdkey(sorted[0].address);
                }
            }
        } catch {
            /* ignore */
        } finally {
            setIsLoading(false);
        }
        hydrated.current = true;
    }, []);

    const prevSavedAddresses = useRef(savedAddresses);
    useEffect(() => {
        if (!hydrated.current) return;
        if (savedAddresses === prevSavedAddresses.current) return;
        prevSavedAddresses.current = savedAddresses;
        try {
            localStorage.setItem('savedColdkeys', JSON.stringify(savedAddresses));
        } catch {
            /* ignore */
        } finally {
            setIsLoading(false);
        }
    }, [savedAddresses]);

    const addToSavedAddresses = useCallback(
        (address: string, label?: string) => {
            if (!address || address.length !== 48) return;

            setSavedAddresses(prevAddresses => {
                const existing = prevAddresses.find(item => item.address === address);
                const finalLabel =
                    label || existing?.label || getAccountLabel(address) || undefined;
                if (existing && existing.label === finalLabel) return prevAddresses;
                return [
                    { address, label: finalLabel, timestamp: Date.now() },
                    ...prevAddresses.filter(item => item.address !== address),
                ];
            });
        },
        [getAccountLabel]
    );

    const removeFromSavedAddresses = useCallback(
        (addressToRemove: string, e: React.MouseEvent) => {
            e.stopPropagation();
            if (addressToRemove === coldkey) {
                setColdkey('');
            }
            setSavedAddresses(prevAddresses =>
                prevAddresses.filter(item => item.address !== addressToRemove)
            );
        },
        [coldkey]
    );

    useEffect(() => {
        if (coldkey !== activeAddress) {
            setIsLoading(false);
            setActiveAddress(coldkey);
        }
    }, [coldkey, activeAddress]);

    const displayLabel = useMemo(() => {
        if (!coldkey) return null;
        const matchedAccount = accounts.find(acc => acc.address === coldkey);
        if (matchedAccount?.name) {
            return matchedAccount.name;
        }
        const stored = getSavedAddress(coldkey);
        if (stored?.label) {
            return stored.label;
        }
        return null;
    }, [coldkey, accounts, getSavedAddress]);

    useEffect(() => {
        if (coldkey && coldkey.length === 48) {
            setCustomInput(coldkey);
        }
    }, [coldkey]);

    const clearDataAndLoad = useCallback(
        (address: string, label?: string) => {
            addToSavedAddresses(address, label);
            if (address !== coldkey) {
                setColdkey(address);
            }
            setDropdownOpen(false);
        },
        [coldkey, addToSavedAddresses, setColdkey]
    );

    const handleAccountSelect = useCallback(
        (address: string) => {
            if (address !== coldkey) {
                setColdkey(address);
            }
            setDropdownOpen(false);
        },
        [coldkey, setColdkey]
    );

    const handleCustomSearch = useCallback(() => {
        if (!customInput || customInput.length !== 48) return;
        clearDataAndLoad(customInput, customLabel);
        setShowCustomInput(false);
        setCustomLabel('');
    }, [customInput, customLabel, clearDataAndLoad]);

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleCustomSearch();
            }
        },
        [handleCustomSearch]
    );

    const copyToClipboard = () => {
        if (coldkey) {
            navigator.clipboard.writeText(coldkey).then(() => {
                setIsCopied(true);
                setTimeout(() => setIsCopied(false), 2000);
            });
        }
    };

    const handleMapClick = () => {
        setIsMapLoading(true);
        setTimeout(() => setIsMapLoading(false), 1000);
    };

    if (showCustomInput) {
        return (
            <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                    placeholder="Enter 48-character coldkey"
                    value={customInput}
                    onChange={e => setCustomInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    className="h-8 flex-1 border-zinc-700 bg-zinc-800/50 text-sm focus:border-violet-500/50"
                    maxLength={48}
                    disabled={isLoadingState}
                    autoFocus
                />
                <Input
                    placeholder="Label (Optional)"
                    value={customLabel}
                    onChange={e => setCustomLabel(e.target.value)}
                    className="h-8 flex-1 border-zinc-700 bg-zinc-800/50 text-sm focus:border-violet-500/50"
                    maxLength={50}
                    disabled={isLoadingState}
                    onKeyDown={handleKeyDown}
                />
                <Button
                    onClick={handleCustomSearch}
                    disabled={isLoadingState || customInput.length !== 48}
                    size="sm"
                    className="h-8 bg-violet-600 hover:bg-violet-700"
                    id="inline-wallet-selector-search-button"
                >
                    {isLoadingState ? (
                        <FiLoader className="h-4 w-4 animate-spin" />
                    ) : (
                        <FiSearch className="h-4 w-4" />
                    )}
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowCustomInput(false)}
                    disabled={isLoadingState}
                    className="h-8 border-zinc-700 hover:bg-zinc-800"
                >
                    <FiX className="h-4 w-4" />
                </Button>
            </div>
        );
    }

    return (
        <div className="flex items-center gap-1.5">
            <DropdownMenu open={dropdownOpen} onOpenChange={setDropdownOpen}>
                <DropdownMenuTrigger asChild>
                    <button
                        id="inline-wallet-selector-button"
                        className={cn(
                            'flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors',
                            !isLoadingState && 'hover:bg-zinc-800/80',
                            dropdownOpen && 'bg-zinc-800/80'
                        )}
                        disabled={isLoadingState}
                    >
                        {isLoadingState ? (
                            <FiLoader className="h-4 w-4 animate-spin text-violet-400" />
                        ) : coldkey ? (
                            <Identicon value={coldkey} size={20} className="shrink-0" />
                        ) : null}
                        <span className="text-sm font-medium">
                            {isLoadingState
                                ? 'Loading...'
                                : displayLabel ||
                                  (coldkey ? formatAddress(coldkey) : 'Select Wallet')}
                        </span>
                        {coldkey && displayLabel && (
                            <span className="text-muted-foreground font-mono text-sm sm:inline">
                                ({formatAddress(coldkey)})
                            </span>
                        )}
                        {!isLoadingState && (
                            <FiChevronDown
                                className={cn(
                                    'h-4 w-4 text-zinc-500 transition-transform',
                                    dropdownOpen && 'rotate-180'
                                )}
                            />
                        )}
                    </button>
                </DropdownMenuTrigger>

                <DropdownMenuContent
                    className="w-[320px] border-zinc-700 bg-zinc-900"
                    align="start"
                >
                    <DropdownMenuLabel className="flex items-center justify-between text-zinc-300">
                        <span>Connected Wallets</span>
                        <LocalBadge>{uniqueAccounts.length}</LocalBadge>
                    </DropdownMenuLabel>

                    {uniqueAccounts.length === 0 ? (
                        <DropdownMenuItem disabled className="text-zinc-500">
                            No connected wallets
                        </DropdownMenuItem>
                    ) : (
                        <DropdownMenuGroup>
                            {uniqueAccounts.map(account => (
                                <DropdownMenuItem
                                    key={getAccountKey(account)}
                                    onClick={() => handleAccountSelect(account.address)}
                                    className={cn(
                                        'cursor-pointer hover:bg-zinc-800',
                                        account.address === activeAddress &&
                                            'border-l-2 border-violet-500 bg-violet-500/10'
                                    )}
                                >
                                    <div className="flex w-full flex-col">
                                        <div className="flex w-full items-center gap-2">
                                            <Identicon value={account.address} size={16} />
                                            <span className="font-medium">
                                                {account.name || 'Unnamed'}
                                            </span>
                                            {account.address === activeAddress && (
                                                <LocalBadge className="ml-auto text-[10px]">
                                                    Active
                                                </LocalBadge>
                                            )}
                                        </div>
                                        <span className="text-muted-foreground font-mono text-xs">
                                            {formatAddress(account.address)}
                                        </span>
                                    </div>
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuGroup>
                    )}

                    {filteredSavedAddresses.length > 0 && (
                        <>
                            <DropdownMenuSeparator className="bg-zinc-700" />
                            <DropdownMenuLabel className="flex items-center justify-between text-zinc-300">
                                <span>Saved Addresses</span>
                                <LocalBadge>{filteredSavedAddresses.length}</LocalBadge>
                            </DropdownMenuLabel>
                            <DropdownMenuGroup>
                                {filteredSavedAddresses.map(item => (
                                    <DropdownMenuItem
                                        key={item.address}
                                        onClick={() => handleAccountSelect(item.address)}
                                        className={cn(
                                            'cursor-pointer hover:bg-zinc-800',
                                            item.address === activeAddress &&
                                                'border-l-2 border-violet-500 bg-violet-500/10'
                                        )}
                                    >
                                        <div className="flex w-full items-center justify-between">
                                            <div className="flex max-w-[90%] flex-col">
                                                <div className="flex items-center gap-2">
                                                    <Identicon value={item.address} size={16} />
                                                    <span className="font-medium">
                                                        {item.label || formatAddress(item.address)}
                                                    </span>
                                                </div>
                                                <span className="truncate text-xs text-zinc-500">
                                                    {item.label
                                                        ? formatAddress(item.address)
                                                        : item.address}
                                                </span>
                                            </div>
                                            <button
                                                onClick={e =>
                                                    removeFromSavedAddresses(item.address, e)
                                                }
                                                className="rounded p-1 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-300"
                                            >
                                                <FiX className="h-3 w-3" />
                                            </button>
                                        </div>
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuGroup>
                        </>
                    )}

                    <DropdownMenuSeparator className="bg-zinc-700" />
                    <DropdownMenuItem
                        onClick={() => {
                            setShowCustomInput(true);
                            setDropdownOpen(false);
                        }}
                        className="cursor-pointer text-violet-400 hover:bg-zinc-800 hover:text-violet-300"
                    >
                        <FiSearch className="mr-2 h-4 w-4" />
                        Search by address
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            {coldkey && !isLoadingState && (
                <>
                    <TooltipProvider delayDuration={0}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <button
                                    onClick={copyToClipboard}
                                    className="flex h-7 w-7 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300"
                                >
                                    {isCopied ? (
                                        <FiCheck className="h-3.5 w-3.5 text-emerald-400" />
                                    ) : (
                                        <FiCopy className="size-icon-md" />
                                    )}
                                </button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">
                                {isCopied ? 'Copied!' : 'Copy address'}
                            </TooltipContent>
                        </Tooltip>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Link
                                    href={`/map?address=${coldkey}`}
                                    onClick={handleMapClick}
                                    className="flex h-7 w-7 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300"
                                >
                                    {isMapLoading ? (
                                        <FiLoader className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <FiGitBranch className="size-icon-md" />
                                    )}
                                </Link>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">View in Map</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <button
                                    onClick={() => setHideValues(!hideValues)}
                                    className={cn(
                                        'flex h-7 w-7 items-center justify-center rounded transition-colors hover:bg-zinc-800',
                                        hideValues
                                            ? 'text-amber-400'
                                            : 'text-zinc-500 hover:text-zinc-300'
                                    )}
                                >
                                    {hideValues ? (
                                        <FiEyeOff className="size-icon-md" />
                                    ) : (
                                        <FiEye className="size-icon-md" />
                                    )}
                                </button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">
                                {hideValues ? 'Show values' : 'Hide values'}
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </>
            )}
        </div>
    );
}
