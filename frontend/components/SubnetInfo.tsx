'use client';

import React, { Suspense, use, useState, useEffect } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { TaoSymbol } from '@/components/ui/tao-symbol';
import { FiGlobe, FiGithub } from 'react-icons/fi';
import { CopyButton } from '@/components/CopyButton';
import { SubnetScreenerItem, SubnetIdentityChange, SubnetRead } from '@/types';
import { useSubnetContext } from '@/context/subnet-context';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { RAO_PER_TAO } from '@/lib/subtensor-utils';
import { AddressDisplay } from '@/components/ui/address-display';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { EMPTY_IDENTITY_CHANGES } from '@/lib/subnet-decorative';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { useOwnerPayload } from '@/hooks/use-owner-payload';
import { detectPayloadVersion } from '@/lib/subnet-identity/codec';
import { OwnerPayloadChips } from '@/components/overview/ui/OwnerPayloadLinks';

interface SubnetInfoProps {
    subnetInfo: SubnetScreenerItem;
    registration_cost: number;
    /** Name history. Unwrapped in the name-history column so the stats stay up. */
    identityChanges?: Promise<SubnetRead<SubnetIdentityChange[]>>;
}

// Track which fields have changed and should flash
interface ChangedFields {
    [key: string]: 'positive' | 'negative' | 'neutral';
}

// Type safe field accessor to avoid TypeScript errors
const getFieldValue = (obj: SubnetScreenerItem, field: keyof SubnetScreenerItem) => {
    return obj[field];
};

// Utility function to format numbers with K/M/B suffixes
const formatNumber = (
    value: number,
    isPrice = false,
    isRegistrationCost = false,
    decimals = 2
): string => {
    if (value === 0) return '0';

    const absValue = Math.abs(value);
    const sign = value < 0 ? '-' : '';

    // Special handling for price and registration cost - keep more decimals
    if (isPrice || isRegistrationCost) {
        if (absValue >= 1e9) {
            return `${sign}${(absValue / 1e9).toFixed(decimals)}B`;
        } else if (absValue >= 1e6) {
            return `${sign}${(absValue / 1e6).toFixed(decimals)}M`;
        } else if (absValue >= 1e3) {
            return `${sign}${(absValue / 1e3).toFixed(decimals)}K`;
        } else {
            return `${sign}${absValue.toFixed(isPrice ? 5 : decimals)}`;
        }
    }

    // For other values: no decimals under 1M, 2 decimals for 1M+
    if (absValue >= 1e9) {
        return `${sign}${(absValue / 1e9).toFixed(decimals)}B`;
    } else if (absValue >= 1e6) {
        return `${sign}${(absValue / 1e6).toFixed(decimals)}M`;
    } else if (absValue >= 1e3) {
        return `${sign}${(absValue / 1e3).toFixed(decimals)}K`;
    } else {
        return `${sign}${absValue.toFixed(0)}`;
    }
};

const MARKET_CAP_FIELDS = [
    {
        field: 'circulating_market_cap_tao',
        label: 'Circ. Market Cap',
        tooltip: 'Circulating Market Cap: staked Alpha × Price',
    },
    {
        field: 'total_market_cap_tao',
        label: 'Total Market Cap',
        tooltip:
            'Total Market Cap: (pool + staked + protocol-owned Alpha) × Price. Burned Alpha is not included.',
    },
] as const;

