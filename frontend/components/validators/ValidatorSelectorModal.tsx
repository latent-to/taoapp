'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { FiSearch, FiLoader, FiArrowDown, FiCheck, FiExternalLink } from 'react-icons/fi';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Validator, ValidatorStakeInfo } from '@/types';
import { fetchValidatorStakes } from '@/lib/tao-api-service';
import { formatNumber } from '@/lib/data-utils';
import { CopyButton } from '@/components/CopyButton';
import { AddressNameTag } from '@/components/ui/address-name-tag';
import { sortValidators, STAKE_DUST_THRESHOLD } from '@/lib/validator-utils';
import { TAO_APP_PARENT_HOTKEY, TAO_APP_VALIDATORS } from '@/lib/constants';
import { useTaoappValidatorAddress } from '@/lib/subtensor-utils';

/** Preferred validator names for default selection fallback (step 3) */
const FALLBACK_PREFERRED_NAMES = ['TAO.app', 'Owner14', 'Owner5'];

interface MergedValidator extends Validator {
    stake?: number;
    myStake?: number;
}

type SortColumn = 'apy' | 'myStake' | 'stake';

interface ValidatorSelectorModalProps {
    validators: Validator[];
    netuid: number;
    selectedValidator: string | null;
    onValidatorChange: (hotkey: string) => void;
    isLoading: boolean;
    userStakes?: Map<string, number>;
    sortBy?: 'apy' | 'myStake';
}

// APY values from /apy/alpha are already percentages (e.g. 6.9 means 6.9%),
// including sub-1% values, so no fraction heuristic here.
const formatApy = (value: number): string => {
    if (typeof value !== 'number' || isNaN(value)) return '0.00%';
    return `${value.toFixed(2)}%`;
};

function ValidatorHotkeyActions({ hotkey }: { hotkey: string }) {
    return (
        <span
            className="inline-flex items-center"
            onClick={e => e.stopPropagation()}
            onKeyDown={e => e.stopPropagation()}
        >
            <CopyButton value={hotkey} />
            <a
                href={`https://www.tao.app/validator/${hotkey}`}
                target="_blank"
                rel="noopener noreferrer"
                title="Open validator page"
                className="ml-1 rounded-md p-1 text-gray-500 transition hover:bg-gray-700/50"
            >
                <FiExternalLink className="size-icon-md" />
            </a>
        </span>
    );
}

