'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
    FiCopy,
    FiCheck,
    FiCheckCircle,
    FiLayers,
    FiLoader,
    FiPlus,
    FiMinus,
    FiUser,
    FiUserPlus,
    FiUserMinus,
    FiSettings,
    FiShield,
    FiDollarSign,
    FiArrowRight,
    FiArrowLeft,
    FiRefreshCw,
    FiTrash2,
    FiX,
    FiLock,
    FiUnlock,
    FiKey,
    FiActivity,
    FiZap,
    FiClock,
    FiGitBranch,
    FiLink,
    FiTrendingUp,
    FiTrendingDown,
    FiPlay,
    FiPause,
    FiEdit,
    FiEye,
    FiToggleRight,
    FiSliders,
    FiTarget,
    FiFlag,
    FiGift,
    FiCpu,
    FiServer,
    FiGlobe,
    FiShuffle,
    FiLogOut,
    FiLogIn,
    FiPenTool,
} from 'react-icons/fi';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { fetchEventsForBlock } from '@/lib/tao-api-service';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { AddressDisplay } from '@/components/ui/address-display';

export type Event = Record<string, Date | number | boolean | string | null>;

interface EventsQuickViewProps {
    blockNumber: number;
    extrinsicIndex: number;
    cacheRef?: React.MutableRefObject<Map<number, Event[]>>;
}