function SubnetNameHistory({
    identityChanges,
}: {
    identityChanges: Promise<SubnetRead<SubnetIdentityChange[]>>;
}) {
    const loaded = use(identityChanges);
    if (loaded.status === 'error') {
        return (
            <div className="bg-muted/10 rounded p-2">
                <div className="text-muted-foreground mb-1.5 text-xs font-medium">NAME HISTORY</div>
                <div className="text-muted-foreground py-2 text-center text-xs">
                    {loaded.message}
                </div>
            </div>
        );
    }
    const changes = loaded.data;
    return (
        <div className="bg-muted/10 rounded p-2">
            <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                NAME HISTORY
                {changes.length > 4 && (
                    <span className="text-muted-foreground ml-1 text-[10px] font-normal">
                        (showing 4/{changes.length})
                    </span>
                )}
            </div>
            {changes.length === 0 ? (
                <div className="text-muted-foreground py-2 text-center text-xs">
                    No name history found
                </div>
            ) : (
                <div className="space-y-1">
                    {changes
                        .filter(change => change.sn_info && typeof change.sn_info === 'object')
                        .slice(0, 4)
                        .map((change, index) => {
                            const isFirst = index === 0;
                            const blockNumber = change.block;
                            const subnetName = change.sn_name || 'Unknown';
                            const snInfo = change.sn_info;
                            const logoUrl = snInfo.logo_url || snInfo.logoUrl;
                            const subnetUrl = snInfo.url || snInfo.subnetUrl || snInfo.subnet_url;
                            const githubRepo =
                                snInfo.github || snInfo.githubRepo || snInfo.github_repo;

                            return (
                                <div
                                    key={`${blockNumber}-${index}`}
                                    className={cn(
                                        'border-primary/20 bg-background/50 relative rounded border p-1.5 transition-all',
                                        isFirst && 'border-primary/40 shadow-primary/20 shadow-sm'
                                    )}
                                >
                                    {isFirst && (
                                        <div className="absolute -top-1 -right-1 rounded bg-green-500/90 px-1 py-0.5 text-[8px] font-semibold text-white shadow-sm">
                                            Current
                                        </div>
                                    )}

                                    <div className="space-y-0.5">
                                        {subnetName && (
                                            <div className="text-primary flex items-center gap-1">
                                                {logoUrl && (
                                                    <img
                                                        src={logoUrl}
                                                        alt={subnetName}
                                                        className="h-3 w-3 rounded-sm object-contain"
                                                        onError={e => {
                                                            e.currentTarget.style.display = 'none';
                                                        }}
                                                    />
                                                )}
                                                <span className="text-[11px] font-semibold">
                                                    {subnetName}
                                                </span>
                                            </div>
                                        )}
                                        <div className="flex items-center justify-between">
                                            <Link
                                                href={`/block/${blockNumber}`}
                                                className="text-primary/70 hover:text-primary font-mono text-[9px] transition-colors hover:underline"
                                            >
                                                Block #{blockNumber.toLocaleString()}
                                            </Link>
                                            <div className="flex items-center gap-0.5">
                                                {subnetUrl && (
                                                    <TooltipProvider delayDuration={0}>
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <a
                                                                    href={
                                                                        subnetUrl.startsWith('http')
                                                                            ? subnetUrl
                                                                            : `https://${subnetUrl}`
                                                                    }
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                    className="hover:bg-primary/20 text-primary/70 hover:text-primary rounded p-0.5 transition-colors"
                                                                >
                                                                    <FiGlobe size={11} />
                                                                </a>
                                                            </TooltipTrigger>
                                                            <TooltipContent
                                                                side="bottom"
                                                                className="max-w-xs truncate"
                                                            >
                                                                {subnetUrl}
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    </TooltipProvider>
                                                )}
                                                {githubRepo && (
                                                    <TooltipProvider delayDuration={0}>
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <a
                                                                    href={
                                                                        githubRepo.startsWith(
                                                                            'http'
                                                                        )
                                                                            ? githubRepo
                                                                            : `https://${githubRepo}`
                                                                    }
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                    className="hover:bg-primary/20 text-primary/70 hover:text-primary rounded p-0.5 transition-colors"
                                                                >
                                                                    <FiGithub size={11} />
                                                                </a>
                                                            </TooltipTrigger>
                                                            <TooltipContent
                                                                side="bottom"
                                                                className="max-w-xs truncate"
                                                            >
                                                                {githubRepo}
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    </TooltipProvider>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                </div>
            )}
        </div>
    );
}

export default function SubnetInfo({
    subnetInfo: initialSubnetInfo,
    registration_cost,
    identityChanges = EMPTY_IDENTITY_CHANGES,
}: SubnetInfoProps) {
    const { data: taoMetrics } = useTaoMetricsQuery();
    const { showInUSD, setShowInUSD } = useGlobalSettings();
    const [changedFields, setChangedFields] = useState<ChangedFields>({});
    // Track previous state of subnet info for comparison - initialize with a copy to avoid reference issues
    const [prevSubnetInfo, setPrevSubnetInfo] = useState<SubnetScreenerItem>({
        ...initialSubnetInfo,
    });
    // Add reset timer ref to prevent multiple timers from conflicting
    const resetTimerRef = React.useRef<NodeJS.Timeout | null>(null);

    const { subnetScreenerItems } = useSubnetContext();
    const currentSubnetInfo =
        subnetScreenerItems.find(
            (s: SubnetScreenerItem) => s.netuid === initialSubnetInfo.netuid
        ) || initialSubnetInfo;

    // Chain supply figures from the screener row, not from the holders list:
    // total_alpha_staked is TotalAlphaStaked, and alpha_burned is the chain's
    // own AlphaAssets.AlphaBurned counter. The old alpha_out − Σ holders stake
    // left SubnetProtocolAlpha in the "burned" figure and ran from a
    // metagraph-derived staked total that lags the chain (issue #1462).
    // Both are null until the API emits them. Not alpha_circ: that falls back
    // to alpha_out while the staked total is unknown, which would put the
    // burned alpha back into "Users Owned". An unknown figure renders as N/A
    // (staked, circulating, ADR) or hides the row (burned); 0 stands for
    // unknown because a live subnet never has 0 staked alpha.
    const totalAlphaStaked = Number(currentSubnetInfo.total_alpha_staked ?? 0);
    const prevTotalAlphaStaked = Number(prevSubnetInfo.total_alpha_staked ?? 0);
    const alphaBurned = Math.max(0, Number(currentSubnetInfo.alpha_burned ?? 0));
    // ADR comes from the API as a ratio (issue #903): it needs the
    // protocol-owned alpha and the registration block, which only the screener
    // row has. Null until the API emits it; 0 is a real ratio for a subnet
    // nobody has staked into yet.
    const adr = currentSubnetInfo.adr ?? null;

    const buyVolume = Number(currentSubnetInfo.buy_volume_tao_1d) || 0;
    const sellVolume = Number(currentSubnetInfo.sell_volume_tao_1d) || 0;
    const totalVolumeForBar = buyVolume + sellVolume;

    const buyPercentage = totalVolumeForBar > 0 ? (buyVolume / totalVolumeForBar) * 100 : 0;
    const sellPercentage = totalVolumeForBar > 0 ? (sellVolume / totalVolumeForBar) * 100 : 0;

    // Alpha issuance share of the 21M cap
    const totalAlphaIssued =
        Number(currentSubnetInfo.alpha_in ?? 0) + Number(currentSubnetInfo.alpha_out ?? 0);
    const issuancePctOf21M = totalAlphaIssued > 0 ? (totalAlphaIssued / (21 * 1e6)) * 100 : 0;

    // Alpha circulating tokens and percent of 21M cap; unknown (N/A) while the
    // staked total is unknown rather than alpha_in alone.
    const alphaCirculatingTokens =
        totalAlphaStaked > 0
            ? Math.min(
                  totalAlphaStaked + Number(currentSubnetInfo.alpha_in ?? 0),
                  Number(currentSubnetInfo.alpha_out ?? 0) + Number(currentSubnetInfo.alpha_in ?? 0)
              )
            : 0;
    const alphaCirculatingPctOf21M =
        alphaCirculatingTokens > 0 ? (alphaCirculatingTokens / (21 * 1e6)) * 100 : 0;

    // Alpha burned percent of 21M cap
    const alphaBurnedPctOf21M =
        Number(alphaBurned) > 0 ? (Number(alphaBurned) / (21 * 1e6)) * 100 : 0;

    // Etao emission split: fractions of each block's Alpha emission. Null until
    // the API emits them; a real 0 % owner share (SN8) is 0, so test for null,
    // not for falsiness.
    const hasEmissionSplit =
        currentSubnetInfo.owner_emission != null &&
        currentSubnetInfo.validator_emission != null &&
        currentSubnetInfo.miner_emission != null;
    const formatShare = (share: number | null | undefined): string =>
        `${(Number(share) * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;

    // Keep track of the current subnet info values from last render
    useEffect(() => {
        // Create a deep copy by destructuring to avoid reference issues
        setPrevSubnetInfo({ ...currentSubnetInfo });
    }, []);

    // Handle resetting highlights with a separate effect to avoid conflicts
    useEffect(() => {
        // Only setup reset timer if we have changed fields
        if (Object.keys(changedFields).length > 0) {
            // Clear any existing timer to prevent stacking
            if (resetTimerRef.current) {
                clearTimeout(resetTimerRef.current);
            }

            // Set new timer
            resetTimerRef.current = setTimeout(() => {
                setChangedFields({});
            }, 2000);
        }

        // Cleanup timer on unmount or when changedFields changes
        return () => {
            if (resetTimerRef.current) {
                clearTimeout(resetTimerRef.current);
            }
        };
    }, [changedFields]);

    // Track changes in multiple fields and derived metrics
    useEffect(() => {
        const newChanges: ChangedFields = {};
        // Only use keys that exist on the SubnetScreenerItem type
        const fieldsToTrack = [
            'price',
            'tao_in',
            'alpha_in',
            'alpha_out',
            'total_volume_tao_1d',
            'buy_volume_tao_1d',
            'sell_volume_tao_1d',
            'net_volume_tao_24h',
            'circulating_market_cap_tao',
            'total_market_cap_tao',
        ] as Array<keyof SubnetScreenerItem>;

        fieldsToTrack.forEach(field => {
            const currentValue = getFieldValue(currentSubnetInfo, field);
            const previousValue = getFieldValue(prevSubnetInfo, field);

            if (currentValue !== previousValue) {
                if (typeof currentValue === 'number' && typeof previousValue === 'number') {
                    newChanges[field] =
                        currentValue > previousValue
                            ? 'positive'
                            : currentValue < previousValue
                              ? 'negative'
                              : 'neutral';
                }
            }
        });

        // Track changes to totalAlphaStaked directly
        if (totalAlphaStaked !== prevTotalAlphaStaked) {
            newChanges['totalAlphaStaked'] =
                totalAlphaStaked > prevTotalAlphaStaked
                    ? 'positive'
                    : totalAlphaStaked < prevTotalAlphaStaked
                      ? 'negative'
                      : 'neutral';
        }

        // Track derived metrics
        // Alpha Circulating
        const currentCirculating =
            totalAlphaStaked > 0
                ? Math.min(
                      totalAlphaStaked + currentSubnetInfo.alpha_in,
                      currentSubnetInfo.alpha_out + currentSubnetInfo.alpha_in
                  )
                : 0;
        const previousCirculating =
            prevTotalAlphaStaked > 0
                ? Math.min(
                      prevTotalAlphaStaked + prevSubnetInfo.alpha_in,
                      prevSubnetInfo.alpha_out + prevSubnetInfo.alpha_in
                  )
                : 0;
        if (currentCirculating !== previousCirculating) {
            newChanges['alphaCirculating'] =
                currentCirculating > previousCirculating
                    ? 'positive'
                    : currentCirculating < previousCirculating
                      ? 'negative'
                      : 'neutral';
        }

        // Alpha Issuance
        const currentIssuance = currentSubnetInfo.alpha_in + currentSubnetInfo.alpha_out;
        const previousIssuance = prevSubnetInfo.alpha_in + prevSubnetInfo.alpha_out;
        if (currentIssuance !== previousIssuance) {
            newChanges['alphaIssuance'] =
                currentIssuance > previousIssuance
                    ? 'positive'
                    : currentIssuance < previousIssuance
                      ? 'negative'
                      : 'neutral';
        }

        if (Object.keys(newChanges).length > 0) {
            setChangedFields(newChanges);
        }
    }, [currentSubnetInfo, totalAlphaStaked, prevTotalAlphaStaked, prevSubnetInfo]);

    // Update the previous values after each render
    useEffect(() => {
        // Use a timeout to ensure this runs after the comparison effect
        const updateTimer = setTimeout(() => {
            // Create a deep copy by destructuring to avoid reference issues
            setPrevSubnetInfo({ ...currentSubnetInfo });
        }, 100); // Slightly longer delay to ensure comparison happens first

        return () => clearTimeout(updateTimer);
    }, [currentSubnetInfo]);

    // Helper function to apply flash styling
    const getFlashStyle = (field: string) => {
        const changeState = changedFields[field];
        if (changeState === 'positive') return 'text-green-400';
        if (changeState === 'negative') return 'text-red-400';
        return '';
    };

    return (
        <div className="bg-card w-full rounded-lg p-2 sm:p-3">
            {/* Header */}
            <div className="mb-3 flex items-center justify-between">
                <h3 className="text-base font-bold sm:text-lg">Subnet Info</h3>
                <div className="overflow-hidden rounded-md border">
                    <button
                        type="button"
                        onClick={() => setShowInUSD(true)}
                        className={cn(
                            'px-2 py-1 text-xs transition-colors',
                            showInUSD
                                ? 'bg-primary text-primary-foreground'
                                : 'bg-background hover:bg-muted'
                        )}
                    >
                        $
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowInUSD(false)}
                        className={cn(
                            'px-2 py-1 text-xs transition-colors',
                            !showInUSD
                                ? 'bg-primary text-primary-foreground'
                                : 'bg-background hover:bg-muted'
                        )}
                    >
                        TAO
                    </button>
                </div>
            </div>

            {/* Main Grid Layout - Semantic grouping for better organization */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {/* Price & Valuation Card */}
                <div className="bg-muted/10 rounded p-2">
                    <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                        PRICE & VALUATION
                    </div>
                    <div className="space-y-1.5">
                        <div>
                            <div className="text-muted-foreground mb-0.5 flex items-center text-[10px]">
                                Price
                                <ClickableInfoTooltip
                                    buttonClassName="ml-0.5"
                                    iconSize={10}
                                    content="Current Alpha token price"
                                />
                            </div>
                            <div
                                className={`text-base font-bold ${getFlashStyle('price')} transition-colors duration-500`}
                            >
                                {currentSubnetInfo.tao_in ? (
                                    showInUSD && taoMetrics && taoMetrics.price ? (
                                        <>
                                            $
                                            {formatNumber(
                                                Number(currentSubnetInfo.price) * taoMetrics.price,
                                                true
                                            )}
                                        </>
                                    ) : (
                                        <>
                                            {formatNumber(Number(currentSubnetInfo.price), true)}{' '}
                                            <TaoSymbol />/{currentSubnetInfo.symbol}
                                        </>
                                    )
                                ) : (
                                    'N/A'
                                )}
                            </div>
                            <div className="text-muted-foreground mt-0.5 flex items-center justify-between text-[9px]">
                                <span>
                                    L:{' '}
                                    {Number.isFinite(currentSubnetInfo.atl_60d) &&
                                    currentSubnetInfo.atl_60d > 0 ? (
                                        showInUSD && taoMetrics && taoMetrics.price ? (
                                            `$${formatNumber(Number(currentSubnetInfo.atl_60d) * taoMetrics.price, false, true, 2)}`
                                        ) : (
                                            <>
                                                {formatNumber(
                                                    Number(currentSubnetInfo.atl_60d),
                                                    false,
                                                    true,
                                                    3
                                                )}{' '}
                                                <TaoSymbol />
                                            </>
                                        )
                                    ) : (
                                        'N/A'
                                    )}
                                </span>
                                <span>
                                    H:{' '}
                                    {Number.isFinite(currentSubnetInfo.ath_60d) &&
                                    currentSubnetInfo.ath_60d > 0 ? (
                                        showInUSD && taoMetrics && taoMetrics.price ? (
                                            `$${formatNumber(Number(currentSubnetInfo.ath_60d) * taoMetrics.price, false, true, 2)}`
                                        ) : (
                                            <>
                                                {formatNumber(
                                                    Number(currentSubnetInfo.ath_60d),
                                                    false,
                                                    true,
                                                    3
                                                )}{' '}
                                                <TaoSymbol />
                                            </>
                                        )
                                    ) : (
                                        'N/A'
                                    )}
                                </span>
                            </div>
                        </div>
                        <div className="grid grid-cols-1 gap-1.5 border-t pt-1 sm:grid-cols-2">
                            {MARKET_CAP_FIELDS.map(({ field, label, tooltip }) => {
                                const marketCapTao = currentSubnetInfo[field];
                                const marketCap =
                                    marketCapTao == null
                                        ? null
                                        : showInUSD && taoMetrics
                                          ? marketCapTao * taoMetrics.price
                                          : marketCapTao;
                                return (
                                    <div key={field}>
                                        <div className="text-muted-foreground mb-0.5 flex items-center text-[10px]">
                                            {label}
                                            <ClickableInfoTooltip
                                                buttonClassName="ml-0.5"
                                                iconSize={10}
                                                content={tooltip}
                                            />
                                        </div>
                                        <div className="flex items-center gap-1">
                                            <div
                                                className={`text-sm font-bold ${getFlashStyle(field)} transition-colors duration-500`}
                                            >
                                                {marketCap == null ? (
                                                    'N/A'
                                                ) : showInUSD && taoMetrics ? (
                                                    `$${formatNumber(marketCap)}`
                                                ) : (
                                                    <>
                                                        {formatNumber(marketCap)} <TaoSymbol />
                                                    </>
                                                )}
                                            </div>
                                            {marketCap != null && (
                                                <CopyButton value={String(marketCap)} />
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                            <div>
                                <div className="text-muted-foreground mb-0.5 flex items-center text-[10px]">
                                    FDV
                                    <ClickableInfoTooltip
                                        buttonClassName="ml-0.5"
                                        iconSize={10}
                                        content="Fully Diluted Valuation of all Alpha tokens"
                                    />
                                </div>
                                <div className="flex items-center gap-1">
                                    <div className="text-sm font-bold">
                                        {showInUSD && taoMetrics ? (
                                            `$${formatNumber(
                                                currentSubnetInfo.price *
                                                    (21 * 1e6 - alphaBurned) *
                                                    taoMetrics.price
                                            )}`
                                        ) : (
                                            <>
                                                {formatNumber(
                                                    currentSubnetInfo.price *
                                                        (21 * 1e6 - alphaBurned)
                                                )}{' '}
                                                <TaoSymbol />
                                            </>
                                        )}
                                    </div>
                                    <CopyButton
                                        value={
                                            showInUSD && taoMetrics
                                                ? String(
                                                      currentSubnetInfo.price *
                                                          (21 * 1e6 - alphaBurned) *
                                                          taoMetrics.price
                                                  )
                                                : String(
                                                      currentSubnetInfo.price *
                                                          (21 * 1e6 - alphaBurned)
                                                  )
                                        }
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Trading Volume & Liquidity Card */}
                <div className="bg-muted/10 space-y-1 rounded p-2">
                    <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                        TRADING VOLUME (24H)
                    </div>
                    <div className="flex items-end justify-between gap-2">
                        <div
                            className={`text-base font-bold ${getFlashStyle('total_volume_tao_1d')} transition-colors duration-500`}
                        >
                            {currentSubnetInfo.alpha_out ? (
                                showInUSD && taoMetrics?.price ? (
                                    `$${formatNumber(Number(currentSubnetInfo.total_volume_tao_1d) * taoMetrics.price)}`
                                ) : (
                                    <>
                                        {formatNumber(
                                            Number(currentSubnetInfo.total_volume_tao_1d)
                                        )}{' '}
                                        <TaoSymbol />
                                    </>
                                )
                            ) : (
                                'N/A'
                            )}
                        </div>
                        {typeof currentSubnetInfo.total_volume_pct_change === 'number' && (
                            <span
                                className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                                    currentSubnetInfo.total_volume_pct_change >= 0
                                        ? 'bg-green-500/10 text-green-500'
                                        : 'bg-red-500/10 text-red-500'
                                }`}
                                title="24H Volume Change"
                            >
                                {currentSubnetInfo.total_volume_pct_change >= 0 ? '+' : ''}
                                {currentSubnetInfo.total_volume_pct_change.toLocaleString('en-US', {
                                    maximumFractionDigits: 0,
                                })}
                                %
                            </span>
                        )}
                    </div>
                    <div className="space-y-0.5">
                        <div className="text-muted-foreground flex justify-between text-[10px]">
                            <span>
                                Buy:{' '}
                                {currentSubnetInfo.alpha_out ? (
                                    showInUSD && taoMetrics?.price ? (
                                        `$${formatNumber(buyVolume * taoMetrics.price)}`
                                    ) : (
                                        <>
                                            {formatNumber(buyVolume)} <TaoSymbol />
                                        </>
                                    )
                                ) : (
                                    'N/A'
                                )}
                            </span>
                            <span>
                                Sell:{' '}
                                {currentSubnetInfo.alpha_out ? (
                                    showInUSD && taoMetrics?.price ? (
                                        `$${formatNumber(sellVolume * taoMetrics.price)}`
                                    ) : (
                                        <>
                                            {formatNumber(sellVolume)} <TaoSymbol />
                                        </>
                                    )
                                ) : (
                                    'N/A'
                                )}
                            </span>
                        </div>
                        <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-700">
                            {totalVolumeForBar > 0 ? (
                                <>
                                    <div
                                        style={{ width: `${buyPercentage}%` }}
                                        className="h-full bg-green-500 transition-all duration-300 ease-in-out"
                                    ></div>
                                    <div
                                        style={{ width: `${sellPercentage}%` }}
                                        className="h-full bg-red-500 transition-all duration-300 ease-in-out"
                                    ></div>
                                </>
                            ) : (
                                <div className="h-full w-full bg-zinc-700"></div>
                            )}
                        </div>
                    </div>
                    <div className="border-t pt-1">
                        <div className="text-muted-foreground text-[10px]">Net Volume</div>
                        <div
                            className={`text-sm font-bold ${getFlashStyle('net_volume_tao_24h')} transition-colors duration-500`}
                        >
                            {currentSubnetInfo.alpha_out ? (
                                showInUSD && taoMetrics?.price ? (
                                    `$${formatNumber(Number(currentSubnetInfo.net_volume_tao_24h) * taoMetrics.price)}`
                                ) : (
                                    <>
                                        {formatNumber(Number(currentSubnetInfo.net_volume_tao_24h))}{' '}
                                        <TaoSymbol />
                                    </>
                                )
                            ) : (
                                'N/A'
                            )}
                        </div>
                    </div>

                    {/* Liquidity Section (combined in same card) */}
                    <div className="mt-3 border-t pt-2">
                        <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                            LIQUIDITY
                        </div>
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            <div>
                                <div className="text-muted-foreground mb-0.5 flex items-center text-[10px]">
                                    TAO
                                    <ClickableInfoTooltip
                                        buttonClassName="ml-0.5"
                                        iconSize={10}
                                        content="Amount of TAO in AMM pool"
                                    />
                                </div>
                                <div className="flex items-center gap-1">
                                    <TooltipProvider delayDuration={0}>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <div
                                                    className={`text-sm font-bold ${getFlashStyle('tao_in')} cursor-help transition-colors duration-500`}
                                                >
                                                    {currentSubnetInfo.tao_in ? (
                                                        showInUSD &&
                                                        taoMetrics &&
                                                        taoMetrics.price ? (
                                                            `$${formatNumber(Number(currentSubnetInfo.tao_in) * taoMetrics.price)}`
                                                        ) : (
                                                            <>
                                                                {formatNumber(
                                                                    Number(currentSubnetInfo.tao_in)
                                                                )}{' '}
                                                                <TaoSymbol />
                                                            </>
                                                        )
                                                    ) : (
                                                        'N/A'
                                                    )}
                                                </div>
                                            </TooltipTrigger>
                                            {currentSubnetInfo.tao_in && (
                                                <TooltipContent className="font-mono">
                                                    {currentSubnetInfo.tao_in}
                                                </TooltipContent>
                                            )}
                                        </Tooltip>
                                    </TooltipProvider>
                                    {currentSubnetInfo.tao_in && !showInUSD && (
                                        <CopyButton value={currentSubnetInfo.tao_in.toString()} />
                                    )}
                                </div>
                            </div>
                            <div>
                                <div className="text-muted-foreground mb-0.5 flex items-center text-[10px]">
                                    Alpha
                                    <ClickableInfoTooltip
                                        buttonClassName="ml-0.5"
                                        iconSize={10}
                                        content="Amount of Alpha tokens in AMM pool"
                                    />
                                </div>
                                <div className="flex items-center gap-1">
                                    <TooltipProvider delayDuration={0}>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <div
                                                    className={`text-sm font-bold ${getFlashStyle('alpha_in')} cursor-help transition-colors duration-500`}
                                                >
                                                    {currentSubnetInfo.alpha_in
                                                        ? showInUSD &&
                                                          taoMetrics &&
                                                          taoMetrics.price
                                                            ? `$${formatNumber(Number(currentSubnetInfo.alpha_in) * Number(currentSubnetInfo.price) * taoMetrics.price)}`
                                                            : `${formatNumber(Number(currentSubnetInfo.alpha_in))} ${currentSubnetInfo.symbol}`
                                                        : 'N/A'}
                                                </div>
                                            </TooltipTrigger>
                                            {currentSubnetInfo.alpha_in && (
                                                <TooltipContent className="font-mono">
                                                    {currentSubnetInfo.alpha_in}
                                                </TooltipContent>
                                            )}
                                        </Tooltip>
                                    </TooltipProvider>
                                    {currentSubnetInfo.alpha_in && !showInUSD && (
                                        <CopyButton value={currentSubnetInfo.alpha_in.toString()} />
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Token Economics Card */}
                <div className="bg-muted/10 rounded p-2">
                    <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                        TOKENOMICS
                    </div>
                    <div className="space-y-1.5">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="min-w-0">
                                <div className="text-muted-foreground mb-0.5 flex flex-wrap items-center gap-x-1 text-[10px]">
                                    <span className="flex items-center gap-0.5">
                                        Circulating
                                        <ClickableInfoTooltip
                                            buttonClassName=""
                                            iconSize={10}
                                            content="Circulating Alpha tokens"
                                        />
                                    </span>
                                    <span className="rounded bg-blue-500/10 px-1 py-0.5 text-[9px] font-semibold text-blue-400">
                                        {alphaCirculatingPctOf21M.toLocaleString('en-US', {
                                            maximumFractionDigits: 1,
                                        })}
                                        %
                                    </span>
                                </div>
                                <div className="flex items-center gap-1">
                                    <div
                                        className={`text-sm font-bold ${getFlashStyle('alphaCirculating')} transition-colors duration-500`}
                                    >
                                        {alphaCirculatingTokens > 0
                                            ? showInUSD && taoMetrics && taoMetrics.price
                                                ? `$${formatNumber(alphaCirculatingTokens * Number(currentSubnetInfo.price) * taoMetrics.price)}`
                                                : `${formatNumber(alphaCirculatingTokens)} ${currentSubnetInfo.symbol}`
                                            : 'N/A'}
                                    </div>
                                    {alphaCirculatingTokens > 0 && (
                                        <CopyButton
                                            value={
                                                showInUSD && taoMetrics?.price
                                                    ? String(
                                                          alphaCirculatingTokens *
                                                              Number(currentSubnetInfo.price) *
                                                              taoMetrics.price
                                                      )
                                                    : String(alphaCirculatingTokens)
                                            }
                                        />
                                    )}
                                </div>
                            </div>
                            <div className="min-w-0">
                                <div className="text-muted-foreground mb-0.5 flex flex-wrap items-center gap-x-1 text-[10px]">
                                    <span className="flex items-center gap-0.5">
                                        Issuance
                                        <ClickableInfoTooltip
                                            buttonClassName=""
                                            iconSize={10}
                                            content="Total Alpha tokens issued"
                                        />
                                    </span>
                                    <span className="rounded bg-blue-500/10 px-1 py-0.5 text-[9px] font-semibold text-blue-400">
                                        {issuancePctOf21M.toLocaleString('en-US', {
                                            maximumFractionDigits: 1,
                                        })}
                                        %
                                    </span>
                                </div>
                                <div className="flex items-center gap-1">
                                    <div
                                        className={`text-sm font-bold ${getFlashStyle('alphaIssuance')} transition-colors duration-500`}
                                    >
                                        {totalAlphaIssued > 0
                                            ? showInUSD && taoMetrics && taoMetrics.price
                                                ? `$${formatNumber(totalAlphaIssued * Number(currentSubnetInfo.price) * taoMetrics.price)}`
                                                : `${formatNumber(totalAlphaIssued)} ${currentSubnetInfo.symbol}`
                                            : 'N/A'}
                                    </div>
                                    {totalAlphaIssued > 0 && (
                                        <CopyButton
                                            value={
                                                showInUSD && taoMetrics?.price
                                                    ? String(
                                                          totalAlphaIssued *
                                                              Number(currentSubnetInfo.price) *
                                                              taoMetrics.price
                                                      )
                                                    : String(totalAlphaIssued)
                                            }
                                        />
                                    )}
                                </div>
                            </div>
                        </div>
                        <div className="grid grid-cols-1 gap-2 border-t pt-1 sm:grid-cols-2">
                            <div className="min-w-0">
                                <div className="text-muted-foreground mb-0.5 flex items-center text-[10px]">
                                    Users Owned
                                    <ClickableInfoTooltip
                                        buttonClassName="ml-0.5"
                                        iconSize={10}
                                        content="Alpha owned by users"
                                    />
                                </div>
                                <div className="flex items-center gap-1">
                                    <div
                                        className={`text-sm font-bold ${getFlashStyle('totalAlphaStaked')} transition-colors duration-500`}
                                    >
                                        {totalAlphaStaked > 0
                                            ? showInUSD && taoMetrics && taoMetrics.price
                                                ? `$${formatNumber(Number(totalAlphaStaked) * Number(currentSubnetInfo.price) * taoMetrics.price)}`
                                                : `${formatNumber(Number(totalAlphaStaked))} ${currentSubnetInfo.symbol}`
                                            : 'N/A'}
                                    </div>
                                    {totalAlphaStaked > 0 && (
                                        <CopyButton
                                            value={
                                                showInUSD && taoMetrics?.price
                                                    ? String(
                                                          Number(totalAlphaStaked) *
                                                              Number(currentSubnetInfo.price) *
                                                              taoMetrics.price
                                                      )
                                                    : String(totalAlphaStaked)
                                            }
                                        />
                                    )}
                                </div>
                            </div>
                            <div className="min-w-0">
                                <div className="text-muted-foreground mb-0.5 flex items-center text-[10px]">
                                    ADR
                                    <ClickableInfoTooltip
                                        buttonClassName="ml-0.5"
                                        iconSize={10}
                                        content="Alpha Distribution Ratio: Alpha held outside the pool (staked + protocol-owned) / Alpha in the liquidity pool, plus 1 for subnets registered from block 8334450."
                                    />
                                </div>
                                <div className="flex items-center gap-1">
                                    <div className="text-sm font-bold" data-testid="adr">
                                        {adr != null
                                            ? adr.toLocaleString('en-US', {
                                                  minimumFractionDigits: 2,
                                                  maximumFractionDigits: 2,
                                              })
                                            : 'N/A'}
                                    </div>
                                    {adr != null && <CopyButton value={adr.toFixed(4)} />}
                                </div>
                            </div>
                        </div>
                        {Number(alphaBurned) > 0 && (
                            <div className="border-t pt-1">
                                <div className="text-muted-foreground mb-0.5 flex flex-wrap items-center gap-x-1 text-[10px]">
                                    <span className="flex items-center gap-0.5">
                                        Burned
                                        <ClickableInfoTooltip
                                            buttonClassName=""
                                            iconSize={10}
                                            content="Alpha tokens burned, from the chain's per-subnet burn counter"
                                        />
                                    </span>
                                    <span className="rounded bg-red-500/10 px-1 py-0.5 text-[9px] font-semibold text-red-400">
                                        {alphaBurnedPctOf21M.toLocaleString('en-US', {
                                            maximumFractionDigits: 1,
                                        })}
                                        %
                                    </span>
                                </div>
                                <div className="flex items-center gap-1">
                                    <div className="text-sm font-bold">
                                        {showInUSD && taoMetrics && taoMetrics.price
                                            ? `$${formatNumber(Number(alphaBurned) * Number(currentSubnetInfo.price) * taoMetrics.price)}`
                                            : `${formatNumber(Number(alphaBurned))} ${currentSubnetInfo.symbol}`}
                                    </div>
                                    <CopyButton
                                        value={
                                            showInUSD && taoMetrics?.price
                                                ? String(
                                                      Number(alphaBurned) *
                                                          Number(currentSubnetInfo.price) *
                                                          taoMetrics.price
                                                  )
                                                : String(alphaBurned)
                                        }
                                    />
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Subnet Parameters & Owner Card */}
                <div className="bg-muted/10 rounded p-2">
                    <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                        PARAMETERS
                    </div>
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                            <div className="text-muted-foreground flex items-center text-[10px]">
                                Emission
                                <ClickableInfoTooltip
                                    buttonClassName="ml-0.5"
                                    iconSize={10}
                                    content="% of Block Reward emitted to the subnet"
                                />
                            </div>
                            <div className="text-sm font-bold">
                                {currentSubnetInfo.emission_pct
                                    ? `${currentSubnetInfo.emission_pct.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
                                    : 'N/A'}
                            </div>
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="text-muted-foreground flex items-center text-[10px]">
                                Root Prop
                                <ClickableInfoTooltip
                                    buttonClassName="ml-0.5"
                                    iconSize={10}
                                    content="Root TAO's weight in this subnet's emission. Root stakers receive min(validator share, 41% × this value) of each block's Alpha emission (see Root Share); that Alpha is sold for TAO."
                                />
                            </div>
                            <div className="text-sm font-bold">
                                {currentSubnetInfo.root_prop
                                    ? `${(currentSubnetInfo.root_prop * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`
                                    : 'N/A'}
                            </div>
                        </div>
                        <div>
                            <div className="flex items-center justify-between">
                                <div className="text-muted-foreground flex items-center text-[10px]">
                                    Emission Split
                                    <ClickableInfoTooltip
                                        buttonClassName="ml-0.5"
                                        iconSize={10}
                                        content={
                                            currentSubnetInfo.created_via_lease
                                                ? "Owner / Validator / Miner share of each block's Alpha emission. The subnet owner sets it (owner 0–33%, validator up to 50%, miner at least 33%). This subnet was created through a lease, so its owner share cannot drop below 18%."
                                                : "Owner / Validator / Miner share of each block's Alpha emission. The subnet owner sets it (owner 0–33%, validator up to 50%, miner at least 33%); 18 / 41 / 41 until the owner changes it."
                                        }
                                    />
                                    {currentSubnetInfo.created_via_lease && (
                                        <span
                                            className="bg-primary/10 text-primary ml-1 rounded px-1 py-0.5 text-[9px] font-semibold"
                                            title="Created through a lease: owner share floor 18%"
                                        >
                                            lease
                                        </span>
                                    )}
                                </div>
                                <div
                                    className="text-sm font-bold"
                                    title="Owner / Validator / Miner"
                                    data-testid="emission-split"
                                >
                                    {hasEmissionSplit
                                        ? `${formatShare(currentSubnetInfo.owner_emission)} / ${formatShare(currentSubnetInfo.validator_emission)} / ${formatShare(currentSubnetInfo.miner_emission)}`
                                        : 'N/A'}
                                </div>
                            </div>
                            {hasEmissionSplit && (
                                <div
                                    className="bg-muted mt-1 flex h-1 w-full overflow-hidden rounded"
                                    aria-hidden="true"
                                >
                                    <div
                                        className="bg-amber-400"
                                        style={{
                                            width: `${Number(currentSubnetInfo.owner_emission) * 100}%`,
                                        }}
                                    />
                                    <div
                                        className="bg-sky-400"
                                        style={{
                                            width: `${Number(currentSubnetInfo.validator_emission) * 100}%`,
                                        }}
                                    />
                                    <div
                                        className="bg-emerald-400"
                                        style={{
                                            width: `${Number(currentSubnetInfo.miner_emission) * 100}%`,
                                        }}
                                    />
                                </div>
                            )}
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="text-muted-foreground flex items-center text-[10px]">
                                Root Share
                                <ClickableInfoTooltip
                                    buttonClassName="ml-0.5"
                                    iconSize={10}
                                    content="Share of each block's Alpha emission paid to root TAO stakers: min(validator share, 41% × Root Prop), taken off the top of the validator share and sold for TAO. Capped means the root baseline exceeds the validator share, so this subnet's Alpha validators receive nothing."
                                />
                            </div>
                            <div
                                className="flex items-center gap-1 text-sm font-bold"
                                data-testid="root-share"
                            >
                                {currentSubnetInfo.root_share != null
                                    ? formatShare(currentSubnetInfo.root_share)
                                    : 'N/A'}
                                {currentSubnetInfo.root_capped && (
                                    <span
                                        className="rounded bg-red-500/10 px-1 py-0.5 text-[9px] font-semibold text-red-400"
                                        title="Root's baseline exceeds the validator share: Alpha validators receive nothing"
                                    >
                                        capped
                                    </span>
                                )}
                            </div>
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="text-muted-foreground flex items-center text-[10px]">
                                Reg. Cost
                                <ClickableInfoTooltip
                                    buttonClassName="ml-0.5"
                                    iconSize={10}
                                    content="Cost to register a miner or validator (neurons)"
                                />
                            </div>
                            <div className="text-sm font-bold">
                                {registration_cost ? (
                                    showInUSD && taoMetrics && taoMetrics.price ? (
                                        `$${formatNumber((registration_cost / RAO_PER_TAO) * taoMetrics.price, false, true)}`
                                    ) : (
                                        <>
                                            {formatNumber(
                                                registration_cost / RAO_PER_TAO,
                                                false,
                                                true
                                            )}{' '}
                                            <TaoSymbol />
                                        </>
                                    )
                                ) : (
                                    'N/A'
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Owner Section (combined in same card) */}
                    <div className="mt-3 border-t pt-2">
                        <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                            OWNER
                        </div>
                        <div className="flex flex-col">
                            <div>
                                <div className="text-muted-foreground mb-0.5 text-[10px]">
                                    Coldkey
                                </div>
                                <AddressDisplay
                                    address={currentSubnetInfo.owner_coldkey}
                                    copy
                                    avatar={14}
                                    textClassName="text-sm"
                                />
                            </div>
                            <div>
                                <div className="text-muted-foreground mb-0.5 text-[10px]">
                                    Hotkey
                                </div>
                                <AddressDisplay
                                    address={currentSubnetInfo.owner_hotkey}
                                    variant="hotkey"
                                    copy
                                    avatar={14}
                                    textClassName="text-sm"
                                />
                            </div>
                        </div>
                    </div>
                </div>

                <Suspense
                    fallback={
                        <div className="bg-muted/10 rounded p-2">
                            <div className="text-muted-foreground mb-1.5 text-xs font-medium">
                                NAME HISTORY
                            </div>
                            <LoadingSpinner size="sm" />
                        </div>
                    }
                >
                    <SubnetNameHistory identityChanges={identityChanges} />
                </Suspense>

                {/* Additional Info Card - Full Width */}
                <AdditionalInfoCard
                    netuid={currentSubnetInfo.netuid}
                    additional={currentSubnetInfo.additional ?? ''}
                />
            </div>
        </div>
    );
}

/**
 * `additional` is either free text or the compressed TAOAppv1 payload. Never
 * print the encoded blob. The card owns its own wrapper so it can disappear
 * entirely when there is nothing for it: `about` renders on the About tab and
 * `links` in the header, so a payload with only those must not leave an empty
 * ADDITIONAL INFO box behind.
 *
 * The string shown or decoded is the one `useOwnerPayload` resolved (chain
 * when it has been read, else screener), never the screener prop alone: after
 * an owner switches between a payload and plain text, a lagging screener must
 * not pick the old mode while the header and About tab already show the new
 * value. The prop only seeds the first paint.
 */
export function AdditionalInfoCard({ netuid, additional }: { netuid: number; additional: string }) {
    const { payload, additional: resolved, settled } = useOwnerPayload(netuid);
    const text = (resolved ?? additional).trim();
    const isPayload = detectPayloadVersion(text) !== null;

    let body: React.ReactNode;
    if (!text) {
        return null;
    } else if (!isPayload) {
        body = <div className="text-sm leading-relaxed break-words">{text}</div>;
    } else if (!settled) {
        return null; // decoding: nothing to show yet, no placeholder box
    } else if (!payload) {
        body = (
            <div className="text-muted-foreground text-sm italic">
                TAO.app payload (could not be displayed)
            </div>
        );
    } else if (payload.tagline || payload.category || payload.tags?.length) {
        body = (
            <div className="space-y-2">
                {payload.tagline && <div className="text-sm font-medium">{payload.tagline}</div>}
                <OwnerPayloadChips payload={payload} />
            </div>
        );
    } else {
        return null; // payload has only about/links, shown elsewhere
    }

    return (
        <div className="bg-muted/10 col-span-2 rounded p-2 sm:col-span-3 lg:col-span-4 xl:col-span-5">
            <div className="text-muted-foreground mb-1 text-xs font-medium">ADDITIONAL INFO</div>
            {body}
        </div>
    );
}