export function ValidatorSelectorModal({
    validators,
    netuid,
    selectedValidator,
    onValidatorChange,
    isLoading,
    userStakes,
    sortBy = 'apy',
}: ValidatorSelectorModalProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [hideLowStake, setHideLowStake] = useState(true);
    // Root (netuid 0) serves the stake APR: a simple rate, the stake does not
    // compound (issue #1710). Every other subnet serves a compounded alpha APY.
    const rateLabel = netuid === 0 ? 'APR' : 'APY';
    const [userSort, setUserSort] = useState<{
        column: SortColumn;
        direction: 'asc' | 'desc';
    } | null>(null);
    const activeSort = userSort ?? { column: sortBy, direction: 'desc' };
    const [stakeValidators, setStakeValidators] = useState<ValidatorStakeInfo[]>([]);
    const [isStakeLoading, setIsStakeLoading] = useState(false);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const { data: taoAppValidatorAddress } = useTaoappValidatorAddress();

    // Fetch stake data when netuid changes
    useEffect(() => {
        if (netuid === -1) return;

        let cancelled = false;

        setStakeValidators([]);

        const fetchStakes = async () => {
            setIsStakeLoading(true);
            try {
                const stakes = await fetchValidatorStakes(netuid);
                if (!cancelled) {
                    setStakeValidators(stakes);
                }
            } catch (error) {
                if (!cancelled) {
                    console.error('Error fetching validator stakes:', error);
                }
            } finally {
                if (!cancelled) {
                    setIsStakeLoading(false);
                }
            }
        };

        fetchStakes();

        return () => {
            cancelled = true;
        };
    }, [netuid]);

    // Build merged validator list: stakes as primary source, enriched with APY from props
    const mergedValidators: MergedValidator[] = useMemo(() => {
        // Build APY lookup from validators prop
        const apyMap = new Map<string, { name: string; apy: number }>();
        for (const v of validators) {
            apyMap.set(v.hotkey, { name: v.name, apy: v.apy });
        }

        // Build set of hotkeys already in the stakes list
        const stakeHotkeys = new Set(stakeValidators.map(s => s.hotkey));

        // Primary: all validators from stakes endpoint, enriched with APY and myStake
        const fromStakes: MergedValidator[] = stakeValidators.map(s => {
            const apyData = apyMap.get(s.hotkey);
            // Prefer the APY source name if it has a real name, otherwise use stake name
            const stakeName =
                s.name ||
                `${s.hotkey.substring(0, 6)}...${s.hotkey.substring(s.hotkey.length - 6)}`;
            const name = apyData?.name && !apyData.name.includes('...') ? apyData.name : stakeName;
            return {
                hotkey: s.hotkey,
                name,
                apy: apyData?.apy ?? 0,
                stake: s.stake,
                myStake: userStakes?.get(s.hotkey),
            };
        });

        // Secondary: validators from APY prop that are NOT in the stakes list (e.g. Latent Holdings)
        const fromApyOnly: MergedValidator[] = validators
            .filter(v => !stakeHotkeys.has(v.hotkey))
            .map(v => ({
                hotkey: v.hotkey,
                name: v.name,
                apy: v.apy,
                stake: undefined,
                myStake: userStakes?.get(v.hotkey),
            }));

        const result = [...fromStakes, ...fromApyOnly];
        if (sortBy === 'myStake' && userStakes) {
            const knownHotkeys = new Set(result.map(v => v.hotkey));
            // Chain balances may include hotkeys not yet present in either indexer feed.
            for (const [hotkey, myStake] of userStakes) {
                if (myStake > 0 && !knownHotkeys.has(hotkey)) {
                    result.push({
                        hotkey,
                        name: `${hotkey.slice(0, 6)}...${hotkey.slice(-6)}`,
                        apy: 0,
                        stake: undefined,
                        myStake,
                    });
                }
            }
        }
        const sorted = sortValidators(result);
        if (sortBy === 'myStake') {
            sorted.sort((a, b) => {
                const aStake = a.myStake ?? 0;
                const bStake = b.myStake ?? 0;
                if (aStake !== bStake) return bStake - aStake;

                // Prefer this exact TAOApp hotkey only among zero-balance validators.
                if (aStake === 0) {
                    return (
                        Number(b.hotkey === TAO_APP_PARENT_HOTKEY) -
                        Number(a.hotkey === TAO_APP_PARENT_HOTKEY)
                    );
                }
                return 0;
            });
        }
        return sorted;
    }, [validators, stakeValidators, userStakes, sortBy]);

    // Determine featured validator hotkey for default selection
    const featuredHotkey = useMemo(() => {
        if (mergedValidators.length === 0) return null;
        if (sortBy === 'myStake') return mergedValidators[0].hotkey;

        // 1. User has stake → pick the user-staked validator with highest total stake
        if (userStakes && userStakes.size > 0) {
            const userStakedValidators = mergedValidators.filter(v => {
                const us = userStakes.get(v.hotkey) ?? 0;
                return us > STAKE_DUST_THRESHOLD;
            });
            if (userStakedValidators.length > 0) {
                const best = userStakedValidators.reduce((a, b) =>
                    (b.stake ?? 0) > (a.stake ?? 0) ? b : a
                );
                return best.hotkey;
            }
        }

        // 2. No user stake → look for "Latent Holdings" (by name or fetched taoapp validator address)
        const latent = mergedValidators.find(
            v => v.name.includes('Latent Holdings') || v.hotkey === taoAppValidatorAddress
        );
        if (latent) return latent.hotkey;

        // 3. Fallback preferred → TAO.app / Owner14 / Owner5 with highest total stake
        const fallbackCandidates = mergedValidators.filter(v =>
            FALLBACK_PREFERRED_NAMES.some(n => v.name.includes(n))
        );
        if (fallbackCandidates.length > 0) {
            const best = fallbackCandidates.reduce((a, b) =>
                (b.stake ?? 0) > (a.stake ?? 0) ? b : a
            );
            return best.hotkey;
        }

        // 4. None of the above → first in list (highest APY)
        return mergedValidators[0].hotkey;
    }, [mergedValidators, userStakes, taoAppValidatorAddress, sortBy]);

    // Set default validator selection on initial load
    useEffect(() => {
        if (mergedValidators.length > 0 && !selectedValidator && featuredHotkey) {
            onValidatorChange(featuredHotkey);
        }
    }, [mergedValidators, selectedValidator, onValidatorChange, featuredHotkey]);

    // Focus search input when modal opens
    useEffect(() => {
        if (isOpen) {
            setTimeout(() => {
                searchInputRef.current?.focus();
            }, 100);
        } else {
            setSearch('');
        }
    }, [isOpen]);

    const filteredValidators = useMemo(() => {
        let list = mergedValidators;

        const searchTerm = search.trim().toLowerCase();
        const brandQuery = searchTerm === 'tao.app' || searchTerm === 'tao app';

        if (hideLowStake) {
            // Always keep the selected validator visible. A TAO.app search also
            // keeps TAO.app-named and listed hotkeys whose stake is under the dust
            // threshold, so the low-stake parent can be found by name.
            list = list.filter(
                v =>
                    (v.stake ?? 0) >= STAKE_DUST_THRESHOLD ||
                    v.hotkey === selectedValidator ||
                    (sortBy === 'myStake' &&
                        ((v.myStake ?? 0) > 0 || v.hotkey === TAO_APP_PARENT_HOTKEY)) ||
                    (brandQuery &&
                        (v.name.toLowerCase().includes(searchTerm) ||
                            TAO_APP_VALIDATORS.includes(v.hotkey)))
            );
        }

        if (searchTerm) {
            list = list.filter(
                v =>
                    v.name.toLowerCase().includes(searchTerm) ||
                    v.hotkey.toLowerCase().includes(searchTerm) ||
                    (brandQuery && TAO_APP_VALIDATORS.includes(v.hotkey))
            );
        }

        if (userSort) {
            return [...list].sort((a, b) => {
                const aValue = a[userSort.column] ?? 0;
                const bValue = b[userSort.column] ?? 0;
                if (aValue !== bValue) {
                    return userSort.direction === 'desc' ? bValue - aValue : aValue - bValue;
                }
                if (userSort.column === 'myStake' && aValue === 0) {
                    return (
                        Number(b.hotkey === TAO_APP_PARENT_HOTKEY) -
                        Number(a.hotkey === TAO_APP_PARENT_HOTKEY)
                    );
                }
                return 0;
            });
        }

        // Keep the default featured placement until the user explicitly chooses a sort.
        if (sortBy !== 'myStake' && !searchTerm && featuredHotkey) {
            const idx = list.findIndex(v => v.hotkey === featuredHotkey);
            if (idx > 0) {
                list = [list[idx], ...list.slice(0, idx), ...list.slice(idx + 1)];
            }
        }

        return list;
    }, [
        mergedValidators,
        search,
        hideLowStake,
        featuredHotkey,
        selectedValidator,
        sortBy,
        userSort,
    ]);

    const selectedValidatorDetails = selectedValidator
        ? mergedValidators.find(v => v.hotkey === selectedValidator)
        : null;

    const isInitialLoading = (isLoading || isStakeLoading) && mergedValidators.length === 0;

    if (isInitialLoading) {
        return (
            <div className="border-border mt-2 border-t pt-2">
                <div className="flex items-center justify-between">
                    <span className="text-muted-foreground mr-2 text-xs">Validator</span>
                    <div className="flex-1">
                        <div className="text-muted-foreground border-border bg-background/50 flex items-center justify-center rounded border py-2 text-xs">
                            <FiLoader className="size-icon-sm mr-1 animate-spin" />
                            Loading validators...
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    if (!isLoading && !isStakeLoading && mergedValidators.length === 0) {
        return (
            <div className="border-border mt-2 border-t pt-2">
                <div className="flex items-center justify-between">
                    <span className="text-muted-foreground mr-2 text-xs">Validator</span>
                    <div className="flex-1">
                        <div className="text-muted-foreground border-border bg-background/50 rounded border py-2 text-center text-xs">
                            No validators available
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="border-border mt-2 border-t pt-2">
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground mr-2 text-xs">Validator</span>
                <div className="flex-1">
                    {/* Trigger button */}
                    <button
                        type="button"
                        onClick={() => setIsOpen(true)}
                        className="border-border bg-background/50 hover:bg-muted/50 flex h-7 w-full items-center justify-between rounded border px-2 text-sm transition-colors"
                    >
                        {selectedValidator && selectedValidatorDetails ? (
                            <div className="flex w-full items-center justify-between">
                                <span className="mr-2 flex min-w-0 items-center gap-1">
                                    {/* Unnamed validators may still carry an account label */}
                                    {selectedValidatorDetails.name.includes('...') && (
                                        <AddressNameTag
                                            address={selectedValidatorDetails.hotkey}
                                            className="max-w-[120px]"
                                        />
                                    )}
                                    <span
                                        className={`${selectedValidatorDetails.name.includes('...') ? 'font-mono text-xs' : 'text-xs font-medium'} max-w-[120px] truncate`}
                                    >
                                        {selectedValidatorDetails.name}
                                    </span>
                                </span>
                                {selectedValidatorDetails.apy > 0 && (
                                    <span className="text-muted-foreground text-xs">
                                        {rateLabel}: {formatApy(selectedValidatorDetails.apy)}
                                    </span>
                                )}
                            </div>
                        ) : (
                            <span className="text-muted-foreground text-xs">
                                Select a validator
                            </span>
                        )}
                        <FiArrowDown className="size-icon-md text-muted-foreground" />
                    </button>

                    {/* Modal */}
                    <Dialog open={isOpen} onOpenChange={setIsOpen}>
                        <DialogContent className="bg-background max-h-[80vh] w-full max-w-[676px] gap-0 overflow-hidden p-0">
                            <DialogHeader className="px-4 pt-4 pb-3">
                                <DialogTitle className="text-sm font-medium">
                                    Select Validator
                                </DialogTitle>
                                <DialogDescription className="sr-only">
                                    Search and select a validator
                                </DialogDescription>
                            </DialogHeader>

                            {/* Search and Hide low-stake toggle */}
                            <div className="px-4 py-3">
                                <div className="flex items-center gap-3">
                                    <div className="relative flex-1">
                                        <FiSearch className="size-icon-md text-muted-foreground absolute top-1/2 left-3 -translate-y-1/2" />
                                        <input
                                            ref={searchInputRef}
                                            type="text"
                                            placeholder="Search by name or hotkey..."
                                            className="border-border bg-muted/30 focus:ring-primary h-8 w-full rounded border py-1 pr-3 pl-9 text-xs focus:ring-1 focus:outline-none"
                                            value={search}
                                            onChange={e => setSearch(e.target.value)}
                                        />
                                    </div>
                                    <label
                                        htmlFor="validator-modal-hide-low-stake"
                                        className="text-muted-foreground flex shrink-0 cursor-pointer items-center gap-2 text-xs"
                                    >
                                        <Checkbox
                                            id="validator-modal-hide-low-stake"
                                            checked={hideLowStake}
                                            onCheckedChange={checked =>
                                                setHideLowStake(checked === true)
                                            }
                                        />
                                        Hide low-stake validators
                                    </label>
                                </div>
                            </div>

                            {/* Column headers */}
                            <div className="border-border text-muted-foreground flex items-center border-b px-4 py-2 text-xs">
                                <span className="flex-1">Validator</span>
                                {(['myStake', 'apy', 'stake'] as const).map(column => {
                                    if (column === 'myStake' && userStakes === undefined)
                                        return null;
                                    const label =
                                        column === 'myStake'
                                            ? 'My Stake'
                                            : column === 'apy'
                                              ? rateLabel
                                              : 'Stake';
                                    const isActive = activeSort.column === column;
                                    const nextDirection =
                                        isActive && activeSort.direction === 'desc'
                                            ? 'asc'
                                            : 'desc';
                                    return (
                                        <button
                                            key={column}
                                            type="button"
                                            className={`hover:text-foreground inline-flex shrink-0 items-center justify-end gap-1 ${column === 'apy' ? 'w-20' : 'w-24'} ${isActive ? 'text-foreground' : ''}`}
                                            aria-label={`Sort by ${label} ${nextDirection === 'asc' ? 'ascending' : 'descending'}`}
                                            onClick={() =>
                                                setUserSort({ column, direction: nextDirection })
                                            }
                                        >
                                            {label}
                                            {column === 'stake' && isStakeLoading && (
                                                <FiLoader
                                                    aria-hidden="true"
                                                    className="size-icon-md animate-spin"
                                                />
                                            )}
                                            {isActive && (
                                                <FiArrowDown
                                                    aria-hidden="true"
                                                    className={`h-3 w-3 ${activeSort.direction === 'asc' ? 'rotate-180' : ''}`}
                                                />
                                            )}
                                        </button>
                                    );
                                })}
                            </div>

                            {/* Validator list */}
                            <div className="max-h-[50vh] overflow-y-auto">
                                {isStakeLoading && filteredValidators.length === 0 ? (
                                    <div className="text-muted-foreground flex items-center justify-center gap-2 py-8 text-center text-xs">
                                        <FiLoader className="h-4 w-4 animate-spin" />
                                        Loading validators...
                                    </div>
                                ) : filteredValidators.length === 0 ? (
                                    <div className="text-muted-foreground py-8 text-center text-xs">
                                        {search.trim()
                                            ? 'No validators match your search'
                                            : hideLowStake
                                              ? 'No validators match. Try disabling the filter.'
                                              : 'No validators available'}
                                    </div>
                                ) : (
                                    filteredValidators.map(validator => {
                                        const isSelected = selectedValidator === validator.hotkey;

                                        return (
                                            <div
                                                key={validator.hotkey}
                                                role="button"
                                                aria-pressed={isSelected}
                                                tabIndex={0}
                                                onClick={() => {
                                                    onValidatorChange(validator.hotkey);
                                                    setIsOpen(false);
                                                }}
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter' || e.key === ' ') {
                                                        e.preventDefault();
                                                        onValidatorChange(validator.hotkey);
                                                        setIsOpen(false);
                                                    }
                                                }}
                                                className={`hover:bg-muted/50 flex w-full cursor-pointer items-center px-4 py-2.5 text-left transition-colors ${
                                                    isSelected ? 'bg-muted/30' : ''
                                                }`}
                                            >
                                                {/* Check mark */}
                                                <div className="w-icon-md mr-2 shrink-0">
                                                    {isSelected && (
                                                        <FiCheck className="size-icon-sm text-up" />
                                                    )}
                                                </div>

                                                {/* Name and hotkey */}
                                                <div className="min-w-0 flex-1">
                                                    <div
                                                        className={`flex items-center gap-1 text-xs ${
                                                            validator.name.includes('...')
                                                                ? 'text-muted-foreground font-mono'
                                                                : 'font-medium'
                                                        }`}
                                                    >
                                                        {validator.name.includes('...') && (
                                                            <AddressNameTag
                                                                address={validator.hotkey}
                                                            />
                                                        )}
                                                        <span className="truncate">
                                                            {validator.name}
                                                        </span>
                                                        {isSelected && (
                                                            <span className="shrink-0 rounded bg-green-500/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-green-700 dark:text-green-400">
                                                                Selected
                                                            </span>
                                                        )}
                                                        {validator.name.includes('...') && (
                                                            <ValidatorHotkeyActions
                                                                hotkey={validator.hotkey}
                                                            />
                                                        )}
                                                    </div>
                                                    {!validator.name.includes('...') && (
                                                        <div className="text-muted-foreground mt-0.5 flex items-center font-mono text-[10px]">
                                                            <span>
                                                                {validator.hotkey.substring(0, 8)}
                                                                ...
                                                                {validator.hotkey.substring(
                                                                    validator.hotkey.length - 8
                                                                )}
                                                            </span>
                                                            <ValidatorHotkeyActions
                                                                hotkey={validator.hotkey}
                                                            />
                                                        </div>
                                                    )}
                                                </div>

                                                {/* My Stake */}
                                                {userStakes !== undefined && (
                                                    <div className="w-24 shrink-0 text-right text-xs">
                                                        {validator.myStake !== undefined &&
                                                        validator.myStake > 0 ? (
                                                            <span>
                                                                {formatNumber(validator.myStake)}
                                                            </span>
                                                        ) : (
                                                            <span>-</span>
                                                        )}
                                                    </div>
                                                )}

                                                {/* APY */}
                                                <div className="w-20 shrink-0 text-right text-xs">
                                                    {validator.apy > 0 ? (
                                                        <span className="text-up">
                                                            {formatApy(validator.apy)}
                                                        </span>
                                                    ) : (
                                                        <span>-</span>
                                                    )}
                                                </div>

                                                {/* Stake */}
                                                <div className="w-24 shrink-0 text-right text-xs">
                                                    {isStakeLoading ? (
                                                        <span>...</span>
                                                    ) : validator.stake !== undefined ? (
                                                        <span>{formatNumber(validator.stake)}</span>
                                                    ) : (
                                                        <span>-</span>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </DialogContent>
                    </Dialog>
                </div>
            </div>
        </div>
    );
}
