'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePlausible } from 'next-plausible';
import posthog from 'posthog-js';
import { env } from '@/lib/env';
import { AVAILABLE_TAO_LABEL, DEFAULT_RPC_ENDPOINT } from '@/lib/constants';
import { SubnetSwapEvents } from '@/types/analytics';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AddressDisplay } from '@/components/ui/address-display';
import Link from 'next/link';
import {
    FiLoader,
    FiInfo,
    FiSettings,
    FiChevronDown,
    FiSearch,
    FiCheck,
    FiCopy,
    FiExternalLink,
} from 'react-icons/fi';
import { RiArrowUpDownLine } from 'react-icons/ri';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useWallet } from '@/context/wallet-context';
import { useValidatorIdentities } from '@/lib/block-api';
import { useLatestAlphaApy } from '@/hooks/useLatestAlphaApy';
import { SubnetScreenerItem, ChartDataPoint } from '@/types';
import { useSubnetContext, useSubnetLiveRefresh } from '@/context/subnet-context';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
    stake,
    unstake,
    moveStakeLimit,
    type TransactionStatus,
    getEstimatedStakeFee,
    raoToTao,
    getTxnWeightFee,
    getStakeInfoForColdkey,
    swapStakeLimit,
    RAO_PER_TAO,
    simSwapAlphaForTao,
    simSwapTaoForAlpha,
    batchUnstake,
    useTaoappValidatorAddress,
    getCurrentPrice,
} from '@/lib/subtensor-utils';
import { crossStakeFeeLeg, formatBittensorFeeTotal } from '@/lib/bittensor-fee';
import {
    spendableSwapStake,
    STAKE_AVAILABILITY_QUERY_KEY,
    stakeAvailabilityQuery,
    swapLeavesSubnet,
} from '@/lib/stake-availability';
import { relayAvailable, relayFeeCopy, useRelayConfig } from '@/lib/relay-client';
import { LOCK_ERROR_MESSAGES } from '@/lib/subtensor-locks';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { SubnetLogo } from './ui/subnet-logo';
import { TaoSymbol, Ticker, tickerName } from './ui/tao-symbol';
import { ValidatorSelectorModal } from '@/components/validators/ValidatorSelectorModal';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useSubstrateBalance } from '@/hooks/subtensor/useSubstrateBalance';
import { formatNumber } from '@/lib/data-utils';
import { TAO_APP_VALIDATORS } from '@/lib/constants';
import { sortValidators, STAKE_DUST_THRESHOLD } from '@/lib/validator-utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { ApiPromise } from '@polkadot/api';
import {
    isLivePriceFailed,
    isLivePriceLoading,
    useLivePrice,
} from '@/hooks/subtensor/useLivePrice';
import { cn, defaultSubnetScreenerItem } from '@/lib/utils';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { useOptionalDataStatus, useDataStatusActions } from '@/context/data-status-context';
import { USER_DATA_ERROR } from '@/lib/data-error';

interface SubnetSwapProps {
    subnetInfo: SubnetScreenerItem;
    initialAlphaApyData?: ChartDataPoint[];
    liteMode?: boolean;
}

const subnetLabel = (subnet?: SubnetScreenerItem): string => {
    if (!subnet) return '';
    if (subnet.netuid === -1) return 'TAO';
    if (subnet.netuid === 0) return 'Root';
    return `${subnet.netuid}: ${subnet.subnet_name || 'Unknown'}`;
};

/** Short token name for the rate row, where the full "4: Subnet Name" label is too wide. */
const tokenLabel = (netuid: number | null): string => {
    if (netuid === null) return '';
    if (netuid === -1) return 'TAO';
    if (netuid === 0) return 'Root';
    return `SN${netuid}`;
};

/**
 * Rates span many orders of magnitude (a TAO→alpha rate can be in the thousands while the
 * inverse is a handful of significant digits after the decimal point), so scale the precision
 * to the value instead of using a fixed number of decimals.
 */
const formatRate = (value: number): string => {
    if (!Number.isFinite(value) || value === 0) return '0';
    const abs = Math.abs(value);
    if (abs >= 1000) return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (abs >= 1) return value.toFixed(4);
    if (abs >= 0.0001) return value.toFixed(6);
    return value.toExponential(2);
};

/**
 * A staked validator's identity name; when it has none (the name is the bare hotkey or a
 * shortened form of it), its account label or the shortened hotkey.
 */
function StakedValidatorName({
    hotkey,
    name,
    className,
    textClassName,
}: {
    hotkey: string;
    name: string;
    className?: string;
    textClassName?: string;
}) {
    if (!name || name === hotkey || name.includes('...')) {
        return (
            <AddressDisplay
                address={hotkey}
                variant="hotkey"
                href={null}
                avatar={false}
                head={6}
                tail={6}
                className={cn('text-muted-foreground', className)}
                textClassName={cn('text-xs', textClassName)}
            />
        );
    }
    return <span className={cn('truncate text-xs font-medium', className)}>{name}</span>;
}

const LITE_SWAP_TX_HISTORY_TTL_MS = 24 * 60 * 60 * 1000;

type LiteSuccessfulTx = { id: string; at: number };

function pruneLiteSuccessfulTxs(list: LiteSuccessfulTx[], now = Date.now()): LiteSuccessfulTx[] {
    return list.filter(t => now - t.at < LITE_SWAP_TX_HISTORY_TTL_MS);
}

// Token icon for the token selector: free TAO (netuid -1) has no subnet logo.
function TokenIcon({ netuid }: { netuid: number }) {
    if (netuid === -1) {
        return (
            <span className="bg-primary text-primary-foreground flex h-4 w-4 items-center justify-center rounded-full">
                <TaoSymbol className="h-2.5 w-2.5 align-middle" />
            </span>
        );
    }
    return <SubnetLogo netuid={netuid} size="sm" />;
}

/**
 * Compact searchable token dropdown used inside the from/to swap fields.
 */