export function EventsQuickView({ blockNumber, extrinsicIndex, cacheRef }: EventsQuickViewProps) {
    const router = useRouter();
    const cached = cacheRef?.current.get(extrinsicIndex);
    const [events, setEvents] = useState<Event[]>(cached ?? []);
    const [isLoading, setIsLoading] = useState(!cached);
    const [error, setError] = useState<string | null>(null);
    const [copiedField, setCopiedField] = useState<string | null>(null);
    const [isNavigating, setIsNavigating] = useState(false); //navigating to extrinsic page
    const containerRef = useRef<HTMLDivElement>(null);
    const [maxCards, setMaxCards] = useState(4);

    const calculateMaxCards = () => {
        if (!containerRef.current) return;
        const containerWidth = containerRef.current.clientWidth;
        const cardWidth = 200;
        const gap = 12;
        let maxN = 0;
        for (let n = 1; ; n++) {
            const needed = n * cardWidth + (n - 1) * gap;
            if (needed > containerWidth) break;
            maxN = n;
        }
        setMaxCards(maxN);
    };

    useEffect(() => {
        const handleResize = () => calculateMaxCards();
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    useEffect(() => {
        if (!isLoading && containerRef.current) {
            calculateMaxCards();
        }
    }, [isLoading]);

    useEffect(() => {
        // If we already have cached events, use them and skip fetch
        const cachedEvents = cacheRef?.current.get(extrinsicIndex);
        if (cachedEvents) {
            setEvents(cachedEvents);
            setIsLoading(false);
            return;
        }

        let cancelled = false;

        const loadEvents = async () => {
            try {
                setIsLoading(true);
                setError(null);

                const allEvents = await fetchEventsForBlock(blockNumber, extrinsicIndex);
                if (cancelled) return;

                // Partition events: ExtrinsicSuccess/ExtrinsicFailed first, then others
                const priorityEvents = allEvents.filter(event => {
                    const eventName = event.event_name as string;
                    return eventName === 'ExtrinsicSuccess' || eventName === 'ExtrinsicFailed';
                });
                const otherEvents = allEvents.filter(event => {
                    const eventName = event.event_name as string;
                    return eventName !== 'ExtrinsicSuccess' && eventName !== 'ExtrinsicFailed';
                });

                const sortedEvents = [...priorityEvents, ...otherEvents];

                if (!cancelled) {
                    setEvents(sortedEvents);
                    // An empty list means the block's events aren't indexed
                    // yet — keeping it would stick "no events" until reload
                    if (sortedEvents.length > 0) {
                        cacheRef?.current.set(extrinsicIndex, sortedEvents);
                    }
                }
            } catch (err) {
                if (!cancelled) {
                    console.error('Failed to load events:', err);
                    setError('Failed to load events for this extrinsic');
                }
            } finally {
                if (!cancelled) {
                    setIsLoading(false);
                }
            }
        };

        loadEvents();
        return () => {
            cancelled = true;
        };
    }, [blockNumber, extrinsicIndex]);

    const copyToClipboard = async (text: string, field: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 2000);
        } catch (err) {
            console.error('Failed to copy text: ', err);
        }
    };

    const handleNavigateToExtrinsic = async () => {
        setIsNavigating(true);
        try {
            router.push(`/blocks/${blockNumber}/extrinsics/${extrinsicIndex}`);
        } catch (error) {
            console.error('Navigation failed:', error);
            setIsNavigating(false);
        }
    };

    const CopyButton = ({ text, field, label }: { text: string; field: string; label: string }) => (
        <Button
            variant="ghost"
            size="sm"
            onClick={() => copyToClipboard(text, field)}
            className="h-auto p-1 text-xs"
        >
            {copiedField === field ? (
                <FiCheck className="size-icon-md text-up" />
            ) : (
                <FiCopy className="size-icon-md" />
            )}
            <span className="sr-only">Copy {label}</span>
        </Button>
    );

    if (isLoading) {
        return (
            <div className="flex items-center justify-center py-4">
                <LoadingSpinner message="Loading events..." size="sm" />
            </div>
        );
    }

    if (error) {
        return (
            <div className="p-4 text-center">
                <div className="text-down text-sm">{error}</div>
            </div>
        );
    }

    if (events.length === 0) {
        return (
            <div className="p-4 text-center">
                <FiLayers className="text-muted-foreground mx-auto mb-2 h-8 w-8" />
                <div className="text-muted-foreground text-sm">
                    No events found for this extrinsic
                </div>
            </div>
        );
    }

    return (
        <div className="bg-surface w-full border-t">
            <div className="p-3">
                <div className="mb-3">
                    <h4 className="flex items-center gap-2 text-sm font-semibold">
                        <FiLayers className="size-icon-sm" />
                        Events ({events.length})
                    </h4>
                </div>

                <div ref={containerRef} className="flex gap-3">
                    {(() => {
                        const showViewMore = events.length > maxCards;
                        const visibleEvents = events.slice(
                            0,
                            showViewMore ? maxCards - 1 : maxCards
                        );
                        return (
                            <>
                                {visibleEvents.map((event, idx) => (
                                    <Card
                                        key={`event-${event.event_index ?? idx}`}
                                        className="border-border/50 max-w-[210px] min-w-[190px] flex-shrink-0"
                                    >
                                        <CardHeader className="px-3 py-2 pb-2">
                                            <div className="flex items-center justify-between">
                                                <CardTitle className="flex items-center gap-2 text-xs">
                                                    {(() => {
                                                        const IconComponent = getEventIcon(
                                                            event.event_name as string
                                                        );
                                                        return (
                                                            <IconComponent className="size-icon-sm text-brand" />
                                                        );
                                                    })()}
                                                    <span className="px-1.5 py-0.5 text-xs">
                                                        {(event.event_name as string).length > 20
                                                            ? (
                                                                  event.event_name as string
                                                              ).substring(0, 20) + '..'
                                                            : (event.event_name as string)}
                                                    </span>
                                                </CardTitle>
                                            </div>
                                        </CardHeader>

                                        <CardContent className="px-3 pt-0 pb-3">
                                            <div className="space-y-2">
                                                {Object.entries(event)
                                                    .filter(
                                                        ([key, _]) =>
                                                            ![
                                                                'block',
                                                                'event_idx',
                                                                'event_name',
                                                                'timestamp',
                                                                'extrinsic_idx',
                                                            ].includes(key)
                                                    )
                                                    .map(([key, value]) => {
                                                        const displayValue = formatEventValue(
                                                            key,
                                                            value
                                                        );
                                                        const originalValue =
                                                            value?.toString() || '';

                                                        return (
                                                            <div
                                                                key={`${event.event_index}-${key}`}
                                                                className="flex items-start justify-between gap-2"
                                                            >
                                                                <div className="min-w-0 flex-1">
                                                                    <div className="text-muted-foreground mb-1 text-xs font-medium">
                                                                        {formatFieldName(key)}:
                                                                    </div>
                                                                    <div className="text-xs break-words">
                                                                        {displayValue}
                                                                    </div>
                                                                </div>
                                                                {originalValue && (
                                                                    <CopyButton
                                                                        text={
                                                                            key.toLowerCase() ===
                                                                                'actual_fee' ||
                                                                            key.toLowerCase() ===
                                                                                'free_balance' ||
                                                                            key.toLowerCase() ===
                                                                                'fee' ||
                                                                            key
                                                                                .toLowerCase()
                                                                                .includes('tao') ||
                                                                            key
                                                                                .toLowerCase()
                                                                                .includes(
                                                                                    'alpha'
                                                                                ) ||
                                                                            key.toLowerCase() ===
                                                                                'tip' ||
                                                                            key.toLowerCase() ===
                                                                                'amount'
                                                                                ? (displayValue as string)
                                                                                : originalValue
                                                                        }
                                                                        field={`${key}-${event.event_index}`}
                                                                        label={key}
                                                                    />
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                            </div>
                                        </CardContent>
                                    </Card>
                                ))}
                                <Card
                                    key="view-more"
                                    className={`border-border/50 bg-muted/30 hover:bg-muted/50 group max-w-[140px] min-w-[110px] flex-shrink-0 transition-colors ${
                                        isNavigating ? 'cursor-wait' : 'cursor-pointer'
                                    }`}
                                    onClick={isNavigating ? undefined : handleNavigateToExtrinsic}
                                >
                                    <CardContent className="flex h-full min-h-[80px] flex-col items-center justify-center p-3">
                                        <div className="flex flex-col items-center gap-2">
                                            <div className="bg-foreground/10 group-hover:bg-interactive-hover rounded-full p-2 transition-colors">
                                                {isNavigating ? (
                                                    <FiLoader className="size-icon-sm text-foreground animate-spin" />
                                                ) : (
                                                    <FiPlus className="size-icon-sm text-foreground" />
                                                )}
                                            </div>
                                            <div className="text-center">
                                                {isNavigating ? (
                                                    <div className="text-foreground mb-0.5 text-xs font-medium">
                                                        Navigating
                                                    </div>
                                                ) : events.length - (maxCards - 1) > 0 ? (
                                                    <>
                                                        <div className="text-foreground mb-0.5 text-xs font-medium">
                                                            View More
                                                        </div>
                                                        <div className="text-muted-foreground text-xs">
                                                            +{events.length - (maxCards - 1)}{' '}
                                                            {events.length - (maxCards - 1) > 1
                                                                ? 'events'
                                                                : 'event'}
                                                        </div>
                                                    </>
                                                ) : (
                                                    <div className="text-foreground mb-0.5 text-xs font-medium">
                                                        More Details
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </CardContent>
                                </Card>
                            </>
                        );
                    })()}
                </div>
            </div>
        </div>
    );
}

// Event name to icon mapping based on semantic meaning
const EVENT_ICON_MAP: Record<string, React.ComponentType<any>> = {
    // Account/Identity Events
    PureCreated: FiPlus,
    NewAccount: FiUserPlus,
    IdentitySet: FiUser,
    ChainIdentitySet: FiLink,
    SubnetIdentitySet: FiGlobe,
    EvmKeyAssociated: FiKey,
    KeyChanged: FiKey,

    // Registration Events
    NeuronRegistered: FiUserPlus,
    RegistrationAllowed: FiUnlock,
    PowRegistrationAllowed: FiCpu,
    RegistrationPerIntervalSet: FiClock,
    RAORecycledForRegistrationSet: FiRefreshCw,
    MaxRegistrationsPerBlockSet: FiSliders,

    // Staking Events
    StakeAdded: FiLogIn,
    StakeRemoved: FiLogOut,
    StakeTransferred: FiShuffle,
    StakeMoved: FiShuffle,
    StakeSwapped: FiShuffle,
    StakeThresholdSet: FiTarget,

    // Beta Basket Events (Root Reborn, spec 441)
    RootClaimed: FiGift,
    RootWeightsSet: FiSliders,
    BasketDeposited: FiTrendingUp,
    BasketStakedIn: FiLogIn,
    BasketClaimed: FiGift,
    BasketHoldingConverted: FiRefreshCw,

    // Validator/Mining Events
    ValidatorEpochLengthSet: FiClock,
    ValidatorExcludeQuantileSet: FiSliders,
    ValidatorBatchSizeSet: FiSettings,
    WeightsSet: FiSliders,
    WeightsCommitted: FiCheck,
    WeightsRevealed: FiEye,
    WeightsMinStake: FiShield,
    WeightsSetRateLimitSet: FiClock,
    WeightsVersionKeySet: FiKey,
    CRV3WeightsRevealed: FiEye,
    CRV3WeightsCommitted: FiCheck,

    // Network Configuration
    NetworkAdded: FiPlus,
    NetworkRemoved: FiMinus,
    NetworkRateLimitSet: FiClock,
    NetworkMinLockCostSet: FiLock,
    NetworkLockCostReductionIntervalSet: FiUnlock,
    DissolveNetworkScheduled: FiTrash2,
    SubnetLimitSet: FiSliders,
    SubnetOwnerHotkeySet: FiKey,

    // Emission/Economics
    EmissionValuesSet: FiDollarSign,
    AlphaBurned: FiZap,
    Burned: FiZap,
    FirstEmissionBlockNumberSet: FiFlag,
    AdjustmentAlphaSet: FiSliders,
    AdjustmentIntervalSet: FiClock,
    TempoSet: FiClock,
    KappaSet: FiSliders,

    // Financial/Transfer Events
    Transfer: FiArrowRight,
    Endowed: FiGift,
    Reserved: FiLock,
    Unreserved: FiUnlock,
    Deposit: FiTrendingUp,
    Withdraw: FiTrendingDown,
    TransactionFeePaid: FiDollarSign,
    FeeRateSet: FiDollarSign,
    DustLost: FiMinus,

    // Hotkey/Coldkey Events
    HotkeySwapped: FiRefreshCw,
    HotkeySwappedOnSubnet: FiRefreshCw,
    ColdkeySwapped: FiRefreshCw,
    ColdkeySwapScheduled: FiClock,
    ColdkeySwapScheduleDurationSet: FiClock,

    // Member/Group Events
    MemberAdded: FiUserPlus,
    MemberRemoved: FiUserMinus,
    MembersSwapped: FiRefreshCw,
    DelegateAdded: FiUserPlus,

    // Difficulty/Mining
    DifficultySet: FiSliders,
    MinDifficultySet: FiSliders,
    MaxDifficultySet: FiSliders,
    MinBurnSet: FiSliders,
    MaxBurnSet: FiSliders,
    BurnSet: FiZap,

    // Rate Limiting
    TxRateLimitSet: FiClock,
    ServingRateLimitSet: FiClock,
    ActivityCutoffSet: FiPause,

    // Weight/Allowance Settings
    MaxWeightLimitSet: FiSliders,
    MinAllowedWeightSet: FiSliders,
    MaxAllowedValidatorsSet: FiSliders,
    MaxAllowedUidsSet: FiSliders,
    ChildKeyTakeSet: FiKey,

    // Immunity/Protection
    ImmunityPeriodSet: FiShield,
    BondsResetOnSet: FiRefreshCw,
    BondsResetToggled: FiToggleRight,
    BondsMovingAverageSet: FiTrendingUp,
    BondsPenaltySet: FiMinus,

    // Commit/Reveal
    Commitment: FiLock,
    CommitmentRevealed: FiEye,
    TimelockCommitment: FiClock,
    CommitRevealPeriodsSet: FiClock,
    CommitRevealEnabled: FiToggleRight,
    TimelockedWeightsCommitted: FiLock,
    TimelockedWeightsRevealed: FiEye,

    // Take Events
    TakeDecreased: FiTrendingDown,
    TakeIncreased: FiTrendingUp,

    // Proxy Events
    ProxyAdded: FiUserPlus,
    ProxyRemoved: FiUserMinus,
    ProxyExecuted: FiPlay,

    // Multisig Events
    MultisigApproval: FiCheck,
    MultisigCancelled: FiX,
    MultisigExecuted: FiPlay,
    NewMultisig: FiUserPlus,

    // Execution/Transaction Events
    ExtrinsicSuccess: (props: any) => (
        <FiCheck {...props} className={`text-green-500 ${props.className || ''}`} />
    ),
    ExtrinsicFailed: (props: any) => (
        <FiX {...props} className={`text-red-500 ${props.className || ''}`} />
    ),
    ItemCompleted: FiCheckCircle,
    ItemFailed: FiX,
    BatchCompleted: FiCheckCircle,
    BatchCompletedWithErrors: FiX,
    BatchInterrupted: FiPause,
    Executed: FiPlay,
    Dispatched: FiArrowRight,
    Sudid: FiShield,

    // Governance/Voting
    Proposed: FiFlag,
    Voted: FiCheck,
    Approved: FiCheck,
    Canceled: FiX,
    SenateRequiredStakePercentSet: FiSliders,
    SenateAdjusted: FiSliders,

    // Service/Network
    PrometheusServed: FiServer,
    AxonServed: FiServer,
    Announced: FiFlag,

    // Liquidity Events
    LiquidityAdded: FiTrendingUp,
    LiquidityRemoved: FiTrendingDown,
    LiquidityModified: FiEdit,
    UserLiquidityToggled: FiToggleRight,

    // Schedule/Time Events
    Scheduled: FiClock,
    SetChildren: FiGitBranch,
    SetChildrenScheduled: FiClock,

    // System Events
    KilledAccount: FiTrash2,
    Closed: FiX,
    Upgraded: FiTrendingUp,
    CodeUpdated: FiEdit,
    Log: FiPenTool,
    Remarked: FiEdit,

    // Toggle Events
    Yuma3EnableToggled: FiToggleRight,
    TransferToggle: FiToggleRight,

    // Entry/Exit Events
    Entered: FiArrowRight,
    Exited: FiArrowLeft,

    // Authority Events
    NewAuthorities: FiShield,
    NewPulse: FiActivity,
};

// Helper function to get icon for event name
export function getEventIcon(eventName: string): React.ComponentType<any> {
    return EVENT_ICON_MAP[eventName] || FiActivity; // Default to FiActivity if no mapping found
}
// Helper function to format field names for display
function formatFieldName(key: string): string {
    // Convert snake_case to Title Case
    return key
        .split('_')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(' ')
        .trim();
}

// Helper function to format event values for display
function formatEventValue(key: string, value: any): string | React.ReactNode {
    if (value === null || value === undefined) {
        return 'N/A';
    }

    const stringValue = value.toString();

    if (
        typeof value === 'string' &&
        value.length === 48 &&
        value.startsWith('5') &&
        /^[a-zA-Z0-9]+$/.test(value)
    ) {
        return (
            <AddressDisplay
                address={value}
                variant={key.toLowerCase().includes('hotkey') ? 'hotkey' : 'coldkey'}
                head={6}
                tail={6}
                avatar={14}
            />
        );
    }

    if (key.toLowerCase().includes('hash')) {
        return value.substring(0, 6) + '...' + value.substring(value.length - 6);
    }

    // Handle JSON strings and long strings
    if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
        // Try to parse as JSON
        try {
            const parsed = JSON.parse(value);
            const pretty = JSON.stringify(parsed, null, 2);
            if (pretty.length > 50) {
                return `${pretty.substring(0, 25)} ... ... ${pretty.substring(pretty.length - 25)}`;
            }
            return pretty;
        } catch {
            // If not valid JSON, fall through to long string handling
        }
    }

    // Handle boolean values
    if (typeof value === 'boolean') {
        return value ? 'Yes' : 'No';
    }

    if (key.toLowerCase().includes('netuid')) {
        return (
            <Link
                href={`/subnets/${value}`}
                prefetch={false}
                className="text-foreground inline-flex items-center gap-1 hover:underline"
            >
                <SubnetLogo netuid={value} className="inline-block h-4 w-4" />
                {value}
            </Link>
        );
    }

    if (
        key.toLowerCase() === 'actual_fee' ||
        key.toLowerCase() === 'free_balance' ||
        key.toLowerCase() === 'fee' ||
        key.toLowerCase().includes('tao') ||
        key.toLowerCase().includes('alpha') ||
        key.toLowerCase() === 'tip' ||
        key.toLowerCase() === 'amount'
    ) {
        if (value == 0) return '0';
        const num = parseFloat(value) / 10 ** 9;
        if (num > 999) {
            return num.toLocaleString();
        }
        // Show up to 9 decimals, but trim trailing zeros (and trailing dot if any)
        return num.toFixed(9).replace(/\.?0+$/, '');
    }

    // Handle large numbers (add commas)
    if (typeof value === 'number' || /^\d+$/.test(stringValue)) {
        const num = typeof value === 'number' ? value : parseInt(stringValue);
        if (num > 999) {
            return num.toLocaleString();
        }
    }

    if (typeof value === 'string' && value.length > 60) {
        return `${value.substring(0, 30)} ... ... ${value.substring(value.length - 30)}`;
    }

    return stringValue;
}