function TokenSelector({
    label,
    items,
    value,
    onChange,
    stakedTaoByNetuid,
    locked = false,
}: {
    label: string;
    items: SubnetScreenerItem[];
    value: number;
    onChange: (netuid: number) => void;
    // netuid → TAO value currently staked by the connected wallet. Staked subnets are pinned
    // to the top (highest TAO first) and show their value.
    stakedTaoByNetuid?: Map<number, number>;
    // Pro subnet pages keep the page's subnet on one side. That side is not a picker.
    locked?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');

    const staked = stakedTaoByNetuid ?? new Map<number, number>();
    const selected = items.find(s => s.netuid === value);
    const pill = (
        <button
            type="button"
            aria-label={`${label}: ${subnetLabel(selected)}`}
            disabled={locked}
            className={cn(
                'bg-muted flex items-center gap-2 rounded-full py-1 pr-2 pl-1 text-sm font-medium',
                locked
                    ? 'cursor-default disabled:opacity-100'
                    : 'hover:bg-muted/80 transition-colors'
            )}
        >
            <TokenIcon netuid={value} />
            {/* A narrow sidebar leaves too little room for the amount, so use the short label. */}
            <span className="hidden max-w-[140px] truncate @2xs:inline">
                {subnetLabel(selected)}
            </span>
            <span className="@2xs:hidden">{tokenLabel(value)}</span>
            {!locked && <FiChevronDown className="h-4 w-4 opacity-70" />}
        </button>
    );

    if (locked) return pill;
    const filtered = items
        .filter(subnet => {
            const q = query.trim().toLowerCase();
            if (!q) return true;
            return (
                subnetLabel(subnet).toLowerCase().includes(q) ||
                subnet.netuid.toString().includes(q) ||
                (subnet.subnet_name || '').toLowerCase().includes(q)
            );
        })
        // Pin staked subnets to the top, highest TAO value first; keep the rest in place
        // (stable sort preserves the original order for non-staked entries).
        .sort((a, b) => {
            const av = staked.get(a.netuid);
            const bv = staked.get(b.netuid);
            if (av !== undefined && bv !== undefined) return bv - av;
            if (av !== undefined) return -1;
            if (bv !== undefined) return 1;
            return 0;
        });

    return (
        <Popover
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (!next) setQuery('');
            }}
        >
            <PopoverTrigger asChild>{pill}</PopoverTrigger>
            <PopoverContent align="end" sideOffset={8} className="w-[280px] p-0">
                <div className="border-border flex items-center gap-2 border-b px-3 py-2">
                    <FiSearch className="text-muted-foreground h-4 w-4 flex-shrink-0" />
                    <input
                        autoFocus
                        value={query}
                        onChange={e => setQuery(e.target.value)}
                        placeholder="Search"
                        className="placeholder:text-muted-foreground w-full bg-transparent text-sm outline-none"
                    />
                </div>
                <div className="max-h-[280px] overflow-y-auto py-1">
                    {filtered.map(subnet => (
                        <button
                            key={subnet.netuid}
                            type="button"
                            onClick={() => {
                                onChange(subnet.netuid);
                                setOpen(false);
                                setQuery('');
                            }}
                            className="hover:bg-muted flex w-full items-center gap-3 px-3 py-2 text-left text-sm"
                        >
                            <TokenIcon netuid={subnet.netuid} />
                            <span className="truncate">{subnetLabel(subnet)}</span>
                            <span className="ml-auto flex items-center gap-2 pl-2">
                                {staked.get(subnet.netuid) !== undefined && (
                                    <span className="text-muted-foreground font-mono text-xs">
                                        {formatNumber(staked.get(subnet.netuid)!)} τ
                                    </span>
                                )}
                                {subnet.netuid === value && (
                                    <FiCheck className="h-4 w-4 flex-shrink-0" />
                                )}
                            </span>
                        </button>
                    ))}
                    {filtered.length === 0 && (
                        <div className="text-muted-foreground px-3 py-4 text-center text-sm">
                            No subnets found
                        </div>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
}

interface Validator {
    hotkey: string;
    name: string;
    apy: number;
}

// Extend the imported type to include 'idle' which is a UI-specific status
type SwapTransactionStatus = TransactionStatus;

// Add type for transaction alerts
interface TransactionAlert {
    id: string;
    type: 'success' | 'error' | 'warning';
    title: string;
    message: string;
    isVisible: boolean;
}

// Define a map of Subtensor custom error codes to their detailed explanations
const SUBTENSOR_ERROR_MESSAGES: Record<string, { error: string; description: string }> = {
    '0': {
        error: 'ColdKeyInSwapSchedule',
        description: 'Your coldkey is set to be swapped. No transfer operations are possible.',
    },
    '1': {
        error: 'StakeAmountTooLow',
        description:
            'The amount you are staking/unstaking/moving is below the minimum (0.0005 TAO).',
    },
    '2': {
        error: 'BalanceTooLow',
        description: 'The amount of stake you have is less than you have requested.',
    },
    '3': {
        error: 'SubnetDoesntExist',
        description: 'This subnet does not exist.',
    },
    '4': {
        error: 'HotkeyAccountDoesntExist',
        description: 'Hotkey is not registered on Bittensor network.',
    },
    '5': {
        error: 'NotEnoughStakeToWithdraw',
        description:
            'You do not have enough TAO equivalent stake to remove/move/transfer, including the unstake fee.',
    },
    '6': {
        error: 'RateLimitExceeded',
        description: 'Too many transactions submitted.',
    },
    '7': {
        error: 'InsufficientLiquidity',
        description: "The subnet's pool does not have sufficient liquidity for this transaction.",
    },
    '8': {
        error: 'SlippageTooHigh',
        description:
            'The slippage exceeds your limit. Try reducing the transaction amount or increasing slippage tolerance.',
    },
    '9': {
        error: 'TransferDisallowed',
        description: 'This subnet does not allow stake transfer.',
    },
    '10': {
        error: 'HotKeyNotRegisteredInNetwork',
        description: 'The hotkey is not registered in the selected subnet.',
    },
    '11': {
        error: 'InvalidIpAddress',
        description: 'Axon connection info cannot be parsed into a valid IP address.',
    },
    '12': {
        error: 'ServingRateLimitExceeded',
        description: 'Rate limit exceeded for axon serve/publish extrinsic.',
    },
    '13': {
        error: 'InvalidPort',
        description: 'Axon connection info cannot be parsed into a valid port.',
    },
    '255': {
        error: 'BadRequest',
        description: 'Unclassified error.',
    },
};

// User-friendly messages for module errors (e.g., subtensorModule.ErrorName)
const MODULE_ERROR_MESSAGES: Record<string, string> = {
    NotEnoughBalanceToStake: 'Insufficient TAO balance for this stake amount.',
    NotEnoughStakeToWithdraw: 'Not enough stake to withdraw.',
    StakeAmountTooLow: 'Stake amount is below the minimum (0.0005 TAO).',
    BalanceTooLow: 'Insufficient balance for this transaction.',
    HotkeyAccountDoesntExist: 'The validator hotkey does not exist.',
    NotEnoughStake: 'Not enough stake available.',
    InsufficientBalance: 'Insufficient balance.',
    TxRateLimitExceeded: 'Rate limit exceeded. Please wait and try again.',
};

// Function to extract and parse Subtensor error from error message
const parseSubtensorError = (
    errorMessage: string
): { code: string; details: { error: string; description: string } } | null => {
    // Check for module errors (e.g., subtensorModule.NotEnoughBalanceToStake)
    const moduleErrorMatch = errorMessage.match(/subtensorModule\.(\w+)/);
    if (moduleErrorMatch && moduleErrorMatch[1]) {
        const errorName = moduleErrorMatch[1];
        // A sell or cross that dips into a conviction lock fails with the lock
        // pallet's errors, so those map to the lock copy.
        const friendlyMessage =
            MODULE_ERROR_MESSAGES[errorName] ||
            LOCK_ERROR_MESSAGES[errorName] ||
            `Transaction failed: ${errorName}`;
        return {
            code: errorName,
            details: { error: errorName, description: friendlyMessage },
        };
    }

    // Check for Custom error codes
    const customErrorMatch = errorMessage.match(/Custom error: (\d+)/);
    if (customErrorMatch && customErrorMatch[1]) {
        const errorCode = customErrorMatch[1];
        const errorDetails = SUBTENSOR_ERROR_MESSAGES[errorCode] || {
            error: 'Unknown Error',
            description: 'Unknown error code.',
        };
        return { code: errorCode, details: errorDetails };
    }

    return null;
};

// AnimatedValue component to provide visual feedback when values change
const AnimatedValue = ({
    value,
    decimals = 4,
    symbol,
    className = '',
}: {
    value: number;
    decimals?: number;
    symbol?: string;
    className?: string;
}) => {
    const [prevValue, setPrevValue] = useState(value);
    const [isAnimating, setIsAnimating] = useState(false);

    useEffect(() => {
        // Only animate if the value has changed and isn't the initial render
        if (value !== prevValue && prevValue !== 0) {
            setIsAnimating(true);
            const timer = setTimeout(() => setIsAnimating(false), 500);
            return () => clearTimeout(timer);
        }
        setPrevValue(value);
    }, [value, prevValue]);

    return (
        <span
            className={`transition-colors duration-500 ${isAnimating ? 'rounded bg-green-400/40 dark:bg-green-300/40' : ''} ${className}`}
        >
            {value.toFixed(decimals)} <Ticker symbol={symbol} />
        </span>
    );
};

export async function estimateLimitPrice(
    api: ApiPromise,
    sourceNetuid: number,
    destNetuid: number,
    sourcePrice: number,
    destPrice: number,
    amount: number,
    slippageTolerance: number
): Promise<number> {
    let limitPriceRaw: number = 1.0;

    if ((sourceNetuid === 0 || sourceNetuid === -1) && (destNetuid === 0 || destNetuid === -1)) {
        return limitPriceRaw;
    } else if (sourceNetuid === 0 || sourceNetuid === -1) {
        // TAO to Alpha
        try {
            const alphaReceived =
                (await simSwapTaoForAlpha(api, destNetuid, amount * RAO_PER_TAO)) / RAO_PER_TAO;
            const effPrice =
                !alphaReceived || alphaReceived <= 0 ? destPrice : amount / alphaReceived;
            limitPriceRaw = effPrice * (effPrice / destPrice) * (1 + slippageTolerance / 100);
        } catch (error: any) {
            console.error('Error simulating swap tao for alpha:', error);
            limitPriceRaw = destPrice * (1 + slippageTolerance / 100);
        }
        // A move off Root (swap/move_stake_limit) takes origin price / destination price,
        // the inverse of add_stake_limit's max TAO per alpha (subtensor get_max_amount_move).
        if (sourceNetuid === 0) limitPriceRaw = limitPriceRaw > 0 ? 1 / limitPriceRaw : 0;
    } else if (destNetuid === 0 || destNetuid === -1) {
        // Alpha to TAO
        try {
            const taoReceived =
                (await simSwapAlphaForTao(api!, sourceNetuid, amount * RAO_PER_TAO)) / RAO_PER_TAO;
            const effPrice = !taoReceived || taoReceived <= 0 ? sourcePrice : taoReceived / amount;
            limitPriceRaw = effPrice * (effPrice / sourcePrice) * (1 - slippageTolerance / 100);
        } catch (error: any) {
            console.error('Error simulating swap alpha for tao:', error);
            limitPriceRaw = sourcePrice * (1 - slippageTolerance / 100);
        }
    } else {
        // Alpha to Alpha
        try {
            const taoRec = await simSwapAlphaForTao(api!, sourceNetuid, amount * RAO_PER_TAO);
            const alphaRec = (await simSwapTaoForAlpha(api!, destNetuid, taoRec)) / RAO_PER_TAO;
            const effPrice = amount > 0 ? alphaRec / amount : destPrice;
            limitPriceRaw = effPrice * (1 - slippageTolerance / 100);
        } catch (error: any) {
            console.error('Error simulating cross subnet swaps', error);
            limitPriceRaw = (sourcePrice / destPrice) * (1 - slippageTolerance / 100);
        }
    }

    return limitPriceRaw;
}

export default function SubnetSwap({
    subnetInfo: initialSubnetInfo,
    initialAlphaApyData,
    liteMode = false,
}: SubnetSwapProps) {
    const { api, isConnected: isSubtensorApiConnected, reconnect } = useSubtensorApi();

    const {
        selectedAccount,
        accounts: walletAccounts,
        isConnected: isWalletConnected,
        openModal,
    } = useWallet();
    const { subnetScreenerItems, refreshSubnets, isRefreshing, lastUpdated } = useSubnetContext();
    // Full swap (subnet page / sidebar) keeps the screener fresh. Lite `/` swap
    // uses the SSR list + mount/post-trade refresh; quotes come from useLivePrice.
    useSubnetLiveRefresh(!liteMode);
    const dataStatus = useOptionalDataStatus();
    const dataStatusActions = useDataStatusActions();
    const { data: taoMetrics } = useTaoMetricsQuery();
    const plausible = usePlausible<SubnetSwapEvents>();

    // Track if component has mounted to prevent hydration mismatch
    // (selectedAccount comes from localStorage which differs between server and client)
    const [isMounted, setIsMounted] = useState(false);
    useEffect(() => {
        setIsMounted(true);
    }, []);

    // Created on the first successful swap so the page does not load the sound up front.
    const successAudioRef = useRef<HTMLAudioElement | null>(null);
    useEffect(() => {
        return () => {
            successAudioRef.current?.pause();
            successAudioRef.current = null;
        };
    }, []);

    const [selectedNetuid, setSelectedNetuid] = useState<number>(initialSubnetInfo.netuid);

    // Get the latest subnet info from the context. Realtime refreshes can omit Root, which must
    // not fall back to the page's subnet (Root would show another subnet's data).
    const liveSubnetInfo =
        subnetScreenerItems.find(s => s.netuid === selectedNetuid) ||
        (selectedNetuid === 0 ? defaultSubnetScreenerItem() : undefined) ||
        subnetScreenerItems.find(s => s.netuid === initialSubnetInfo.netuid) ||
        initialSubnetInfo;

    const [isLoading, setIsLoading] = useState(false);
    const [isValidatorsLoading, setIsValidatorsLoading] = useState(false);
    const [swapDirection, setSwapDirection] = useState<
        'taoToAlpha' | 'alphaToTao' | 'alphaToAlpha'
    >('taoToAlpha');
    const [inputAmount, setInputAmount] = useState<string>('');
    const [outputAmount, setOutputAmount] = useState<string>('');
    const [lastEditedField, setLastEditedField] = useState<'input' | 'output'>('input');

    const { data: taoAppValidatorAddress } = useTaoappValidatorAddress();

    // destination validator
    const [selectedValidator, setSelectedValidator] = useState<string | null>(
        taoAppValidatorAddress || null
    );
    // source validator
    const [selectedStakedValidator, setSelectedStakedValidator] = useState<string | null>(null);

    // Add state for slippage and partial stake
    const [slippage, setSlippage] = useLocalStorage<string>('subnetSwap_slippage', '0.1');
    const {
        isAdvancedMode: globalAdvancedMode,
        setIsAdvancedMode: setGlobalAdvancedMode,
        isMevShieldOn: globalMevShield,
        setIsMevShieldOn: setMevShieldToggle,
        isRelayEnabled: globalRelay,
        setIsRelayEnabled: setRelayToggle,
    } = useGlobalSettings();
    // Lite: Advanced is session-only so toggling it doesn't write global-settings / affect Pro.
    const [liteAdvancedMode, setLiteAdvancedMode] = useState(false);
    const isAdvancedMode = liteMode ? liteAdvancedMode : globalAdvancedMode;
    const setIsAdvancedMode = liteMode ? setLiteAdvancedMode : setGlobalAdvancedMode;

    const [allowPartialStake, setAllowPartialStake] = useState<boolean>(false);
    // Pro only: when on (default), block swaps above available balance. Turn off to prep
    // txs against a future balance (e.g. multisig after a prior unstake). Lite always enforces.
    const [enforceBalanceCheck, setEnforceBalanceCheck] = useState<boolean>(true);
    // Lite: history in localStorage (shows after refresh, 24h TTL). Session-only banner after a live success.
    const [successfulTxs, setSuccessfulTxs] = useLocalStorage<LiteSuccessfulTx[]>(
        'liteSwap_successfulTxs',
        [],
        { initializeWithValue: false }
    );
    const recentSuccessfulTxs = useMemo(
        () => pruneLiteSuccessfulTxs(Array.isArray(successfulTxs) ? successfulTxs : []),
        [successfulTxs]
    );
    useEffect(() => {
        if (!liteMode) return;
        const list = Array.isArray(successfulTxs) ? successfulTxs : [];
        if (list.length === 0) return;
        const pruned = pruneLiteSuccessfulTxs(list);
        if (pruned.length !== list.length) setSuccessfulTxs(pruned);
    }, [liteMode, successfulTxs, setSuccessfulTxs]);
    const [justSucceededTxId, setJustSucceededTxId] = useState<string | null>(null);
    const [copiedTxId, setCopiedTxId] = useState<string | null>(null);

    // Update the type of txStatus
    const [txStatus, setTxStatus] = useState<SwapTransactionStatus>('idle');
    const txRequestIdRef = useRef(0);
    const alertIdCounterRef = useRef(0);

    // Add new state for source and destination subnet
    // Default to the free-balance source (-1) before a wallet connects.
    // (Previously left null until fetchBalances ran, which only happens when connected — showing "SN".)
    const [sourceSubnetId, setSourceSubnetId] = useState<number | null>(-1);
    const [destinationSubnetId, setDestinationSubnetId] = useState<number | null>(
        liveSubnetInfo.netuid
    );

    // Options for the from/to token selectors. Always includes TAO (free balance, netuid -1) and
    // Root (netuid 0) at the top so users can swap from/to any token — realtime refreshes return
    // un-normalized data that can omit Root.
    const tokenOptions = useMemo(() => {
        const withRoot = subnetScreenerItems.some(s => s.netuid === 0)
            ? subnetScreenerItems
            : [defaultSubnetScreenerItem(), ...subnetScreenerItems];
        const tao: SubnetScreenerItem = {
            ...defaultSubnetScreenerItem(),
            netuid: -1,
            subnet_name: 'TAO',
            symbol: 'τ',
        };
        const options = [tao, ...withRoot];
        // The locked side still needs a name when the screener hasn't loaded this subnet yet.
        if (!liteMode && !options.some(s => s.netuid === initialSubnetInfo.netuid)) {
            options.push(initialSubnetInfo);
        }
        return options;
    }, [subnetScreenerItems, liteMode, initialSubnetInfo]);

    // Pro: the page's subnet is always one side, so it is not a choice on the other side.
    const freeTokenOptions = useMemo(
        () =>
            liteMode
                ? tokenOptions
                : tokenOptions.filter(s => s.netuid !== initialSubnetInfo.netuid),
        [tokenOptions, liteMode, initialSubnetInfo.netuid]
    );

    // Derive the underlying swap direction from the selected source/destination tokens.
    // -1 == free TAO balance, 0 == Root, >0 == subnet alpha.
    const deriveSwapDirection = (
        src: number,
        dst: number
    ): 'taoToAlpha' | 'alphaToTao' | 'alphaToAlpha' => {
        if (src === -1) return 'taoToAlpha';
        if (dst === -1) return 'alphaToTao';
        return 'alphaToAlpha';
    };

    // Apply a from/to selection, keeping source, destination and swap direction consistent.
    // Lite is any→any: selecting the token already on the other side flips it across.
    // Pro keeps the page's subnet on its current side, so only the other side changes and the
    // page itself never does. The flip button is what moves the page's subnet between sides.
    const applyTokenSelection = (netuid: number, changed: 'src' | 'dst') => {
        const pageNetuid = initialSubnetInfo.netuid;
        const prevDst = destinationSubnetId ?? (liteMode ? liveSubnetInfo.netuid : pageNetuid);
        let src = sourceSubnetId ?? -1;
        let dst = prevDst;
        if (!liteMode) {
            if (netuid === pageNetuid) return;
            if (changed === 'src') {
                if (src === pageNetuid) return;
                src = netuid;
            } else {
                if (dst === pageNetuid) return;
                dst = netuid;
            }
            if (src === dst) return;
        } else if (changed === 'src') {
            const displaced = src;
            src = netuid;
            if (src === dst) dst = displaced;
        } else {
            const displaced = dst;
            dst = netuid;
            if (dst === src) src = displaced;
        }
        setSourceSubnetId(src);
        setDestinationSubnetId(dst);
        setSwapDirection(deriveSwapDirection(src, dst));
        // A validator picked in Advanced belongs to the old destination subnet.
        if (dst !== prevDst) setSelectedValidator(taoAppValidatorAddress || null);
        // Lite has no page subnet, so track whichever side is a subnet. Pro stats stay on the
        // page's subnet.
        if (liteMode) setSelectedNetuid(dst !== -1 ? dst : src !== -1 ? src : 0);
    };

    const handleSourceTokenChange = (netuid: number) => applyTokenSelection(netuid, 'src');

    const handleDestinationTokenChange = (netuid: number) => applyTokenSelection(netuid, 'dst');

    // The page subnet is locked onto whichever side currently holds it.
    const sourceLocked = !liteMode && (sourceSubnetId ?? -1) === initialSubnetInfo.netuid;
    const destinationLocked =
        !liteMode && (destinationSubnetId ?? initialSubnetInfo.netuid) === initialSubnetInfo.netuid;

    // Client navigation to another subnet keeps this mounted, so move the lock onto the new page.
    const lockedNetuidRef = useRef(liteMode ? null : initialSubnetInfo.netuid);
    useEffect(() => {
        if (liteMode) return;
        const pageNetuid = initialSubnetInfo.netuid;
        if (lockedNetuidRef.current === pageNetuid) return;
        lockedNetuidRef.current = pageNetuid;
        setSourceSubnetId(-1);
        setDestinationSubnetId(pageNetuid);
        setSwapDirection('taoToAlpha');
        setSelectedNetuid(pageNetuid);
        setInputAmount('');
        setOutputAmount('');
        setSelectedValidator(taoAppValidatorAddress || null);
    }, [liteMode, initialSubnetInfo.netuid, taoAppValidatorAddress]);

    const livePriceSourceState = useLivePrice(
        sourceSubnetId !== null && sourceSubnetId > 0 ? sourceSubnetId : null
    );
    const livePriceDestState = useLivePrice(
        destinationSubnetId !== null && destinationSubnetId > 0 ? destinationSubnetId : null
    );
    const livePriceSource = livePriceSourceState.price;
    const livePriceDest = livePriceDestState.price;

    // A subnet side needs its on-chain price to quote a swap. Loading and failed
    // both disable the action; only a failed read shows an error.
    const sourceNeedsPrice = sourceSubnetId !== null && sourceSubnetId > 0;
    const destNeedsPrice = destinationSubnetId !== null && destinationSubnetId > 0;
    const sourcePriceLoading = sourceNeedsPrice && isLivePriceLoading(livePriceSourceState);
    const destPriceLoading = destNeedsPrice && isLivePriceLoading(livePriceDestState);
    const sourcePriceFailed = sourceNeedsPrice && isLivePriceFailed(livePriceSourceState);
    const destPriceFailed = destNeedsPrice && isLivePriceFailed(livePriceDestState);

    // MEV Shield and relay protect trades through a subnet pool, on either side. TAO and Root
    // have no pool, so a TAO <-> Root trade has nothing to shield.
    const touchesSubnetPool = sourceNeedsPrice || destNeedsPrice;
    const mevShieldToggle = globalMevShield && touchesSubnetPool;
    const { data: relayConfig } = useRelayConfig(mevShieldToggle);
    const canUseRelay = relayAvailable(relayConfig);
    const relayToggle = globalRelay && touchesSubnetPool && canUseRelay;

    const getLivePrice = (subnetId: number | null): number => {
        if (subnetId === null || subnetId === 0 || subnetId === -1) return 1;
        if (subnetId === sourceSubnetId && livePriceSource !== null) return livePriceSource;
        if (subnetId === destinationSubnetId && livePriceDest !== null) return livePriceDest;
        return subnetScreenerItems.find(s => s.netuid === subnetId)?.price || 0;
    };

    // Spot rate between the selected pair, shown before any amount is entered. Clicking the
    // row inverts it (the direction users read a price in is a preference, not the swap).
    const [isRateInverted, setIsRateInverted] = useState(false);

    const swapRate = useMemo(() => {
        const sourcePriceTao = getLivePrice(sourceSubnetId);
        const destPriceTao = getLivePrice(destinationSubnetId);
        if (
            sourceSubnetId === null ||
            destinationSubnetId === null ||
            sourceSubnetId === destinationSubnetId ||
            sourcePriceTao <= 0 ||
            destPriceTao <= 0
        ) {
            return null;
        }

        const base = isRateInverted ? destinationSubnetId : sourceSubnetId;
        const quote = isRateInverted ? sourceSubnetId : destinationSubnetId;
        const basePriceTao = isRateInverted ? destPriceTao : sourcePriceTao;
        const quotePriceTao = isRateInverted ? sourcePriceTao : destPriceTao;

        const isTaoSide = (id: number) => id === -1 || id === 0;
        // The pair rate already expresses the TAO price when one side is TAO/Root; only
        // alpha→alpha needs an explicit τ quote because neither side is τ.
        const showTaoPrice =
            !isTaoSide(sourceSubnetId) && !isTaoSide(destinationSubnetId) && !isTaoSide(base);

        return {
            baseLabel: tokenLabel(base),
            quoteLabel: tokenLabel(quote),
            rate: basePriceTao / quotePriceTao,
            basePriceTao: showTaoPrice ? basePriceTao : null,
            basePriceUsd:
                !isTaoSide(base) && taoMetrics?.price ? basePriceTao * taoMetrics.price : null,
        };
    }, [
        sourceSubnetId,
        destinationSubnetId,
        livePriceSource,
        livePriceDest,
        subnetScreenerItems,
        isRateInverted,
        taoMetrics?.price,
    ]);

    const [stakeRows, setStakeRows] = useState<
        {
            coldkey: string;
            drain: number;
            emission: number;
            hotkey: string;
            isRegistered: boolean;
            locked: number;
            netuid: number;
            stake: number;
            taoEmission: number;
        }[]
    >([]);
    // Names come from the shared, cached identity list, so a stake refresh
    // after a transaction or reconnect does not download it again.
    const { data: validatorIdentities } = useValidatorIdentities();
    // userStakeInfo also changes when the identity list does, which re-runs the
    // validator auto-selection effects below. That is expected: the pick prefers
    // validators by name, so it must be redone once the names arrive.
    const userStakeInfo = useMemo(() => {
        const names = new Map<string, string>();
        for (const identity of validatorIdentities ?? []) {
            if (identity.name) names.set(identity.hotkey, identity.name);
        }
        return stakeRows.map(row => ({
            ...row,
            validator_name: names.get(row.hotkey) || row.hotkey,
        }));
    }, [stakeRows, validatorIdentities]);
    const queryClient = useQueryClient();
    // A failed read leaves data undefined. Spendable stake then stays the full
    // position, and the chain still rejects an unstake that would break a lock.
    const { data: stakeAvailability = null } = useQuery(
        stakeAvailabilityQuery(
            api,
            selectedAccount?.address,
            Boolean(api && selectedAccount?.address && isSubtensorApiConnected)
        )
    );

    // One row per validator, shared with TWAP. The validators-tab series can
    // fill the list until that read arrives, and only for this page's subnet.
    const apyNetuid =
        destinationSubnetId != null && destinationSubnetId >= 0 ? destinationSubnetId : null;
    const latestApy = useLatestAlphaApy(apyNetuid);
    const currentAlphaApyData = useMemo(
        () =>
            latestApy.data ??
            (apyNetuid != null && apyNetuid === liveSubnetInfo.netuid
                ? (initialAlphaApyData ?? [])
                : []),
        [latestApy.data, apyNetuid, liveSubnetInfo.netuid, initialAlphaApyData]
    );
    const isApyDataLoading = latestApy.isLoading && currentAlphaApyData.length === 0;

    const [estimatedFee, setEstimatedFee] = useState<{
        alpha: string | null;
        tao: string | null;
        isLoading: boolean;
    }>({
        alpha: null,
        tao: null,
        isLoading: false,
    });

    const [txnWeightFee, setTxnWeightFee] = useState<number>(0);

    const [lastChecked, setLastChecked] = useState<Date | null>(null);

    // Add this state near the top of the component with other state variables
    const [coldkeyBalance, setColdkeyBalance] = useState<number>(0);

    const { data: substrateBalance } = useSubstrateBalance(selectedAccount?.address || '', 5000);

    const signerAddress = selectedAccount?.proxy ? selectedAccount.signer.address : '';
    const { data: signerSubstrateBalance } = useSubstrateBalance(signerAddress, 5000);
    const signerBalance = signerSubstrateBalance ?? 0;
    const feePayerBalance = selectedAccount?.proxy ? signerBalance : coldkeyBalance;
    // The AMM fee is taken out of the stake being moved, not free TAO. The fee
    // payer only spends free balance on the network fee.
    const insufficientForNetworkFee = feePayerBalance < txnWeightFee;

    useEffect(() => {
        if (substrateBalance !== undefined) {
            setColdkeyBalance(substrateBalance);
            setLastChecked(new Date());
        }
    }, [substrateBalance]);

    const walletStatus =
        isWalletConnected && selectedAccount?.address ? 'connected' : 'disconnected';

    // Calculate the price impact for a specific subnet and direction using simulation
    const calculateSubnetPriceImpact = async (
        amount: number,
        netuid: number | null,
        isUnstaking: boolean
    ): Promise<string> => {
        if (!amount || amount === 0 || !api || netuid === null || netuid === -1 || netuid === 0) {
            return '0.00%';
        }

        const currentPrice = getLivePrice(netuid);
        if (currentPrice === 0) return 'N/A';

        try {
            let expectedOutput: number;
            let expectedOutputAtCurrentPrice: number;

            if (isUnstaking) {
                const taoReceived =
                    (await simSwapAlphaForTao(api, netuid, amount * RAO_PER_TAO)) / RAO_PER_TAO;
                expectedOutput = taoReceived;
                expectedOutputAtCurrentPrice = amount * currentPrice;
            } else {
                const alphaReceived =
                    (await simSwapTaoForAlpha(api, netuid, amount * RAO_PER_TAO)) / RAO_PER_TAO;
                expectedOutput = alphaReceived;
                expectedOutputAtCurrentPrice = amount / currentPrice;
            }

            if (expectedOutput <= 0 || expectedOutputAtCurrentPrice <= 0) return 'N/A';

            // Price impact = (expected_at_current_price / actual_output - 1) * 100
            const impact = (expectedOutputAtCurrentPrice / expectedOutput - 1) * 100;

            if (impact < 0.01) return '<0.01%';
            if (impact < 0.1) return impact.toFixed(3) + '%';
            return impact.toFixed(2) + '%';
        } catch (error) {
            console.error('Error calculating price impact:', error);
            return 'N/A';
        }
    };

    // Determine color for price impact display
    const getPriceImpactColor = (impactText?: string): string => {
        if (!impactText || impactText === 'N/A' || impactText === '0.00%') return '';
        const impact = parseFloat(impactText.replace(/[%<]/g, ''));
        if (impact < 0.1) return 'text-green-500';
        if (impact < 0.5) return 'text-green-400';
        if (impact < 1.0) return 'text-amber-400';
        if (impact < 3.0) return 'text-amber-500';
        if (impact < 5.0) return 'text-orange-500';
        return 'text-red-500';
    };

    // State for cached price impact to avoid blocking UI
    const [priceImpactCache, setPriceImpactCache] = useState<{ [key: string]: string }>({});

    // Wrapper for calculatePriceImpact that handles the current swap direction
    const calculatePriceImpact = (): string => {
        if (!inputAmount || parseFloat(inputAmount) === 0) return '0.00%';
        const cacheKey = `${swapDirection}-${sourceSubnetId}-${destinationSubnetId}-${inputAmount}`;
        return priceImpactCache[cacheKey] || '0.00%';
    };

    // Calculate the destination subnet price impact for cross-subnet swaps
    const calculateDestinationPriceImpact = (): string => {
        if (swapDirection !== 'alphaToAlpha' || !inputAmount || parseFloat(inputAmount) === 0) {
            return '0.00%';
        }
        const cacheKey = `dest-${sourceSubnetId}-${destinationSubnetId}-${inputAmount}`;
        return priceImpactCache[cacheKey] || '0.00%';
    };

    // Replace single alert with array of alerts
    const [alerts, setAlerts] = useState<TransactionAlert[]>([]);

    // Process validators data - find unique validators
    const validators: Validator[] = useMemo(() => {
        if (!currentAlphaApyData || currentAlphaApyData.length === 0) return [];

        // Sort by timestamp in descending order to get the most recent data first
        const sortedData = [...currentAlphaApyData].sort((a, b) => {
            const dateA = new Date(a.timestamp as string | Date);
            const dateB = new Date(b.timestamp as string | Date);
            return dateB.getTime() - dateA.getTime(); // Descending order (newest first)
        });

        // Get unique hotkeys from the data
        const hotkeys = new Set(sortedData.map(item => item.hotkey as string).filter(Boolean));

        // Create validators map by selecting the most recent data for each hotkey
        const validatorMap = new Map<string, Validator>();

        // Process each hotkey
        hotkeys.forEach(hotkey => {
            // Find all data points for this hotkey
            const hotkeyData = sortedData.filter(item => item.hotkey === hotkey);

            // Get the most recent data point (should be first since we sorted by timestamp)
            const latestData = hotkeyData[0];
            if (!latestData) return;

            // Get the APY from alpha_apy field which is the correct field
            const apy = typeof latestData.alpha_apy === 'number' ? latestData.alpha_apy : 0;

            // Get validator name or create a fallback
            let name = latestData.validator_name as string;
            if (!name || name.length >= 48 || name.startsWith('5')) {
                name = `${hotkey.substring(0, 6)}...${hotkey.substring(hotkey.length - 6)}`;
            }

            validatorMap.set(hotkey, {
                hotkey,
                name,
                apy,
            });
        });

        // Get processed validators
        let result = Array.from(validatorMap.values());

        // Add Latent Holdings validator manually if it doesn't exist
        const latentHoldingsHotkey = taoAppValidatorAddress ? taoAppValidatorAddress : null;
        if (latentHoldingsHotkey && !validatorMap.has(latentHoldingsHotkey)) {
            result = result.concat([
                {
                    hotkey: latentHoldingsHotkey,
                    name: 'Latent Holdings',
                    apy: 0.0,
                },
            ]);
        }

        return sortValidators(result);
    }, [currentAlphaApyData, taoAppValidatorAddress]);

    // User stake per validator for the destination subnet (for ValidatorSelectorModal)
    const userStakesMap = useMemo(() => {
        if (
            !selectedAccount?.address ||
            userStakeInfo.length === 0 ||
            destinationSubnetId === null ||
            destinationSubnetId === -1
        ) {
            return undefined;
        }
        const map = new Map<string, number>();
        for (const s of userStakeInfo) {
            if (s.netuid === destinationSubnetId && s.stake > 0) {
                map.set(s.hotkey, s.stake);
            }
        }
        return map.size > 0 ? map : undefined;
    }, [userStakeInfo, destinationSubnetId, selectedAccount?.address]);

    // TAO value of the connected wallet's current stake per netuid (aggregated across hotkeys).
    // Used to pin staked subnets to the top of the token selector lists and show their TAO value.
    const stakedTaoByNetuid = useMemo(() => {
        const taoByNetuid = new Map<number, number>();
        if (!selectedAccount?.address || userStakeInfo.length === 0) return taoByNetuid;

        const priceByNetuid = new Map<number, number>();
        for (const opt of tokenOptions) priceByNetuid.set(opt.netuid, opt.price);

        const alphaByNetuid = new Map<number, number>();
        for (const s of userStakeInfo) {
            // Skip dust positions (same threshold used elsewhere for user stake).
            if (s.stake > STAKE_DUST_THRESHOLD) {
                alphaByNetuid.set(s.netuid, (alphaByNetuid.get(s.netuid) ?? 0) + s.stake);
            }
        }

        alphaByNetuid.forEach((alpha, netuid) => {
            // Root (0) is denominated 1:1 in TAO; subnets convert alpha → TAO via price.
            const price = netuid === 0 ? 1 : (priceByNetuid.get(netuid) ?? 0);
            const tao = alpha * price;
            if (tao > 0) taoByNetuid.set(netuid, tao);
        });
        return taoByNetuid;
    }, [userStakeInfo, tokenOptions, selectedAccount?.address]);

    // Handle validator refresh
    useEffect(() => {
        if (isValidatorsLoading) {
            // In a real implementation, this would be a API call to refresh validator data
            // For this example, we'll just simulate a refresh with a timeout
            const timer = setTimeout(() => {
                setIsValidatorsLoading(false);
            }, 1000);

            return () => clearTimeout(timer);
        }
    }, [isValidatorsLoading]);

    // Fetch user's balance when account or subnet changes
    useEffect(() => {
        const fetchBalances = async () => {
            if (!selectedAccount) return;

            setIsLoading(true);
            try {
                // Set source subnet to free balance (TAO) by default if not already set
                if (sourceSubnetId === null) {
                    setSourceSubnetId(-1); // -1 represents free balance
                }

                // Set destination subnet to current subnet
                if (destinationSubnetId === null) {
                    setDestinationSubnetId(liveSubnetInfo.netuid);
                }

                // Get the subnet ID we need validators for (either current subnet or source subnet)
                const targetSubnetId =
                    sourceSubnetId !== null && sourceSubnetId !== -1
                        ? sourceSubnetId
                        : liveSubnetInfo.netuid;

                // Filter for all items with matching targetSubnetId that have stake > 0
                const subnetData = userStakeInfo.filter(item => {
                    return item.netuid === targetSubnetId && item.stake && item.stake > 0;
                });

                // Load validator names for the target subnet
                let targetSubnetValidators = validators;

                // If sourceSubnetId is not the current subnet, we may need to fetch validators for that subnet
                if (
                    sourceSubnetId !== liveSubnetInfo.netuid &&
                    sourceSubnetId !== -1 &&
                    sourceSubnetId !== null
                ) {
                    try {
                        // Use the same validator data or fetch it if needed
                        // For now, we'll use validators we already have that might match
                        targetSubnetValidators = validators;
                    } catch (err) {
                        console.error('Error loading validators for subnet', sourceSubnetId, err);
                    }
                }

                // Try to find validator names by matching hotkeys with our validators list
                const alphaStakedByValidator = subnetData.map(item => {
                    return {
                        hotkey: item.hotkey,
                        name: item.validator_name
                            ? item.validator_name
                            : `${item.hotkey.substring(0, 6)}...${item.hotkey.substring(item.hotkey.length - 6)}`,
                        stake: item.stake || 0,
                    };
                });

                // Ensure we have non-zero stake values
                const validValidators = alphaStakedByValidator.filter(item => item.stake > 0);

                // If we have validators for the target subnet, select the first one by default
                if (validValidators.length > 0 && !selectedStakedValidator) {
                    const preferredValidator = validValidators.find(
                        v =>
                            v.name.includes('Latent Holdings') ||
                            v.name.includes('TAO.app') ||
                            v.name.includes('Owner14')
                    );
                    if (preferredValidator) {
                        setSelectedValidator(preferredValidator.hotkey);
                    } else {
                        // Fallback to the first validator if preferred names are not found
                        setSelectedValidator(validValidators[0].hotkey);
                    }
                }

                // TODO
            } catch (error) {
                console.error('Error fetching balances:', error);
            } finally {
                setIsLoading(false);
            }
        };

        // Call fetchBalances when account, subnet info, or source subnet changes
        if (selectedAccount && liveSubnetInfo) {
            fetchBalances();
        }

        if (!isAdvancedMode) {
            setSelectedValidator(taoAppValidatorAddress || null);
            setIsLoading(false);
        }
    }, [
        isAdvancedMode,
        selectedAccount,
        liveSubnetInfo?.netuid,
        validators,
        userStakeInfo,
        taoAppValidatorAddress,
    ]);

    // When the source SN changes, the selected staked validator is updated
    useEffect(() => {
        if (sourceSubnetId === null || sourceSubnetId === -1) {
            setSelectedStakedValidator('');
            return;
        }
        const targetSubnetId = sourceSubnetId > -1 ? sourceSubnetId : liveSubnetInfo.netuid;
        const subnetStakeRecords = userStakeInfo.filter(
            s => s.netuid === targetSubnetId && s.stake > 0
        );
        if (subnetStakeRecords.length > 0) {
            // Prefer the largest non-TAO.app stake so MAX / the balance check line up with
            // the hotkey alpha→alpha will actually move from. Fall back to largest overall.
            const byStakeDesc = (a: { stake: number }, b: { stake: number }) => b.stake - a.stake;
            const nonLatent = subnetStakeRecords
                .filter(s => s.hotkey !== taoAppValidatorAddress)
                .sort(byStakeDesc);
            const preferred = nonLatent[0] ?? [...subnetStakeRecords].sort(byStakeDesc)[0];
            setSelectedStakedValidator(preferred.hotkey);
        } else {
            setSelectedStakedValidator('');
        }
    }, [sourceSubnetId, userStakeInfo, liveSubnetInfo.netuid, taoAppValidatorAddress]);

    // Calculate swap based on which field was last edited
    // Assumes inputAmount and outputAmount are in TAO units
    useEffect(() => {
        // Don't calculate if both fields are empty
        if (!inputAmount && !outputAmount) {
            return;
        }

        if (sourceSubnetId === null || destinationSubnetId === null) {
            return;
        }

        const calc = async () => {
            // Get source and destination subnet info
            const sourceSubnet =
                sourceSubnetId === -1
                    ? { price: 1, alpha_in: 0, tao_in: 0 } // Free balance
                    : subnetScreenerItems.find(s => s.netuid === sourceSubnetId) || {
                          price: 0,
                          alpha_in: 0,
                          tao_in: 0,
                      };

            const destSubnet =
                destinationSubnetId === -1
                    ? { price: 1, alpha_in: 0, tao_in: 0 } // Free balance
                    : subnetScreenerItems.find(s => s.netuid === destinationSubnetId) || {
                          price: 0,
                          alpha_in: 0,
                          tao_in: 0,
                      };

            const sourcePrice = getLivePrice(sourceSubnetId);
            const destPrice = getLivePrice(destinationSubnetId);

            if (lastEditedField === 'input' && inputAmount) {
                const numericInput = parseFloat(inputAmount);
                if (isNaN(numericInput)) {
                    setOutputAmount('');
                    return;
                }

                if (
                    (destinationSubnetId === 0 || destinationSubnetId === -1) &&
                    (sourceSubnetId === 0 || sourceSubnetId === -1)
                ) {
                    // Root stake is 1:1
                    setOutputAmount(numericInput.toFixed(6));
                    return;
                }

                // Calculate output amount based on swap direction and AMM reserves
                if (swapDirection === 'taoToAlpha') {
                    // Use sim swap to estimate tao to alpha
                    const alphaReceived =
                        (await simSwapTaoForAlpha(
                            api!,
                            destinationSubnetId,
                            numericInput * RAO_PER_TAO
                        )) / RAO_PER_TAO;

                    setOutputAmount(alphaReceived.toFixed(6));
                } else if (swapDirection === 'alphaToTao') {
                    // Use sim swap to estimate alpha to tao
                    const taoReceived =
                        (await simSwapAlphaForTao(
                            api!,
                            sourceSubnetId,
                            numericInput * RAO_PER_TAO
                        )) / RAO_PER_TAO;

                    setOutputAmount(taoReceived.toFixed(6));
                } else if (swapDirection === 'alphaToAlpha') {
                    // Use sim swap to estimate alpha to alpha
                    // First sim to TAO then to alpha
                    let taoReceived = numericInput * RAO_PER_TAO;
                    if (sourceSubnetId !== 0 && sourceSubnetId !== -1) {
                        // If not root, convert alpha to tao
                        taoReceived = await simSwapAlphaForTao(
                            api!,
                            sourceSubnetId,
                            numericInput * RAO_PER_TAO
                        );
                    }

                    const alphaReceived = await simSwapTaoForAlpha(
                        api!,
                        destinationSubnetId,
                        taoReceived
                    );

                    setOutputAmount((alphaReceived / RAO_PER_TAO).toFixed(6));
                }
            } else if (lastEditedField === 'output' && outputAmount) {
                const numericOutput = parseFloat(outputAmount);
                if (isNaN(numericOutput)) {
                    setInputAmount('');
                    return;
                }

                if (
                    (destinationSubnetId === 0 || destinationSubnetId === -1) &&
                    (sourceSubnetId === 0 || sourceSubnetId === -1)
                ) {
                    // Root stake is 1:1
                    setInputAmount(numericOutput.toFixed(6));
                    return;
                }

                // Calculate input amount based on swap direction
                // Use price-based conversion to estimate input amount
                if (swapDirection === 'taoToAlpha') {
                    const input =
                        destSubnet.tao_in -
                        (destSubnet.tao_in * destSubnet.alpha_in) /
                            (destSubnet.alpha_in + numericOutput);
                    setInputAmount(input.toFixed(6));
                } else if (swapDirection === 'alphaToTao') {
                    const input =
                        sourcePrice === 0
                            ? 0
                            : (sourceSubnet.alpha_in * numericOutput) /
                              (sourceSubnet.tao_in - numericOutput);
                    setInputAmount(input.toFixed(6));
                } else if (swapDirection === 'alphaToAlpha') {
                    if (destinationSubnetId === 0) {
                        // Other subnet to Root: Reverse calculation
                        // This is an approximation since the exact reverse is complex
                        const input = numericOutput / sourcePrice;
                        setInputAmount(input.toFixed(6));
                        return;
                    }

                    if (sourceSubnetId === 0) {
                        // Root to other subnet: Reverse calculation
                        // This is an approximation since the exact reverse is complex
                        const input = numericOutput * destPrice;
                        setInputAmount(input.toFixed(6));
                        return;
                    }

                    // Regular cross-subnet (reverse calculation)
                    // This is a simplified approximation
                    // First convert destination alpha to TAO
                    const taoEquivalent = numericOutput * destPrice;
                    // Then convert TAO to source alpha
                    const input = sourcePrice === 0 ? 0 : taoEquivalent / sourcePrice;
                    setInputAmount(input.toFixed(6));
                }
            }
        };

        calc();
    }, [
        inputAmount,
        outputAmount,
        lastEditedField,
        swapDirection,
        livePriceSource,
        livePriceDest,
        liveSubnetInfo.netuid,
        sourceSubnetId,
        destinationSubnetId,
        subnetScreenerItems,
        api,
    ]);

    const handleSwapDirectionToggle = () => {
        // Toggle between source and destination
        const tempSourceSubnetId = sourceSubnetId;
        setSourceSubnetId(destinationSubnetId);
        setDestinationSubnetId(tempSourceSubnetId);

        setInputAmount(outputAmount);
        setOutputAmount(inputAmount);

        // Determine the new swap direction based on the toggled values
        const newDirection =
            swapDirection === 'taoToAlpha'
                ? 'alphaToTao'
                : swapDirection === 'alphaToTao'
                  ? 'taoToAlpha'
                  : 'alphaToAlpha';

        // Update swap direction
        setSwapDirection(newDirection);
        setLastEditedField(prev => (prev === 'input' ? 'output' : 'input'));
        // sourceSubnetId is the destination after the swap. A validator picked for the
        // old destination does not belong on the new one.
        if (destinationSubnetId !== sourceSubnetId) {
            setSelectedValidator(taoAppValidatorAddress || null);
        }
    };

    // TAO (rao) and alpha both have 9 decimal places of precision on-chain.
    const MAX_DECIMAL_PLACES = 9;
    const isValidAmount = (value: string) =>
        value === '' || new RegExp(`^\\d*\\.?\\d{0,${MAX_DECIMAL_PLACES}}$`).test(value);

    // Format a numeric amount to at most 9 decimals, truncating (not rounding up, so MAX
    // never exceeds the available balance) and stripping trailing zeros.
    const toAmountString = (n: number) => {
        if (!isFinite(n) || n <= 0) return '';
        const factor = 10 ** MAX_DECIMAL_PLACES;
        const truncated = Math.trunc(n * factor) / factor;
        if (truncated <= 0) return '';
        return truncated.toFixed(MAX_DECIMAL_PLACES).replace(/\.?0+$/, '');
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;

        // Only allow valid numeric input (including decimals and empty string), max 9 decimals
        if (isValidAmount(value)) {
            setInputAmount(value);
            setLastEditedField('input');
        }
    };

    const handleOutputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        if (isValidAmount(value)) {
            setOutputAmount(value);
            setLastEditedField('output');
        }
    };

    const handleMaxClick = () => {
        if (swapDirection === 'taoToAlpha') {
            setInputAmount(toAmountString(coldkeyBalance * 0.99));
            setLastEditedField('input');
        } else if (swapDirection === 'alphaToTao' || swapDirection === 'alphaToAlpha') {
            let stake: number = 0;
            // alpha→alpha always submits a single moveStake/swapStakeLimit from one hotkey.
            // Advanced alpha→TAO unstakes from the selected hotkey only. Non-advanced
            // alpha→TAO uses batchUnstake across hotkeys, so the aggregate is correct there.
            if (swapDirection === 'alphaToAlpha' || isAdvancedMode) {
                stake =
                    userStakeInfo.find(
                        s => s.netuid === sourceSubnetId && s.hotkey === selectedStakedValidator
                    )?.stake || 0;
            } else {
                stake =
                    userStakeInfo
                        .filter(s => s.netuid === sourceSubnetId)
                        .reduce((acc, curr) => acc + curr.stake, 0) || 0;
            }
            stake = spendableSwapStake({
                direction: swapDirection,
                sourceSubnetId,
                destinationSubnetId,
                held: stake,
                availability:
                    sourceSubnetId !== null ? stakeAvailability?.get(sourceSubnetId) : undefined,
            });

            if (stake > 0) {
                setInputAmount(toAmountString(stake));
                setLastEditedField('input');
            }
        }
    };

    const handleValidatorChange = (value: string) => {
        setSelectedValidator(value);
    };

    const makeAlertId = () => {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        alertIdCounterRef.current += 1;
        return `${Date.now()}-${alertIdCounterRef.current}`;
    };

    const normalizeAlertMessage = (message: string) =>
        message
            .replace(/^Error preparing transaction:\s*/i, '')
            .replace(/^Transaction error:\s*/i, '')
            .trim();

    // Function to show an alert - update to add to array instead of replacing
    const showAlert = (type: 'success' | 'error' | 'warning', title: string, message: string) => {
        const newAlert: TransactionAlert = {
            id: makeAlertId(),
            type,
            title,
            message,
            isVisible: true,
        };

        // Use functional update to check against latest state (prevents race conditions)
        setAlerts(prev => {
            // For error alerts, check for duplicates in the current state
            if (type === 'error') {
                const isCancellationError =
                    message.toLowerCase().includes('cancel') || message === 'Cancelled';

                if (isCancellationError) {
                    // Remove existing cancellation errors and add new one
                    const filtered = prev.filter(
                        a =>
                            !(
                                a.type === 'error' &&
                                a.title === title &&
                                (a.message.toLowerCase().includes('cancel') ||
                                    a.message === 'Cancelled')
                            )
                    );
                    return [...filtered, newAlert];
                } else {
                    // Check for exact duplicates - skip if already exists
                    const normalizedIncoming = normalizeAlertMessage(message);
                    const hasDuplicate = prev.some(
                        a =>
                            a.isVisible &&
                            a.type === 'error' &&
                            a.title === title &&
                            normalizeAlertMessage(a.message) === normalizedIncoming
                    );
                    if (hasDuplicate) {
                        return prev; // Don't add duplicate
                    }
                }
            }
            return [...prev, newAlert];
        });

        // Play success sound for successful transactions
        if (type === 'success') {
            const audio = (successAudioRef.current ??= new Audio('/sounds/success-ding.mp3'));
            audio.play().catch(err => {
                console.error('Could not play success sound:', err);
            });
        }

        // Auto-hide only success alerts after 20 seconds
        if (type === 'success') {
            setTimeout(() => {
                setAlerts(prev =>
                    prev.map(alert =>
                        alert.id === newAlert.id ? { ...alert, isVisible: false } : alert
                    )
                );
            }, 20000);
        }
    };

    // Function to hide an alert by ID
    const hideAlert = (alertId: string) => {
        setAlerts(prev =>
            prev.map(alert => (alert.id === alertId ? { ...alert, isVisible: false } : alert))
        );
    };

    // Helper function to clear transaction status alerts
    const clearTransactionAlerts = () => {
        setAlerts(prev =>
            prev.map(alert => {
                // Hide any transaction-related alerts (including MEV Shield and Relay alerts)
                if (
                    alert.title.includes('Transaction') ||
                    alert.title.includes('Waiting') ||
                    alert.title.includes('Preparing') ||
                    alert.title.includes('Broadcasting') ||
                    alert.title.includes('Ready to Sign') ||
                    alert.title.includes('Optimizing') ||
                    alert.title.includes('MEV Shield') ||
                    alert.title.includes('Relay Service') ||
                    alert.title.includes('Connection Issue')
                ) {
                    return { ...alert, isVisible: false };
                }
                return alert;
            })
        );
    };

    const handleSwap = async () => {
        // Validate input and selection
        if (
            (swapDirection === 'taoToAlpha' || swapDirection === 'alphaToAlpha') &&
            !selectedValidator
        ) {
            showAlert('warning', 'Validator Required', 'Please select a validator to stake to');
            return;
        }

        if (
            (swapDirection === 'alphaToTao' || swapDirection === 'alphaToAlpha') &&
            !selectedStakedValidator
        ) {
            showAlert('warning', 'Validator Required', 'Please select a validator to unstake from');
            return;
        }

        const swapAmount = parseFloat(inputAmount);
        if (!swapAmount || swapAmount <= 0) {
            showAlert('warning', 'Invalid Amount', 'Please enter an amount greater than zero');
            return;
        }
        // Lite always enforces; Pro enforces when Advanced "Require Sufficient Balance" is on.
        if ((liteMode || enforceBalanceCheck) && swapAmount > topBalance) {
            showAlert(
                'error',
                'Insufficient Balance',
                `Amount exceeds your available balance (${topBalance.toFixed(6)} ${tickerName(topTokenSymbol)})`
            );
            return;
        }

        // Validate amount against the hotkey that will actually sign the extrinsic.
        // alpha→alpha always uses a single hotkey; advanced alpha→TAO does too.
        // Non-advanced alpha→TAO is covered by the aggregate topBalance check above.
        if (
            swapDirection === 'alphaToAlpha' ||
            (swapDirection === 'alphaToTao' && isAdvancedMode)
        ) {
            const stakeRecord = userStakeInfo.find(
                s => s.netuid === sourceSubnetId && s.hotkey === selectedStakedValidator
            );
            const validatorStake = stakeRecord?.stake || 0;
            if (swapAmount > validatorStake) {
                showAlert(
                    'error',
                    'Invalid Amount',
                    `Cannot ${swapDirection === 'alphaToAlpha' ? 'move' : 'unstake'} more than the validator's balance (${validatorStake.toFixed(4)} ${tickerName(topTokenSymbol)})`
                );
                return;
            }
        }

        if (!selectedAccount) {
            showAlert('warning', 'Wallet Required', 'Please connect your wallet first');
            return;
        }

        if (!api || !isSubtensorApiConnected) {
            showAlert(
                'error',
                'Network Issue',
                'Subtensor API is not connected. Please wait for reconnect and try again.'
            );
            return;
        }

        const txRequestId = ++txRequestIdRef.current;
        let statusErrorShownForRequest = false;
        setIsLoading(true);
        // Reset transaction status
        setTxStatus('idle');

        try {
            await api.isReady;
            const amount = inputAmount;
            // Ensure slippageTolerance is a valid number
            const slippageTolerance = // default to 0.5%
                !slippage || isNaN(parseFloat(slippage)) ? 0.5 : parseFloat(slippage);

            // Format source and destination subnets based on swap direction
            let sourceNetuid: number, destNetuid: number;

            if (swapDirection === 'taoToAlpha') {
                sourceNetuid = -1; // TAO (free balance)
                destNetuid = destinationSubnetId || liveSubnetInfo.netuid;
            } else if (swapDirection === 'alphaToTao') {
                sourceNetuid = sourceSubnetId || liveSubnetInfo.netuid;
                destNetuid = -1; // TAO (free balance)
            } else {
                // alphaToAlpha
                sourceNetuid = sourceSubnetId as number;
                destNetuid = destinationSubnetId as number;
            }

            const sourcePrice = getLivePrice(sourceNetuid) || 1;
            const destPrice = getLivePrice(destNetuid) || 1;

            let limitPriceRaw = 1.0; // Default value to ensure it's always defined
            let floatAmount = 0;
            try {
                floatAmount = parseFloat(amount);
                if (isNaN(floatAmount)) {
                    showAlert('error', 'Invalid Amount', 'Please enter a valid amount');
                    return;
                }
            } catch (error: any) {
                console.error('Error parsing amount:', error);
                showAlert('error', 'Invalid Amount', 'Please enter a valid amount');
                return;
            }

            limitPriceRaw = await estimateLimitPrice(
                api!,
                sourceNetuid,
                destNetuid,
                sourcePrice,
                destPrice,
                floatAmount,
                slippageTolerance
            );

            // Convert to RAO and ensure integer (no decimal points)
            // Price is in TAO per α so we need to calculate RAO per α
            const limitPrice = Math.floor(limitPriceRaw * RAO_PER_TAO);

            // Ensure allowPartialStake is a boolean value
            const allowPartialStakeValue = Boolean(allowPartialStake);

            // OPTIMIZED: Set up transaction status handler with faster feedback
            const handleTxStatus = (status: SwapTransactionStatus, message?: string) => {
                if (txRequestId !== txRequestIdRef.current) return;

                // Update current status
                setTxStatus(status);
                if (status === 'error') {
                    statusErrorShownForRequest = true;
                }
                if (status === 'finalized' || status === 'error' || status === 'idle') {
                    setIsLoading(false);
                }

                // Clear existing transaction alerts before showing new ones
                clearTransactionAlerts();

                // Show appropriate alerts for status updates with optimized messaging
                switch (status) {
                    case 'preparing':
                        showAlert(
                            'warning',
                            'Preparing Transaction',
                            'Setting up optimal transaction parameters...'
                        );
                        break;
                    case 'signing':
                        showAlert(
                            'warning',
                            'Waiting to Sign',
                            'Please approve the transaction in your wallet extension'
                        );
                        break;
                    // MEV Shield specific statuses
                    case 'mev_signing_original':
                        showAlert(
                            'warning',
                            'MEV Shield: Step 1 of 2',
                            'Please sign your transaction in your wallet. A second signature will be required to encrypt and protect it.'
                        );
                        break;
                    case 'mev_encrypting':
                        showAlert(
                            'warning',
                            'MEV Shield: Encrypting',
                            'Step 1 complete ✓ Encrypting your transaction for MEV protection...'
                        );
                        break;
                    case 'mev_signing_encrypted':
                        showAlert(
                            'warning',
                            'MEV Shield: Step 2 of 2',
                            'Please approve the protected transaction in your wallet to complete the process.'
                        );
                        break;
                    case 'relay_preparing':
                        showAlert(
                            'warning',
                            'Relay Service',
                            'Preparing your encrypted transaction. Please sign once to authorize.'
                        );
                        break;
                    case 'relay_submitting':
                        showAlert(
                            'warning',
                            'Relay Service',
                            'Submitting encrypted transaction via relay for additional privacy...'
                        );
                        break;
                    case 'relay_verifying':
                        showAlert(
                            'warning',
                            'Verifying Transaction',
                            'Relay accepted. Verifying execution on-chain...'
                        );
                        break;
                    case 'broadcasting':
                        showAlert(
                            'warning',
                            'Transaction Sent',
                            'Confirming in 2 to 12 seconds...'
                        );
                        break;
                    case 'announcing':
                        showAlert(
                            'warning',
                            'Announcing Transaction',
                            'Confirming in 2 to 12 seconds...'
                        );
                        break;
                    case 'announced':
                        showAlert(
                            'warning',
                            'Transaction Announced',
                            'Transaction was announced to the network'
                        );
                        break;
                    case 'delay':
                        showAlert(
                            'warning',
                            'Waiting for Proxy Delay',
                            message || 'Waiting for proxy delay to complete...'
                        );
                        break;
                    case 'inBlock':
                        showAlert(
                            'warning',
                            'Transaction In Block',
                            message || 'Included in a block — waiting for finalization...'
                        );
                        break;
                    case 'finalized':
                        if (relayToggle && mevShieldToggle) {
                            showAlert(
                                'success',
                                'Transaction Confirmed via Relay',
                                'Your transaction was successfully submitted through the relay service with MEV protection.'
                            );
                        } else {
                            showAlert(
                                'success',
                                'Transaction Confirmed',
                                'Your transaction is successful'
                            );
                        }
                        break;

                    case 'error':
                        // Parse the error message for Subtensor custom errors
                        const subtensorError = parseSubtensorError(message || '');
                        if (subtensorError) {
                            const { details } = subtensorError;
                            showAlert(
                                'error',
                                'Transaction Failed',
                                `${details.error}: ${details.description}`
                            );
                        } else {
                            showAlert(
                                'error',
                                'Transaction Failed',
                                message || 'There was an error processing your transaction'
                            );
                        }
                        break;
                }
            };

            let txHash: string | undefined;

            if (swapDirection === 'taoToAlpha') {
                // Staking: Stake the full amount
                const validator = selectedValidator as string;

                txHash = await stake(
                    api,
                    validator,
                    destNetuid,
                    amount,
                    limitPrice.toString(), // Use the integer value as string
                    allowPartialStakeValue, // Use the boolean value
                    {
                        account: selectedAccount,
                        allAccounts: walletAccounts,
                        onStatusChange: handleTxStatus,
                        mevShield: mevShieldToggle,
                        useRelay: relayToggle,
                    }
                );

                // Track stake event after successful transaction
                plausible('stake', {
                    props: {
                        subnet_id: destNetuid,
                        amount: parseFloat(amount),
                        validator_hotkey: validator,
                    },
                });
                posthog.capture('stake', {
                    subnet_id: destNetuid,
                    amount: parseFloat(amount),
                    validator_hotkey: validator,
                });
            } else if (swapDirection === 'alphaToTao') {
                // Unstaking logic
                if (isAdvancedMode) {
                    // Advanced mode: Unstake from specific selected validator
                    const validator = selectedStakedValidator as string;

                    txHash = await unstake(
                        api,
                        validator,
                        sourceNetuid,
                        amount,
                        limitPrice.toString(),
                        allowPartialStake,
                        {
                            account: selectedAccount,
                            allAccounts: walletAccounts,
                            onStatusChange: handleTxStatus,
                            mevShield: mevShieldToggle,
                            useRelay: relayToggle,
                        }
                    );

                    // Track unstake event
                    plausible('unstake', {
                        props: {
                            subnet_id: sourceNetuid,
                            amount: parseFloat(amount),
                            validator_hotkey: validator,
                            price: sourcePrice,
                        },
                    });
                    posthog.capture('unstake', {
                        subnet_id: sourceNetuid,
                        amount: parseFloat(amount),
                        validator_hotkey: validator,
                        price: sourcePrice,
                    });
                } else {
                    // Standard mode: Auto-distribute unstake amount across validators
                    const totalAmountToUnstake = parseFloat(amount);
                    let remainingAmount = totalAmountToUnstake;
                    const unstakeRequests: {
                        hotkey: string;
                        amount: string;
                        limitPrice: string;
                        allowPartial: boolean;
                    }[] = [];

                    // Get all validators with stake on this subnet
                    const stakedValidators = userStakeInfo
                        .filter(s => s.netuid === sourceNetuid && s.stake > 0)
                        .sort((a, b) => {
                            // Deprioritize TAO.app validators (move them to the end)
                            const aIsTaoApp = TAO_APP_VALIDATORS.includes(a.hotkey);
                            const bIsTaoApp = TAO_APP_VALIDATORS.includes(b.hotkey);

                            if (aIsTaoApp && !bIsTaoApp) return 1;
                            if (!aIsTaoApp && bIsTaoApp) return -1;

                            // Otherwise sort by stake descending
                            return b.stake - a.stake;
                        });

                    for (const validator of stakedValidators) {
                        if (remainingAmount <= 0) break;

                        const amountFromValidator = Math.min(remainingAmount, validator.stake);

                        // Only add if amount is significant (avoid dust issues)
                        if (amountFromValidator > 0.000001) {
                            unstakeRequests.push({
                                hotkey: validator.hotkey,
                                amount: amountFromValidator.toFixed(9), // Ensure precision
                                limitPrice: limitPrice.toString(),
                                allowPartial: allowPartialStake,
                            });
                            remainingAmount -= amountFromValidator;
                        }
                    }

                    if (unstakeRequests.length === 0) {
                        showAlert('error', 'Error', 'No valid stake found to unstake');
                        setIsLoading(false);
                        return;
                    }

                    if (unstakeRequests.length === 1) {
                        // Single validator - use standard unstake
                        const req = unstakeRequests[0];
                        txHash = await unstake(
                            api,
                            req.hotkey,
                            sourceNetuid,
                            req.amount,
                            req.limitPrice,
                            req.allowPartial,
                            {
                                account: selectedAccount,
                                allAccounts: walletAccounts,
                                onStatusChange: handleTxStatus,
                                mevShield: mevShieldToggle,
                                useRelay: relayToggle,
                            }
                        );
                    } else {
                        txHash = await batchUnstake(api, unstakeRequests, sourceNetuid, {
                            account: selectedAccount,
                            allAccounts: walletAccounts,
                            onStatusChange: handleTxStatus,
                            mevShield: mevShieldToggle,
                            useRelay: relayToggle,
                        });
                    }

                    plausible('unstake', {
                        props: {
                            subnet_id: sourceNetuid,
                            amount: totalAmountToUnstake,
                            validator_hotkey: 'batch', // Indicate batch operation
                            price: sourcePrice,
                        },
                    });
                    posthog.capture('unstake', {
                        subnet_id: sourceNetuid,
                        amount: totalAmountToUnstake,
                        validator_hotkey: 'batch',
                        price: sourcePrice,
                    });
                }
            } else if (swapDirection === 'alphaToAlpha') {
                const sourceValidator = selectedStakedValidator as string;
                const destValidator = selectedValidator as string;

                // First check if source and destination validators are the same
                if (sourceValidator === destValidator && sourceNetuid === destNetuid) {
                    showAlert(
                        'warning',
                        'Invalid Operation',
                        'Cannot swap stake to the same validator on the same subnet'
                    );
                    setIsLoading(false);
                    return;
                }

                if (sourceValidator === destValidator) {
                    // use swapStakeLimit
                    txHash = await swapStakeLimit(
                        api!,
                        sourceValidator, // Source validator hotkey to unstake from
                        sourceNetuid.toString(), // Source subnet ID
                        destNetuid.toString(), // Destination subnet ID
                        parseFloat(amount), // Amount to move (in source Alpha)
                        parseFloat(limitPrice.toString()),
                        allowPartialStake,
                        {
                            account: selectedAccount,
                            allAccounts: walletAccounts,
                            onStatusChange: handleTxStatus,
                            mevShield: mevShieldToggle,
                            useRelay: relayToggle,
                        }
                    );
                } else {
                    // Different hotkeys: moveStakeLimit carries the same limit price as
                    // swapStakeLimit. Plain moveStake has no limit and was sandwiched.
                    txHash = await moveStakeLimit(
                        api!,
                        sourceValidator, // Source validator hotkey to unstake from
                        destValidator, // Destination validator to stake to
                        sourceNetuid.toString(), // Source subnet ID
                        destNetuid.toString(), // Destination subnet ID
                        parseFloat(amount), // Amount to move (in source Alpha)
                        parseFloat(limitPrice.toString()),
                        allowPartialStake,
                        {
                            account: selectedAccount,
                            allAccounts: walletAccounts,
                            onStatusChange: handleTxStatus,
                            mevShield: mevShieldToggle,
                            useRelay: relayToggle,
                        }
                    );
                }

                plausible('move_stake', {
                    props: {
                        // using destNetuid because we are moving stake to destNetuid
                        subnet_id: destNetuid,
                        amount: parseFloat(amount),
                        from_validator_hotkey: sourceValidator,
                        to_validator_hotkey: destValidator,
                        // because amount swapped is in source SN term, we need to use sourceNetuid to get the price
                        price: subnetScreenerItems.find(s => s.netuid === sourceNetuid)?.price || 0,
                    },
                });
                posthog.capture('move_stake', {
                    subnet_id: destNetuid,
                    amount: parseFloat(amount),
                    from_validator_hotkey: sourceValidator,
                    to_validator_hotkey: destValidator,
                    price: subnetScreenerItems.find(s => s.netuid === sourceNetuid)?.price || 0,
                });
            }

            if (liteMode && txHash) {
                const id = txHash.startsWith('0x') ? txHash : `0x${txHash}`;
                setJustSucceededTxId(id);
                setSuccessfulTxs(prev => {
                    const list = Array.isArray(prev) ? prev : [];
                    const now = Date.now();
                    return [
                        { id, at: now },
                        ...pruneLiteSuccessfulTxs(list, now).filter(t => t.id !== id),
                    ].slice(0, 20);
                });
            }
        } catch (txError: any) {
            if (txRequestId !== txRequestIdRef.current) return;
            setIsLoading(false);

            const errorAlreadyShown = statusErrorShownForRequest;

            setTxStatus('idle'); // Reset status to allow retry

            // Parse error for user-friendly message
            const errorMessage = txError.message || 'An unexpected error occurred';
            const subtensorError = parseSubtensorError(errorMessage);

            // Track transaction failure
            const transactionType =
                swapDirection === 'taoToAlpha'
                    ? 'stake'
                    : swapDirection === 'alphaToTao'
                      ? 'unstake'
                      : 'move_stake';
            const netuid =
                swapDirection === 'taoToAlpha'
                    ? destinationSubnetId || liveSubnetInfo.netuid
                    : sourceSubnetId || liveSubnetInfo.netuid;

            posthog.capture('transaction_failure', {
                transaction_type: transactionType,
                subnet_id: netuid,
                error_message: errorMessage,
            });
            plausible('transaction_failure', {
                props: {
                    transaction_type: transactionType,
                    subnet_id: netuid,
                    error_message: errorMessage,
                },
            });

            // Only show alert if not already shown by handleTxStatus
            if (!errorAlreadyShown) {
                if (subtensorError) {
                    const { details } = subtensorError;
                    showAlert(
                        'error',
                        'Transaction Failed',
                        `${details.error}: ${details.description}`
                    );
                } else {
                    showAlert('error', 'Transaction Failed', errorMessage);
                }
            }
        }
    };

    // Extract symbols map to avoid recalculating when other subnet data changes
    const subnetSymbols = useMemo(() => {
        const symbolMap = new Map<number, string>();
        subnetScreenerItems.forEach(subnet => {
            symbolMap.set(subnet.netuid, subnet.symbol);
        });
        return symbolMap;
    }, [subnetScreenerItems.map(s => `${s.netuid}:${s.symbol}`).join(',')]);

    // Determine which balances to display based on swap direction
    const topTokenSymbol = useMemo(() => {
        if (sourceSubnetId === -1) return 'T';
        if (sourceSubnetId === 0) return 'T';
        if (sourceSubnetId === null) return 'α';
        return subnetSymbols.get(sourceSubnetId) || 'α';
    }, [sourceSubnetId, subnetSymbols]);

    const bottomTokenSymbol = useMemo(() => {
        if (destinationSubnetId === -1) return 'T';
        if (destinationSubnetId === 0) return 'T';
        if (destinationSubnetId === null) return 'α';
        return subnetSymbols.get(destinationSubnetId) || 'α';
    }, [destinationSubnetId, subnetSymbols]);

    // Same-subnet Cross is a validator reassignment; alpha never hits the pool.
    // Both ids start null, and null === null must not count as a same-subnet move.
    const isSameSubnetMove =
        swapDirection === 'alphaToAlpha' &&
        sourceSubnetId !== null &&
        sourceSubnetId === destinationSubnetId;

    const topBalance = useMemo(() => {
        if (sourceSubnetId === -1) {
            return coldkeyBalance;
        }
        // alpha→alpha always moves from a single hotkey; advanced unstake is also
        // single-hotkey. Showing/enforcing the subnet aggregate would let MAX pass the
        // UI check and then fail on-chain when stake is split across validators.
        const held =
            swapDirection === 'alphaToAlpha' || isAdvancedMode
                ? userStakeInfo.find(
                      s => s.netuid === sourceSubnetId && s.hotkey === selectedStakedValidator
                  )?.stake || 0
                : userStakeInfo
                      .filter(s => s.netuid === sourceSubnetId)
                      .reduce((acc, curr) => acc + curr.stake, 0) || 0;
        return spendableSwapStake({
            direction: swapDirection,
            sourceSubnetId,
            destinationSubnetId,
            held,
            availability:
                sourceSubnetId !== null ? stakeAvailability?.get(sourceSubnetId) : undefined,
        });
    }, [
        sourceSubnetId,
        destinationSubnetId,
        coldkeyBalance,
        userStakeInfo,
        stakeAvailability,
        swapDirection,
        isAdvancedMode,
        selectedStakedValidator,
    ]);

    const bottomBalance = useMemo(() => {
        if (destinationSubnetId === -1) {
            return coldkeyBalance;
        } else {
            return (
                userStakeInfo
                    .filter(s => s.netuid === destinationSubnetId)
                    .reduce((acc, curr) => acc + curr.stake, 0) || 0
            );
        }
    }, [destinationSubnetId, userStakeInfo, coldkeyBalance]);

    // Helper function to handle slippage input change
    const handleSlippageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        // Only allow positive numbers up to 10%
        const value = e.target.value;
        if (value === '' || (/^\d*\.?\d*$/.test(value) && parseFloat(value) <= 10)) {
            if (value !== '' && !isNaN(parseFloat(value))) {
                setSlippage(value);
            }
        }
    };

    // Helper function to format slippage tooltip based on swap direction
    const getSlippageTooltip = () => {
        const baseMessage =
            swapDirection === 'taoToAlpha'
                ? "Sets the maximum price increase you're willing to accept. Your transaction will revert if the price rises more than this percentage."
                : "Sets the maximum price decrease you're willing to accept. Your transaction will revert if the price falls more than this percentage.";

        return (
            <>
                <span className="block">{baseMessage}</span>
                <span className="text-muted-foreground mt-2 block text-xs">
                    Slippage is automatically calculated based on expected price impact plus a 0.3%
                    buffer for optimal transaction success.
                </span>
            </>
        );
    };

    // Calculate the TAO equivalent for cross-subnet swaps
    const taoEquivalent = useMemo(() => {
        if (swapDirection !== 'alphaToAlpha' || !inputAmount || parseFloat(inputAmount) === 0) {
            return null;
        }

        const sourcePrice = getLivePrice(sourceSubnetId);
        if (sourcePrice === 0 && sourceSubnetId !== 0) {
            return null;
        }

        const amountNum = parseFloat(inputAmount);
        return amountNum * sourcePrice;
    }, [swapDirection, inputAmount, sourceSubnetId, livePriceSource, subnetScreenerItems]);

    // Function to get the current operation title based on swap direction
    const getOperationTitle = () => {
        if (liteMode) return 'Swap';
        if (swapDirection === 'taoToAlpha') return 'Stake';
        if (swapDirection === 'alphaToTao') return 'Unstake';
        return 'Cross-Subnet Swap';
    };

    // Add fee estimation function
    const estimateTransactionFees = async () => {
        if (
            !selectedAccount ||
            !inputAmount ||
            parseFloat(inputAmount) <= 0 ||
            !api ||
            !isSubtensorApiConnected
        ) {
            // Reset fee state if no valid input or API not connected
            setEstimatedFee({
                alpha: null,
                tao: null,
                isLoading: false,
            });
            setTxnWeightFee(0);
            return;
        }

        try {
            setEstimatedFee(prev => ({ ...prev, isLoading: true }));
            const coldkey = selectedAccount.address;

            // Different estimation logic based on swap direction
            if (swapDirection === 'taoToAlpha') {
                // Staking: TAO to Alpha - "add stake" in screenshot
                // Format: origin=None, origin_coldkey_account=coldkey, destination=(hotkey, netuid), destination_coldkey_account=coldkey, amount=AMOUNT_TAO
                let hotkeyNetuid: [string, number] | null = null;

                if (
                    selectedValidator &&
                    destinationSubnetId !== null &&
                    destinationSubnetId !== -1
                ) {
                    hotkeyNetuid = [selectedValidator, destinationSubnetId];
                }

                const fee = await getEstimatedStakeFee(
                    api,
                    null, // origin=None (not already staked)
                    coldkey, // origin_coldkey_account=coldkey
                    hotkeyNetuid, // destination=(hotkey, netuid)
                    coldkey, // destination_coldkey_account=coldkey
                    parseFloat(inputAmount) // amount=AMOUNT_TAO
                );

                // Convert RAO to TAO for display
                const feeTao = raoToTao(fee);

                setEstimatedFee({
                    alpha: null,
                    tao: feeTao.toFixed(9),
                    isLoading: false,
                });
                const txnWeightFee = await getTxnWeightFee(api, coldkey, 'stake', {
                    hotkey: selectedValidator,
                    netuid: destinationSubnetId,
                    amount: parseFloat(inputAmount),
                    limitPrice: 1,
                    allowPartial: false,
                });
                setTxnWeightFee(raoToTao(txnWeightFee));
            } else if (swapDirection === 'alphaToTao') {
                // Unstaking: Alpha to TAO - "remove stake" in screenshot
                // Format: origin=(hotkey, netuid), origin_coldkey_account=coldkey, destination=None, destination_coldkey_account=coldkey, amount=AMOUNT_ALPHA
                let hotkeyNetuid: [string, number] | null = null;

                if (selectedStakedValidator && sourceSubnetId !== null && sourceSubnetId !== -1) {
                    hotkeyNetuid = [selectedStakedValidator, sourceSubnetId];
                }

                const fee = await getEstimatedStakeFee(
                    api,
                    hotkeyNetuid, // origin=(hotkey, netuid) (already staked)
                    coldkey, // origin_coldkey_account=coldkey
                    null, // destination=None (will be no longer staked)
                    coldkey, // destination_coldkey_account=coldkey
                    parseFloat(inputAmount) // amount=AMOUNT_ALPHA
                );

                // Convert RAO to TAO for display
                const feeTao = raoToTao(fee);

                setEstimatedFee({
                    alpha: feeTao.toFixed(9),
                    tao: null,
                    isLoading: false,
                });
                const txnWeightFee = await getTxnWeightFee(api, coldkey, 'unstake', {
                    hotkey: selectedStakedValidator,
                    netuid: sourceSubnetId,
                    amount: parseFloat(inputAmount),
                    limitPrice: 0,
                    allowPartial: false,
                });
                setTxnWeightFee(raoToTao(txnWeightFee));
            } else if (swapDirection === 'alphaToAlpha') {
                // Same-subnet moves skip the AMM (no pool fee). A change of netuid
                // swaps once; get_stake_fee prices destination.or(origin), so a move
                // into root must be quoted as a source unstake or netuid 0 returns 0.
                const leg = crossStakeFeeLeg(
                    sourceSubnetId,
                    destinationSubnetId,
                    parseFloat(inputAmount)
                );

                if (leg.kind === 'none') {
                    setEstimatedFee({
                        alpha: sourceSubnetId === 0 ? null : '0',
                        tao: sourceSubnetId === 0 ? '0' : null,
                        isLoading: false,
                    });
                } else if (leg.kind === 'tao') {
                    // get_stake_fee ignores the hotkey and only reads the netuid.
                    const fee = await getEstimatedStakeFee(
                        api,
                        null,
                        coldkey,
                        [selectedValidator || coldkey, leg.netuid],
                        coldkey,
                        leg.amount
                    );
                    setEstimatedFee({
                        alpha: null,
                        tao: raoToTao(fee).toFixed(9),
                        isLoading: false,
                    });
                } else {
                    const fee = await getEstimatedStakeFee(
                        api,
                        [selectedStakedValidator || coldkey, leg.netuid],
                        coldkey,
                        null,
                        coldkey,
                        leg.amount
                    );
                    setEstimatedFee({
                        alpha: raoToTao(fee).toFixed(9),
                        tao: null,
                        isLoading: false,
                    });
                }

                let txnWeightFee: string;
                if (selectedStakedValidator === selectedValidator) {
                    txnWeightFee = await getTxnWeightFee(api, coldkey, 'swap_stake', {
                        originHotkey: selectedStakedValidator,
                        destinationHotkey: selectedValidator,
                        originNetuid: sourceSubnetId,
                        destinationNetuid: destinationSubnetId,
                        amount: parseFloat(inputAmount),
                        limitPrice: 0,
                        allowPartial: false,
                    });
                } else {
                    txnWeightFee = await getTxnWeightFee(api, coldkey, 'move_stake_limit', {
                        originHotkey: selectedStakedValidator,
                        destinationHotkey: selectedValidator,
                        originNetuid: sourceSubnetId,
                        destinationNetuid: destinationSubnetId,
                        amount: parseFloat(inputAmount),
                        limitPrice: 0,
                        allowPartial: false,
                    });
                }
                setTxnWeightFee(raoToTao(txnWeightFee));
            }
        } catch (error) {
            console.error('Error estimating fees:', error);

            // Check if it's a connection error and trigger reconnect
            if (
                error instanceof Error &&
                (error.message.includes('WebSocket is not connected') ||
                    error.message.includes('Failed WS Request') ||
                    error.message.includes('connection'))
            ) {
                console.log('Connection error detected, triggering reconnect...');
                reconnect();
            }

            setEstimatedFee({
                alpha: 'Error',
                tao: 'Error',
                isLoading: false,
            });
            setTxnWeightFee(0);
        }
    };

    // Call fee estimation when relevant parameters change
    useEffect(() => {
        // Skip fee estimation if user hasn't entered an amount yet
        if (inputAmount && parseFloat(inputAmount) > 0) {
            // Small delay to avoid too many API calls during typing
            const timer = setTimeout(() => {
                estimateTransactionFees();
            }, 500);

            return () => clearTimeout(timer);
        } else {
            setEstimatedFee({
                alpha: null,
                tao: null,
                isLoading: false,
            });
            setTxnWeightFee(0);
        }
    }, [
        inputAmount,
        swapDirection,
        sourceSubnetId,
        destinationSubnetId,
        selectedValidator,
        selectedStakedValidator,
        selectedAccount,
    ]);

    // Stable refs for refreshSubnets and lastUpdated to avoid effect re-triggers
    const refreshSubnetsRef = useRef(refreshSubnets);
    refreshSubnetsRef.current = refreshSubnets;
    const lastUpdatedRef = useRef(lastUpdated);
    lastUpdatedRef.current = lastUpdated;

    // Refresh after a successful transaction
    useEffect(() => {
        if (txStatus === 'finalized') {
            // Reset destination validator back to default after each trade
            setSelectedValidator(taoAppValidatorAddress || null);

            // Wait a moment for the transaction to be fully processed
            const timer = setTimeout(() => {
                refreshSubnetsRef.current().catch(error => {
                    console.error('Failed to refresh subnet data:', error);
                });
            }, 2000);

            return () => clearTimeout(timer);
        }
    }, [txStatus, taoAppValidatorAddress]);

    // Refresh data when component mounts
    useEffect(() => {
        // Only refresh if data is older than 30 seconds
        if (
            !lastUpdatedRef.current ||
            new Date().getTime() - lastUpdatedRef.current.getTime() > 30000
        ) {
            refreshSubnetsRef.current().catch(error => {
                console.error('Failed to refresh subnet data on mount:', error);
            });
        }
    }, []);

    // Drop cached impacts when the pair/direction changes: a value computed for the previous
    // pair (often from a stale price) must not show while the new one is still calculating.
    // Deliberately not keyed on live price, which ticks every block and would blank the row.
    const priceImpactPairRef = useRef<string>('');
    useEffect(() => {
        const pair = `${swapDirection}-${sourceSubnetId}-${destinationSubnetId}`;
        if (priceImpactPairRef.current === pair) return;
        priceImpactPairRef.current = pair;
        setPriceImpactCache({});
    }, [swapDirection, sourceSubnetId, destinationSubnetId]);

    // Update price impact cache and auto-slippage using simulation.
    // Depends on live prices: the first calc after switching subnet often runs before
    // useLivePrice resolves, so without these deps a screener-price-based impact can stick
    // until the user edits the amount.
    useEffect(() => {
        let cancelled = false;
        const cacheKey = `${swapDirection}-${sourceSubnetId}-${destinationSubnetId}-${inputAmount}`;
        const destCacheKey = `dest-${sourceSubnetId}-${destinationSubnetId}-${inputAmount}`;

        const updatePriceImpact = async () => {
            const amount = parseFloat(inputAmount) || 0;
            if (amount <= 0 || !api || !isSubtensorApiConnected) return;

            // Wait for live spot price on the alpha side(s) — screener prices can be far enough
            // off to produce absurd impact (e.g. 100%+) that then sticks until input changes.
            const needsLiveSource = sourceSubnetId != null && sourceSubnetId > 0;
            const needsLiveDest = destinationSubnetId != null && destinationSubnetId > 0;
            if (
                (swapDirection === 'taoToAlpha' && needsLiveDest && livePriceDest === null) ||
                (swapDirection === 'alphaToTao' && needsLiveSource && livePriceSource === null) ||
                (swapDirection === 'alphaToAlpha' &&
                    ((needsLiveSource && livePriceSource === null) ||
                        (needsLiveDest && livePriceDest === null)))
            ) {
                return;
            }

            let impactStr = '0.00%';

            try {
                if (swapDirection === 'taoToAlpha') {
                    if (
                        destinationSubnetId == null ||
                        destinationSubnetId < 0 ||
                        destinationSubnetId === 0
                    )
                        return;
                    impactStr = await calculateSubnetPriceImpact(
                        amount,
                        destinationSubnetId,
                        false
                    );
                    if (cancelled) return;
                    setPriceImpactCache(prev => ({ ...prev, [cacheKey]: impactStr }));
                } else if (swapDirection === 'alphaToTao') {
                    if (sourceSubnetId == null || sourceSubnetId < 0 || sourceSubnetId === 0)
                        return;
                    impactStr = await calculateSubnetPriceImpact(amount, sourceSubnetId, true);
                    if (cancelled) return;
                    setPriceImpactCache(prev => ({ ...prev, [cacheKey]: impactStr }));
                } else if (swapDirection === 'alphaToAlpha') {
                    if (
                        sourceSubnetId == null ||
                        sourceSubnetId < 0 ||
                        destinationSubnetId == null ||
                        destinationSubnetId < 0
                    )
                        return;

                    // Calculate source impact (unstaking)
                    const sourceImpactStr = await calculateSubnetPriceImpact(
                        amount,
                        sourceSubnetId,
                        true
                    );
                    if (cancelled) return;
                    setPriceImpactCache(prev => ({ ...prev, [cacheKey]: sourceImpactStr }));

                    // Calculate TAO equivalent and destination impact (simplified: treat as TAO-to-Alpha)
                    const sourcePrice = getLivePrice(sourceSubnetId);
                    if (sourcePrice > 0) {
                        // Simulate unstaking to get actual TAO received (more accurate than price * amount)
                        const taoReceived =
                            (await simSwapAlphaForTao(api, sourceSubnetId, amount * RAO_PER_TAO)) /
                            RAO_PER_TAO;

                        // Calculate destination impact as if staking TAO into destination
                        const destImpactStr = await calculateSubnetPriceImpact(
                            taoReceived,
                            destinationSubnetId,
                            false
                        );
                        if (cancelled) return;
                        setPriceImpactCache(prev => ({
                            ...prev,
                            [destCacheKey]: destImpactStr,
                        }));
                    }
                }
            } catch (error) {
                if (!cancelled) console.error('Error updating price impact:', error);
            }
        };

        const timer = setTimeout(() => {
            updatePriceImpact();
        }, 300); // Debounce to avoid too many API calls

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [
        inputAmount,
        swapDirection,
        sourceSubnetId,
        destinationSubnetId,
        api,
        isSubtensorApiConnected,
        subnetScreenerItems,
        livePriceSource,
        livePriceDest,
    ]);

    const fetchUserStakeInfo = useCallback(async () => {
        if (!selectedAccount?.address || !api || !isSubtensorApiConnected) return;
        try {
            const stake_info = await getStakeInfoForColdkey(api, selectedAccount.address);
            setStakeRows(stake_info.map((stake: any) => ({ ...stake, hotkey: stake.validator })));
            dataStatusActions?.clear('stake info');
        } catch (error) {
            dataStatusActions?.report('stake info', error);
            console.error('Error fetching stake info:', error);
        }
    }, [selectedAccount?.address, api, isSubtensorApiConnected, dataStatusActions]);

    // Load stake info once wallet is connected and API is up
    useEffect(() => {
        fetchUserStakeInfo();
    }, [fetchUserStakeInfo]);

    // Refetch stake after a tx is finalized
    useEffect(() => {
        if (!selectedAccount?.address || !api || !isSubtensorApiConnected) return;
        if (txStatus !== 'finalized') return;

        // MEV Shield needs a bit longer to settle
        const delay = mevShieldToggle ? 12500 : 1500;
        const timer = setTimeout(() => {
            fetchUserStakeInfo();
            void queryClient.invalidateQueries({
                queryKey: [STAKE_AVAILABILITY_QUERY_KEY, selectedAccount.address],
            });
        }, delay);
        return () => clearTimeout(timer);
    }, [
        api,
        isSubtensorApiConnected,
        mevShieldToggle,
        queryClient,
        selectedAccount?.address,
        txStatus,
        fetchUserStakeInfo,
    ]);

    const hasSwapAmount = parseFloat(inputAmount) > 0;

    const swapRemovesAlpha = swapLeavesSubnet(swapDirection, sourceSubnetId, destinationSubnetId);
    // Swapping out of a subnet spends staked alpha, so the stake read must have
    // succeeded. Together with the price checks this gates the swap on real data.
    const stakeInfoUnavailable =
        (dataStatus?.isUnavailable('stake info') ?? false) &&
        sourceSubnetId !== null &&
        sourceSubnetId !== -1;
    const lockedOnSource =
        swapRemovesAlpha && sourceSubnetId !== null
            ? (stakeAvailability?.get(sourceSubnetId)?.locked ?? 0)
            : 0;
    const requiredPriceLoading = sourcePriceLoading || destPriceLoading;
    const requiredDataFailed = stakeInfoUnavailable || sourcePriceFailed || destPriceFailed;
    const requiredDataUnavailable = requiredPriceLoading || requiredDataFailed;
    const exceedsBalance =
        hasSwapAmount && parseFloat(inputAmount) > topBalance && (liteMode || enforceBalanceCheck);

    return (
        <>
            <div
                className={cn(
                    'flex h-full w-full flex-col rounded-md border p-2',
                    liteMode ? 'border-white/10 bg-[#202020] shadow-xl shadow-black/30' : 'bg-card'
                )}
            >
                {/* Transaction alerts container with improved styling */}
                <div className="fixed top-4 right-8 z-50 flex max-w-md flex-col items-end space-y-3">
                    {alerts
                        .filter(alert => alert.isVisible)
                        .map(alert => (
                            <TransactionAlert
                                key={alert.id}
                                type={alert.type}
                                title={alert.title}
                                message={alert.message}
                                isVisible={true}
                                onClose={() => hideAlert(alert.id)}
                            />
                        ))}
                </div>

                <div className="flex-1 overflow-y-auto">
                    <div className="mb-2 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <h3 className="text-lg font-bold">{getOperationTitle()}</h3>
                            {!liteMode && (
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <div className="flex items-center gap-1">
                                                <div
                                                    className={`h-2 w-2 rounded-full ${
                                                        isSubtensorApiConnected &&
                                                        walletStatus === 'connected'
                                                            ? 'animate-pulse bg-green-500'
                                                            : 'animate-pulse bg-red-500'
                                                    }`}
                                                ></div>
                                            </div>
                                        </TooltipTrigger>
                                        <TooltipContent side="right">
                                            <div className="space-y-1 text-xs">
                                                <div className="flex items-center gap-1">
                                                    <div
                                                        className={`h-2 w-2 rounded-full ${isSubtensorApiConnected ? 'bg-green-500' : 'bg-red-500'}`}
                                                    ></div>
                                                    <span>
                                                        {isSubtensorApiConnected
                                                            ? `Connected to ${env('NEXT_PUBLIC_RPC_ENDPOINT') || DEFAULT_RPC_ENDPOINT}`
                                                            : 'Disconnected from API'}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-1">
                                                    <div
                                                        className={`h-2 w-2 rounded-full ${walletStatus === 'connected' ? 'bg-green-500' : 'bg-amber-500'}`}
                                                    ></div>
                                                    <span>
                                                        {walletStatus === 'connected'
                                                            ? 'Wallet connected'
                                                            : 'Wallet connection issue. Please check your "Manage Wallets" page, your extension, or refresh the page'}
                                                    </span>
                                                </div>
                                                {lastChecked && (
                                                    <div className="mt-1 text-[10px] opacity-70">
                                                        Last checked:{' '}
                                                        {lastChecked.toLocaleTimeString()}
                                                    </div>
                                                )}
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            )}
                        </div>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setIsAdvancedMode(!isAdvancedMode)}
                            title={isAdvancedMode ? 'Hide advanced settings' : 'Advanced settings'}
                            className={cn(
                                'h-7 gap-1 border px-1.5 py-0 text-xs has-[>svg]:px-1.5',
                                isAdvancedMode
                                    ? 'border-blue-400 bg-blue-500/20 text-blue-300'
                                    : 'border-border/50 text-muted-foreground'
                            )}
                        >
                            <FiSettings className="size-3.5" />
                            {!liteMode && 'Advanced'}
                        </Button>
                    </div>

                    {/* Swap input/output fields with overlapping toggle */}
                    <div className="@container">
                        {/* From token input */}
                        <div className="relative">
                            <div
                                className={cn(
                                    'border-border rounded-t-lg border border-b-0 p-3 pb-5',
                                    liteMode ? 'bg-transparent' : 'bg-background'
                                )}
                            >
                                <div className="mb-1 flex justify-between">
                                    <span className="text-muted-foreground text-xs">
                                        {sourceSubnetId === -1 ? (
                                            AVAILABLE_TAO_LABEL
                                        ) : sourceSubnetId === 0 ? (
                                            <span className="text-muted-foreground flex items-center gap-1 text-xs">
                                                <SubnetLogo netuid={0} />
                                                Root
                                            </span>
                                        ) : (
                                            <span className="text-muted-foreground flex items-center gap-1 text-xs">
                                                <SubnetLogo netuid={sourceSubnetId!} />
                                                SN{sourceSubnetId}
                                            </span>
                                        )}
                                    </span>
                                    <span
                                        className="text-muted-foreground text-xs"
                                        data-testid="balance-from"
                                    >
                                        Balance:{' '}
                                        <AnimatedValue
                                            value={topBalance}
                                            decimals={6}
                                            symbol={topTokenSymbol}
                                        />
                                        {lockedOnSource > 0 && (
                                            <span> · {formatNumber(lockedOnSource, 4)} locked</span>
                                        )}
                                    </span>
                                </div>
                                <div className="flex items-center">
                                    <Input
                                        type="number"
                                        placeholder="0.0"
                                        value={inputAmount}
                                        onChange={handleInputChange}
                                        min="0.0"
                                        max={
                                            swapDirection === 'alphaToTao' ||
                                            swapDirection === 'alphaToAlpha'
                                                ? topBalance.toString()
                                                : undefined
                                        }
                                        step="any"
                                        className={`border-0 bg-transparent p-0 text-lg font-medium focus-visible:ring-0 focus-visible:ring-offset-0`}
                                    />
                                    <div className="flex items-center gap-2">
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={handleMaxClick}
                                            className="h-6 px-2 text-xs"
                                        >
                                            MAX
                                        </Button>
                                        <TokenSelector
                                            label="From token"
                                            items={sourceLocked ? tokenOptions : freeTokenOptions}
                                            value={sourceSubnetId ?? -1}
                                            onChange={handleSourceTokenChange}
                                            stakedTaoByNetuid={stakedTaoByNetuid}
                                            locked={sourceLocked}
                                        />
                                    </div>
                                </div>

                                {/* Show TAO equivalent for cross-subnet swaps */}
                                {swapDirection === 'alphaToAlpha' && taoEquivalent !== null && (
                                    <div className="text-muted-foreground mt-1 text-xs italic">
                                        ≈{' '}
                                        <>
                                            {taoEquivalent.toFixed(6)} <TaoSymbol />
                                        </>{' '}
                                        equivalent
                                    </div>
                                )}

                                {/* Add validator selection dropdown inside the From input field when source is a subnet */}
                                {(swapDirection === 'alphaToTao' ||
                                    swapDirection === 'alphaToAlpha') &&
                                    isAdvancedMode &&
                                    sourceSubnetId !== -1 && (
                                        <div className="border-border mt-2 border-t pt-2">
                                            <div className="flex items-center justify-between">
                                                <span className="text-muted-foreground mr-2 text-xs">
                                                    Validator
                                                </span>
                                                <div className="flex-1">
                                                    {userStakeInfo.filter(
                                                        s =>
                                                            s.netuid === sourceSubnetId &&
                                                            s.stake > 0
                                                    ).length > 0 ? (
                                                        <Select
                                                            value={
                                                                selectedStakedValidator || undefined
                                                            }
                                                            onValueChange={
                                                                setSelectedStakedValidator
                                                            }
                                                        >
                                                            <SelectTrigger className="border-border h-7 w-full border bg-transparent px-2 text-sm">
                                                                {selectedStakedValidator ? (
                                                                    <div className="flex w-full items-center justify-between">
                                                                        <StakedValidatorName
                                                                            hotkey={
                                                                                selectedStakedValidator
                                                                            }
                                                                            name={
                                                                                userStakeInfo.find(
                                                                                    s =>
                                                                                        s.netuid ===
                                                                                            sourceSubnetId &&
                                                                                        s.hotkey ===
                                                                                            selectedStakedValidator
                                                                                )?.validator_name ??
                                                                                ''
                                                                            }
                                                                            className="mr-2 max-w-[120px]"
                                                                            textClassName="max-w-[120px]"
                                                                        />
                                                                    </div>
                                                                ) : (
                                                                    <span className="text-muted-foreground text-xs">
                                                                        Select a validator
                                                                    </span>
                                                                )}
                                                            </SelectTrigger>
                                                            <SelectContent
                                                                position="popper"
                                                                className="max-h-[180px] w-[calc(100vw-3rem)] max-w-[280px] sm:w-auto"
                                                                align="center"
                                                                side="bottom"
                                                                sideOffset={4}
                                                                avoidCollisions
                                                            >
                                                                <div className="max-h-[180px] overflow-y-auto py-1">
                                                                    {userStakeInfo
                                                                        .filter(
                                                                            s =>
                                                                                s.netuid ===
                                                                                    sourceSubnetId &&
                                                                                s.stake > 0
                                                                        )
                                                                        .map(stakeRecord => (
                                                                            <SelectItem
                                                                                key={
                                                                                    stakeRecord.hotkey
                                                                                }
                                                                                value={
                                                                                    stakeRecord.hotkey
                                                                                }
                                                                                className="border-border border-b px-2 py-2 text-xs last:border-b-0"
                                                                            >
                                                                                <div className="flex flex-col">
                                                                                    <StakedValidatorName
                                                                                        hotkey={
                                                                                            stakeRecord.hotkey
                                                                                        }
                                                                                        name={
                                                                                            stakeRecord.validator_name
                                                                                        }
                                                                                    />
                                                                                    <div className="mt-1 flex justify-between">
                                                                                        <span className="text-muted-foreground font-mono text-xs">
                                                                                            {`${stakeRecord.hotkey.substring(0, 6)}...${stakeRecord.hotkey.substring(stakeRecord.hotkey.length - 6)}`}{' '}
                                                                                            {userStakeInfo
                                                                                                .find(
                                                                                                    s =>
                                                                                                        s.netuid ===
                                                                                                            sourceSubnetId &&
                                                                                                        s.hotkey ===
                                                                                                            stakeRecord.hotkey
                                                                                                )
                                                                                                ?.stake.toFixed(
                                                                                                    4
                                                                                                ) ||
                                                                                                '0'}{' '}
                                                                                            <Ticker
                                                                                                symbol={
                                                                                                    sourceSubnetId ===
                                                                                                        -1 ||
                                                                                                    sourceSubnetId ===
                                                                                                        0
                                                                                                        ? 'T'
                                                                                                        : subnetSymbols.get(
                                                                                                              sourceSubnetId!
                                                                                                          ) ||
                                                                                                          'α'
                                                                                                }
                                                                                            />
                                                                                        </span>
                                                                                    </div>
                                                                                </div>
                                                                            </SelectItem>
                                                                        ))}
                                                                </div>
                                                            </SelectContent>
                                                        </Select>
                                                    ) : (
                                                        <div className="text-muted-foreground border-border bg-background/50 rounded border py-2 text-center text-xs">
                                                            No staked validators found
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    )}
                            </div>

                            {/* Swap direction button - positioned at bottom of From section */}
                            <div className="absolute -bottom-4 left-1/2 z-20 -translate-x-1/2">
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    className="bg-background border-border hover:bg-muted h-8 w-8 rounded-full border p-0 shadow-lg"
                                    onClick={handleSwapDirectionToggle}
                                    id="swap-direction-button"
                                >
                                    <RiArrowUpDownLine
                                        className={cn(
                                            'h-4 w-4 scale-x-[-1] transition-transform duration-200',
                                            swapDirection === 'taoToAlpha' ? 'scale-x-[1]' : ''
                                        )}
                                    />
                                </Button>
                            </div>
                        </div>

                        {/* To token output */}
                        <div
                            className={cn(
                                'border-border rounded-b-lg border border-t-0 p-3 pt-5',
                                liteMode ? 'bg-transparent' : 'bg-background'
                            )}
                        >
                            <div className="mb-1 flex justify-between">
                                <span className="text-muted-foreground text-xs">
                                    {destinationSubnetId === -1 ? (
                                        AVAILABLE_TAO_LABEL
                                    ) : destinationSubnetId === 0 ? (
                                        'Root'
                                    ) : (
                                        <span className="text-muted-foreground flex items-center gap-1 text-xs">
                                            <SubnetLogo netuid={destinationSubnetId!} />
                                            SN{destinationSubnetId}
                                        </span>
                                    )}
                                </span>
                                <span
                                    className="text-muted-foreground text-xs"
                                    data-testid="balance-to"
                                >
                                    Balance:{' '}
                                    <AnimatedValue
                                        value={bottomBalance}
                                        decimals={4}
                                        symbol={bottomTokenSymbol}
                                    />
                                </span>
                            </div>
                            <div className="flex items-center">
                                <Input
                                    type="number"
                                    placeholder="0.0"
                                    value={outputAmount}
                                    onChange={handleOutputChange}
                                    min="0.0"
                                    step="any"
                                    className={`border-0 bg-transparent p-0 text-lg font-medium focus-visible:ring-0 focus-visible:ring-offset-0`}
                                />
                                <TokenSelector
                                    label="To token"
                                    items={destinationLocked ? tokenOptions : freeTokenOptions}
                                    value={destinationSubnetId ?? initialSubnetInfo.netuid}
                                    onChange={handleDestinationTokenChange}
                                    stakedTaoByNetuid={stakedTaoByNetuid}
                                    locked={destinationLocked}
                                />
                            </div>

                            {/* Validator selection for taoToAlpha */}
                            {swapDirection === 'taoToAlpha' &&
                                destinationSubnetId !== null &&
                                destinationSubnetId !== -1 &&
                                isAdvancedMode && (
                                    <ValidatorSelectorModal
                                        validators={validators}
                                        netuid={destinationSubnetId}
                                        selectedValidator={selectedValidator}
                                        onValidatorChange={handleValidatorChange}
                                        isLoading={isApyDataLoading}
                                        userStakes={userStakesMap}
                                    />
                                )}

                            {/* Validator selection for alphaToAlpha destination */}
                            {swapDirection === 'alphaToAlpha' &&
                                destinationSubnetId !== null &&
                                destinationSubnetId !== -1 &&
                                isAdvancedMode && (
                                    <ValidatorSelectorModal
                                        validators={validators}
                                        netuid={destinationSubnetId}
                                        selectedValidator={selectedValidator}
                                        onValidatorChange={handleValidatorChange}
                                        isLoading={isApyDataLoading}
                                        userStakes={userStakesMap}
                                    />
                                )}
                        </div>
                    </div>

                    {/* Advanced options */}
                    {isAdvancedMode && (
                        <div className="bg-muted/30 mb-2 rounded-lg p-2 text-xs">
                            <div className="mb-2 flex items-center justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    Slippage Tolerance
                                    <ClickableInfoTooltip
                                        content={getSlippageTooltip()} // Remove the <p> wrapper
                                        side="left"
                                        icon={
                                            <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                        }
                                    />
                                </span>
                                <div className="flex items-center">
                                    <Input
                                        type="text"
                                        value={slippage}
                                        onChange={handleSlippageChange}
                                        className="bg-background border-border mr-1 h-6 w-12 border px-1 py-0 text-right text-xs"
                                    />
                                    <span>%</span>
                                </div>
                            </div>
                            <div className="mb-2 flex items-center justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    MEV Shield
                                    <ClickableInfoTooltip
                                        content={
                                            'When enabled, your transaction is encrypted and routed through the MEV Shield service, protecting it from front-running and MEV bots.'
                                        }
                                        side="left"
                                        icon={
                                            <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                        }
                                    />
                                </span>
                                <div
                                    className={`relative h-4 w-8 rounded-full transition-colors ${mevShieldToggle ? 'bg-primary' : 'bg-muted-foreground/30'}`}
                                    onClick={() => setMevShieldToggle(!mevShieldToggle)}
                                    role="checkbox"
                                    aria-checked={mevShieldToggle}
                                    tabIndex={0}
                                >
                                    <div
                                        className={`bg-background absolute top-0.5 left-0.5 h-3 w-3 rounded-full transition-transform ${mevShieldToggle ? 'translate-x-4' : ''}`}
                                    />
                                </div>
                            </div>
                            {mevShieldToggle && (
                                <div className="mb-2 flex items-center justify-between">
                                    <span className="text-muted-foreground flex items-center">
                                        Relay Service
                                        <ClickableInfoTooltip
                                            content={`Route your encrypted transaction through our relay service for additional privacy. ${relayFeeCopy(relayConfig)} Only available when MEV Shield is enabled.`}
                                            side="left"
                                            icon={
                                                <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                            }
                                        />
                                    </span>
                                    <div
                                        className={`relative h-4 w-8 rounded-full transition-colors ${relayToggle ? 'bg-primary' : 'bg-muted-foreground/30'} ${canUseRelay ? '' : 'cursor-not-allowed opacity-50'}`}
                                        onClick={() => canUseRelay && setRelayToggle(!relayToggle)}
                                        role="checkbox"
                                        aria-checked={relayToggle}
                                        aria-disabled={!canUseRelay}
                                        tabIndex={canUseRelay ? 0 : -1}
                                    >
                                        <div
                                            className={`bg-background absolute top-0.5 left-0.5 h-3 w-3 rounded-full transition-transform ${relayToggle ? 'translate-x-4' : ''}`}
                                        />
                                    </div>
                                </div>
                            )}
                            <div className="mb-2 flex items-center justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    Allow Partial Stake
                                    <ClickableInfoTooltip
                                        content={
                                            'If enabled, your transaction will complete even if only part of your stake amount can be processed.'
                                        }
                                        side="left"
                                        icon={
                                            <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                        }
                                    />
                                </span>
                                <div
                                    className={`relative h-4 w-8 rounded-full transition-colors ${allowPartialStake ? 'bg-primary' : 'bg-muted-foreground/30'}`}
                                    onClick={() => setAllowPartialStake(!allowPartialStake)}
                                    role="checkbox"
                                    aria-checked={allowPartialStake}
                                    tabIndex={0}
                                >
                                    <div
                                        className={`bg-background absolute top-0.5 left-0.5 h-3 w-3 rounded-full transition-transform ${allowPartialStake ? 'translate-x-4' : ''}`}
                                    />
                                </div>
                            </div>
                            {!liteMode && (
                                <div className="flex items-center justify-between">
                                    <span className="text-muted-foreground flex items-center">
                                        Require Sufficient Balance
                                        <ClickableInfoTooltip
                                            content={
                                                'When enabled, amounts above your available balance are blocked. Turn off to prep a transaction against a future balance (e.g. multisig after a prior unstake).'
                                            }
                                            side="left"
                                            icon={
                                                <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                            }
                                        />
                                    </span>
                                    <div
                                        className={`relative h-4 w-8 rounded-full transition-colors ${enforceBalanceCheck ? 'bg-primary' : 'bg-muted-foreground/30'}`}
                                        onClick={() => setEnforceBalanceCheck(!enforceBalanceCheck)}
                                        role="checkbox"
                                        aria-checked={enforceBalanceCheck}
                                        tabIndex={0}
                                    >
                                        <div
                                            className={`bg-background absolute top-0.5 left-0.5 h-3 w-3 rounded-full transition-transform ${enforceBalanceCheck ? 'translate-x-4' : ''}`}
                                        />
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Swap details — price impact only once a non-zero amount is entered */}
                    {(hasSwapAmount || !liteMode || swapRate) && (
                        <div className="bg-muted/30 mb-2 rounded-lg p-2 text-xs">
                            {swapRate && (
                                <button
                                    type="button"
                                    onClick={() => setIsRateInverted(v => !v)}
                                    title="Click to invert the rate"
                                    className={cn(
                                        'mb-2 flex w-full min-w-0 justify-between gap-2 text-left',
                                        // Alpha→alpha parenthetical is long; stack it under the
                                        // pair rate on mobile. TAO↔SN only adds ($x.xx), so keep one line.
                                        swapRate.basePriceTao !== null
                                            ? 'items-start sm:items-center'
                                            : 'items-center'
                                    )}
                                >
                                    <span className="text-muted-foreground flex shrink-0 items-center gap-1">
                                        Rate
                                        <RiArrowUpDownLine className="h-3 w-3 rotate-90" />
                                    </span>
                                    <span
                                        className={cn(
                                            'min-w-0 text-right',
                                            swapRate.basePriceTao === null && 'whitespace-nowrap'
                                        )}
                                    >
                                        <span
                                            className={cn(
                                                swapRate.basePriceTao !== null
                                                    ? 'block truncate sm:inline'
                                                    : 'inline'
                                            )}
                                        >
                                            1 {swapRate.baseLabel} = {formatRate(swapRate.rate)}{' '}
                                            {swapRate.quoteLabel}
                                        </span>
                                        {(swapRate.basePriceTao !== null ||
                                            swapRate.basePriceUsd !== null) && (
                                            <span
                                                className={cn(
                                                    'text-muted-foreground',
                                                    swapRate.basePriceTao !== null
                                                        ? 'block sm:ml-1 sm:inline'
                                                        : 'ml-1 inline'
                                                )}
                                            >
                                                (
                                                {swapRate.basePriceTao !== null &&
                                                    `${formatRate(swapRate.basePriceTao)} τ`}
                                                {swapRate.basePriceTao !== null &&
                                                    swapRate.basePriceUsd !== null &&
                                                    ' · '}
                                                {swapRate.basePriceUsd !== null &&
                                                    `$${swapRate.basePriceUsd.toFixed(2)}`}
                                                )
                                            </span>
                                        )}
                                    </span>
                                </button>
                            )}

                            {hasSwapAmount && (
                                <>
                                    {/* Price Impact calculation */}
                                    <div className="mb-2 flex justify-between">
                                        <span className="text-muted-foreground flex items-center">
                                            {swapDirection === 'alphaToAlpha'
                                                ? `SN ${sourceSubnetId} Price Impact`
                                                : 'Price Impact'}
                                            <ClickableInfoTooltip
                                                side="top"
                                                contentClassName="max-w-xs"
                                                buttonClassName="ml-1"
                                                icon={
                                                    <FiInfo className="text-muted-foreground h-3 w-3 cursor-help" />
                                                }
                                                content={
                                                    <>
                                                        <p>
                                                            Price impact shows how your transaction
                                                            affects the subnet's price.
                                                        </p>
                                                        <p className="mt-1 text-xs">
                                                            <span className="text-green-500">
                                                                Low impact (&lt;0.5%)
                                                            </span>
                                                            ,
                                                            <span className="ml-1 text-amber-400">
                                                                Medium (0.5-1%)
                                                            </span>
                                                            ,
                                                            <span className="ml-1 text-orange-500">
                                                                High (1-5%)
                                                            </span>
                                                            ,
                                                            <span className="ml-1 text-red-500">
                                                                Very high (&gt;5%)
                                                            </span>
                                                        </p>
                                                    </>
                                                }
                                            />
                                        </span>
                                        <span
                                            className={`${getPriceImpactColor(calculatePriceImpact())}`}
                                        >
                                            {calculatePriceImpact()}
                                        </span>
                                    </div>

                                    {/* Destination subnet price impact for cross-subnet swaps */}
                                    {swapDirection === 'alphaToAlpha' && (
                                        <div className="mb-2 flex justify-between">
                                            <span className="text-muted-foreground flex items-center">
                                                SN {destinationSubnetId} Price Impact
                                                <ClickableInfoTooltip
                                                    side="top"
                                                    contentClassName="max-w-xs"
                                                    buttonClassName="ml-1"
                                                    icon={
                                                        <FiInfo className="text-muted-foreground h-3 w-3 cursor-help" />
                                                    }
                                                    content={
                                                        <>
                                                            <p>
                                                                Price impact on the destination
                                                                subnet when staking. This is
                                                                calculated based on the TAO
                                                                equivalent amount after unstaking
                                                                from the source subnet.
                                                            </p>
                                                        </>
                                                    }
                                                />
                                            </span>
                                            <span
                                                className={`${getPriceImpactColor(calculateDestinationPriceImpact())}`}
                                            >
                                                {calculateDestinationPriceImpact()}
                                            </span>
                                        </div>
                                    )}
                                </>
                            )}

                            {/* Add transaction fee information */}
                            {!liteMode && (
                                <div className="mb-2 flex items-center justify-between">
                                    <span className="text-muted-foreground flex items-center">
                                        Bittensor Fees
                                        {!estimatedFee.isLoading &&
                                            estimatedFee.tao !== 'Error' && (
                                                <ClickableInfoTooltip
                                                    content={
                                                        <div className="flex flex-col gap-2">
                                                            <div>
                                                                <b>
                                                                    {isSameSubnetMove
                                                                        ? 'AMM'
                                                                        : swapDirection ===
                                                                                'alphaToTao' ||
                                                                            (swapDirection ===
                                                                                'alphaToAlpha' &&
                                                                                sourceSubnetId !==
                                                                                    0)
                                                                          ? 'Unstake'
                                                                          : 'Stake'}{' '}
                                                                    Fee:
                                                                </b>{' '}
                                                                {estimatedFee.tao &&
                                                                !estimatedFee.alpha
                                                                    ? `${estimatedFee.tao} TAO`
                                                                    : !estimatedFee.tao &&
                                                                        estimatedFee.alpha
                                                                      ? `${estimatedFee.alpha} ${subnetSymbols.get(sourceSubnetId!) || 'α'}`
                                                                      : estimatedFee.tao &&
                                                                          estimatedFee.alpha
                                                                        ? `${estimatedFee.tao} TAO + ${estimatedFee.alpha} ${subnetSymbols.get(sourceSubnetId!) || 'α'}`
                                                                        : '-'}
                                                                <br />
                                                                <span className="text-muted-foreground">
                                                                    {isSameSubnetMove
                                                                        ? 'Moving stake to another validator on the same subnet does not go through the AMM, so there is no pool fee.'
                                                                        : 'This fee is collected by the AMM pool and may change if the price changes, and the fee is automatically deducted from your stake prior to executing the swap.'}
                                                                </span>
                                                            </div>
                                                            <div>
                                                                <b>Network Fee:</b>{' '}
                                                                {estimatedFee.isLoading
                                                                    ? 'Loading...'
                                                                    : txnWeightFee === 0
                                                                      ? '-'
                                                                      : parseFloat(
                                                                            txnWeightFee.toString()
                                                                        ).toFixed(9) + ' TAO'}
                                                                <br />
                                                                <span className="text-muted-foreground">
                                                                    This fee is paid to the chain
                                                                    for processing the transaction.
                                                                </span>
                                                            </div>

                                                            <div>
                                                                <span className="italic">
                                                                    Neither fee is collected by
                                                                    TAOApp.
                                                                </span>
                                                            </div>
                                                        </div>
                                                    }
                                                    side="top"
                                                    icon={
                                                        <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                                    }
                                                />
                                            )}
                                    </span>
                                    <span>
                                        {estimatedFee.isLoading ? (
                                            <span className="flex items-center">
                                                <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                                Calculating...
                                            </span>
                                        ) : estimatedFee.alpha === 'Error' ? (
                                            'Error calculating fee'
                                        ) : estimatedFee ? (
                                            formatBittensorFeeTotal({
                                                stakeTao: parseFloat(estimatedFee.tao || '0') || 0,
                                                stakeAlpha:
                                                    parseFloat(estimatedFee.alpha || '0') || 0,
                                                networkTao: txnWeightFee,
                                                alphaSymbol: topTokenSymbol,
                                            })
                                        ) : (
                                            '—'
                                        )}
                                    </span>
                                </div>
                            )}

                            {!liteMode && liveSubnetInfo.netuid !== 0 && (
                                <>
                                    {/* Price Changes Row */}
                                    <div className="mb-2">
                                        <div className="mb-1 flex items-center justify-between">
                                            <span className="text-muted-foreground text-xs">
                                                {tokenLabel(liveSubnetInfo.netuid)} % Change
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-3 gap-2">
                                            <div className="flex flex-col items-center justify-between">
                                                <span className="text-muted-foreground text-xs">
                                                    1H
                                                </span>
                                                <span
                                                    className={
                                                        liveSubnetInfo.price_1h_pct_change == null
                                                            ? ''
                                                            : liveSubnetInfo.price_1h_pct_change >=
                                                                0
                                                              ? 'text-green-500'
                                                              : 'text-red-500'
                                                    }
                                                >
                                                    {liveSubnetInfo.price_1h_pct_change == null
                                                        ? '-'
                                                        : `${liveSubnetInfo.price_1h_pct_change >= 0 ? '+' : ''}${liveSubnetInfo.price_1h_pct_change.toFixed(2)}%`}
                                                </span>
                                            </div>
                                            <div className="flex flex-col items-center justify-between">
                                                <span className="text-muted-foreground text-xs">
                                                    24H
                                                </span>
                                                <span
                                                    className={
                                                        liveSubnetInfo.price_1d_pct_change == null
                                                            ? ''
                                                            : liveSubnetInfo.price_1d_pct_change >=
                                                                0
                                                              ? 'text-green-500'
                                                              : 'text-red-500'
                                                    }
                                                >
                                                    {liveSubnetInfo.price_1d_pct_change == null
                                                        ? '-'
                                                        : `${liveSubnetInfo.price_1d_pct_change >= 0 ? '+' : ''}${liveSubnetInfo.price_1d_pct_change.toFixed(2)}%`}
                                                </span>
                                            </div>
                                            <div className="flex flex-col items-center justify-between">
                                                <span className="text-muted-foreground text-xs">
                                                    7D
                                                </span>
                                                <span
                                                    className={
                                                        liveSubnetInfo.price_7d_pct_change == null
                                                            ? ''
                                                            : liveSubnetInfo.price_7d_pct_change >=
                                                                0
                                                              ? 'text-green-500'
                                                              : 'text-red-500'
                                                    }
                                                >
                                                    {liveSubnetInfo.price_7d_pct_change == null
                                                        ? '-'
                                                        : `${liveSubnetInfo.price_7d_pct_change >= 0 ? '+' : ''}${liveSubnetInfo.price_7d_pct_change.toFixed(2)}%`}
                                                </span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Net Volume Row */}
                                    <div className="mb-2">
                                        <div className="mb-1 flex items-center justify-between">
                                            <span className="text-muted-foreground flex items-center text-xs">
                                                {tokenLabel(liveSubnetInfo.netuid)} Net Flow/Volume
                                                <ClickableInfoTooltip
                                                    content={
                                                        <div className="text-xs">
                                                            <p className="mb-1 font-semibold">
                                                                Net Flow or Net Volume
                                                            </p>
                                                            <p>
                                                                The net amount of TAO flowing in or
                                                                out of this subnet. A positive value
                                                                indicates that more TAO has been
                                                                staked into this subnet than
                                                                unstaked out, while a negative value
                                                                indicates the opposite.
                                                            </p>
                                                        </div>
                                                    }
                                                    side="right"
                                                />
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-3 gap-2">
                                            <div className="flex flex-col items-center justify-between">
                                                <span className="text-muted-foreground text-xs">
                                                    1H
                                                </span>
                                                <span
                                                    className={
                                                        liveSubnetInfo.net_volume_tao_1h == null
                                                            ? ''
                                                            : liveSubnetInfo.net_volume_tao_1h >= 0
                                                              ? 'text-green-500'
                                                              : 'text-red-500'
                                                    }
                                                >
                                                    {formatNumber(liveSubnetInfo.net_volume_tao_1h)}{' '}
                                                    <TaoSymbol />
                                                </span>
                                            </div>
                                            <div className="flex flex-col items-center justify-between">
                                                <span className="text-muted-foreground text-xs">
                                                    24H
                                                </span>
                                                <span
                                                    className={
                                                        liveSubnetInfo.net_volume_tao_24h == null
                                                            ? ''
                                                            : liveSubnetInfo.net_volume_tao_24h >= 0
                                                              ? 'text-green-500'
                                                              : 'text-red-500'
                                                    }
                                                >
                                                    {formatNumber(
                                                        liveSubnetInfo.net_volume_tao_24h
                                                    )}{' '}
                                                    <TaoSymbol />
                                                </span>
                                            </div>
                                            <div className="flex flex-col items-center justify-between">
                                                <span className="text-muted-foreground text-xs">
                                                    7D
                                                </span>
                                                <span
                                                    className={
                                                        liveSubnetInfo.net_volume_tao_7d == null
                                                            ? ''
                                                            : liveSubnetInfo.net_volume_tao_7d >= 0
                                                              ? 'text-green-500'
                                                              : 'text-red-500'
                                                    }
                                                >
                                                    {formatNumber(liveSubnetInfo.net_volume_tao_7d)}{' '}
                                                    <TaoSymbol />
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </div>

                {selectedAccount?.proxy && (
                    <div
                        className={`mt-1 text-center text-xs ${signerBalance < txnWeightFee ? 'text-red-400' : 'text-white'}`}
                    >
                        Signing account ({selectedAccount.signer.address.slice(0, 6)}...
                        {selectedAccount.signer.address.slice(-4)}): {signerBalance.toFixed(4)} TAO
                        {signerBalance < txnWeightFee && ' — insufficient for fees'}
                    </div>
                )}

                {requiredDataFailed && (
                    <p className="text-muted-foreground mt-1 text-center text-xs">
                        {USER_DATA_ERROR}
                    </p>
                )}

                {/* Swap button in fixed position at bottom */}
                <div className="mt-1">
                    <Button
                        className={cn(
                            'h-auto w-full py-1 text-sm',
                            liteMode &&
                                'bg-wallet-action text-wallet-action-foreground hover:bg-wallet-action-hover rounded-xl py-3.5 text-base font-semibold disabled:opacity-50'
                        )}
                        disabled={
                            isMounted && selectedAccount
                                ? isLoading ||
                                  requiredDataUnavailable ||
                                  !inputAmount ||
                                  parseFloat(inputAmount) <= 0 ||
                                  exceedsBalance ||
                                  (swapDirection === 'taoToAlpha' && !selectedValidator) ||
                                  ((swapDirection === 'alphaToTao' ||
                                      swapDirection === 'alphaToAlpha') &&
                                      !selectedStakedValidator) ||
                                  (swapDirection === 'alphaToAlpha' && !selectedValidator) ||
                                  txStatus === 'signing' ||
                                  txStatus === 'broadcasting' ||
                                  txStatus === 'inBlock' ||
                                  txStatus === 'mev_signing_original' ||
                                  txStatus === 'mev_encrypting' ||
                                  txStatus === 'mev_signing_encrypted' ||
                                  txStatus === 'relay_preparing' ||
                                  txStatus === 'relay_submitting' ||
                                  txStatus === 'relay_verifying' ||
                                  sourceSubnetId === destinationSubnetId ||
                                  insufficientForNetworkFee
                                : !isMounted
                        }
                        onClick={!isMounted || !selectedAccount ? () => openModal() : handleSwap}
                    >
                        {!isMounted ? (
                            'Connect Wallet'
                        ) : isLoading && txStatus === 'idle' ? (
                            <>
                                <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                Loading
                            </>
                        ) : !selectedAccount ? (
                            'Connect Wallet'
                        ) : requiredPriceLoading ? (
                            <>
                                <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                Loading
                            </>
                        ) : requiredDataFailed ? (
                            USER_DATA_ERROR
                        ) : !inputAmount || parseFloat(inputAmount) <= 0 ? (
                            'Enter Amount'
                        ) : exceedsBalance ? (
                            'Insufficient Balance'
                        ) : insufficientForNetworkFee ? (
                            `Insufficient TAO for fees (${txnWeightFee.toFixed(6)})`
                        ) : liteMode ? (
                            'Swap'
                        ) : swapDirection === 'taoToAlpha' ? (
                            'Stake'
                        ) : swapDirection === 'alphaToTao' ? (
                            'Unstake'
                        ) : (
                            'Swap'
                        )}
                    </Button>
                </div>
            </div>

            {/* Lite: immediate success banner (session-only) */}
            {liteMode && justSucceededTxId && (
                <div className="mt-3 w-full rounded-xl border border-green-500/25 bg-green-500/5 px-3 py-3">
                    <div className="mb-2 flex items-center gap-2 text-sm font-medium text-green-400">
                        <FiCheck className="h-4 w-4 shrink-0" />
                        Transaction successful
                    </div>
                    <div className="flex items-center gap-2">
                        <Link
                            href={`/tx/${justSucceededTxId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-foreground flex min-w-0 flex-1 items-center gap-1.5 font-mono text-xs transition-colors [font-variant-ligatures:none] hover:text-[#c7cffd]"
                        >
                            <span className="truncate">{justSucceededTxId}</span>
                            <FiExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" />
                        </Link>
                        <button
                            type="button"
                            aria-label="Copy extrinsic"
                            className="text-muted-foreground hover:text-foreground shrink-0 rounded p-1.5 transition-colors"
                            onClick={() => {
                                navigator.clipboard.writeText(justSucceededTxId);
                                setCopiedTxId(justSucceededTxId);
                                setTimeout(() => setCopiedTxId(null), 2000);
                            }}
                        >
                            {copiedTxId === justSucceededTxId ? (
                                <FiCheck className="h-3.5 w-3.5 text-green-400" />
                            ) : (
                                <FiCopy className="h-3.5 w-3.5" />
                            )}
                        </button>
                    </div>
                </div>
            )}

            {/* Lite: history from localStorage (shown after refresh; 24h TTL; no session banner) */}
            {liteMode && !justSucceededTxId && recentSuccessfulTxs.length > 0 && (
                <div className="border-border bg-muted/20 mt-3 w-full rounded-xl border px-3 py-3">
                    <div className="text-muted-foreground mb-2 text-xs font-medium">
                        Recent transactions
                    </div>
                    <ul className="max-h-48 space-y-1.5 overflow-y-auto">
                        {recentSuccessfulTxs.map(tx => (
                            <li key={tx.id} className="flex items-center gap-2">
                                <Link
                                    href={`/tx/${tx.id}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-foreground flex min-w-0 flex-1 items-center gap-1.5 font-mono text-xs transition-colors [font-variant-ligatures:none] hover:text-[#c7cffd]"
                                >
                                    <span className="truncate">{tx.id}</span>
                                    <FiExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" />
                                </Link>
                                <button
                                    type="button"
                                    aria-label="Copy extrinsic"
                                    className="text-muted-foreground hover:text-foreground shrink-0 rounded p-1.5 transition-colors"
                                    onClick={() => {
                                        navigator.clipboard.writeText(tx.id);
                                        setCopiedTxId(tx.id);
                                        setTimeout(() => setCopiedTxId(null), 2000);
                                    }}
                                >
                                    {copiedTxId === tx.id ? (
                                        <FiCheck className="h-3.5 w-3.5 text-green-400" />
                                    ) : (
                                        <FiCopy className="h-3.5 w-3.5" />
                                    )}
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </>
    );
}
