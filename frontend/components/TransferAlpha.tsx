'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePlausible } from 'next-plausible';
import posthog from 'posthog-js';
import { env } from '@/lib/env';
import { DEFAULT_RPC_ENDPOINT } from '@/lib/constants';
import { SubnetSwapEvents } from '@/types/analytics';
import { Button } from '@/components/ui/button';
import { Ticker } from '@/components/ui/tao-symbol';
import { Input } from '@/components/ui/input';
import { FiLoader, FiCheck, FiX, FiCopy } from 'react-icons/fi';
import { AddressDisplay } from '@/components/ui/address-display';
import { useWallet } from '@/context/wallet-context';
import { fetchValidatorIdentities } from '@/lib/tao-api-service';
import { useLatestAlphaApy } from '@/hooks/useLatestAlphaApy';
import { SubnetScreenerItem } from '@/types';
import { useSubnetContext, useSubnetLiveRefresh } from '@/context/subnet-context';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
    moveStake,
    transferStake,
    type TransactionStatus,
    getColdkeyBalance,
    batchCrossHotkeysTransfer,
    getStakeInfoForColdkey,
} from '@/lib/subtensor-utils';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { ClickableInfoTooltip } from './ui/clickable-info-tooltip';
import { SubnetLogo } from './ui/subnet-logo';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { ValidatorSelectorModal } from './validators/ValidatorSelectorModal';
import { useFormStateKey } from '@/hooks/useFormStateKey';
import { useOptionalDataStatus, useDataStatusActions } from '@/context/data-status-context';
import { USER_DATA_ERROR } from '@/lib/data-error';
import { formatNumber } from '@/lib/data-utils';
import {
    lockedAlphaCarriedByTransfer,
    STAKE_AVAILABILITY_QUERY_KEY,
    stakeAvailabilityQuery,
} from '@/lib/stake-availability';
import {
    convictionCarried,
    friendlyLockError,
    getTransferConvictionOutcome,
    LOCK_ERROR_MESSAGES,
} from '@/lib/subtensor-locks';

const TRANSFER_CONVICTION_QUERY_KEY = 'transfer-conviction';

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
    '14': {
        error: 'ZeroMaxAmount',
        description: 'The executable amount must be greater than zero.',
    },
    '255': {
        error: 'BadRequest',
        description: 'Unclassified error.',
    },
};

// Function to convert camelCase to human readable format
const camelCaseToHumanReadable = (str: string): string => {
    const result = str
        .replace(/([A-Z])/g, ' $1') // Add space before capital letters
        .toLowerCase(); // Convert to lowercase

    return result.trim().replace(/^./, c => c.toUpperCase());
};

// Function to extract and parse Subtensor custom error code from error message
const parseSubtensorError = (errorMessage: string): string | null => {
    // Remove any leading "transaction failed:" (case-insensitive) and trim whitespace
    errorMessage = errorMessage.replace(/^transaction failed:\s*/i, '').trim();
    const moduleMatch = errorMessage.match(/(?:subtensorModule\.)?([^:]+):\s*(.*)/);
    if (moduleMatch) {
        const [, errorName, description] = moduleMatch;
        // A transfer that carries a conviction lock fails with the lock pallet's
        // errors; their chain docs are not written for a transfer.
        const lockMessage = LOCK_ERROR_MESSAGES[errorName];
        if (lockMessage) return lockMessage;
        const humanReadableError = camelCaseToHumanReadable(errorName);
        return `${humanReadableError}: ${description}`;
    }

    // Check for numeric custom errors (e.g., Custom error: 6)
    const customMatch = errorMessage.match(/Custom error: (\d+)/);
    if (customMatch) {
        const code = customMatch[1];
        const details = SUBTENSOR_ERROR_MESSAGES[code] || {
            error: 'Unknown Error',
            description: 'An unknown error occurred.',
        };
        return `${details.error}: ${details.description}`;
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

export default function TransferAlpha() {
    const { selectedAccount, accounts: walletAccounts, openModal } = useWallet();
    const { subnetScreenerItems } = useSubnetContext();
    useSubnetLiveRefresh();
    const { api, isConnected: isSubtensorApiConnected, reconnect } = useSubtensorApi();
    const dataStatus = useOptionalDataStatus();
    const dataStatusActions = useDataStatusActions();
    const stakeInfoUnavailable = dataStatus?.isUnavailable('stake info') ?? false;
    const queryClient = useQueryClient();
    // Conviction locks per subnet. A failed read leaves data undefined: the
    // transfer still goes through, and the chain enforces the lock itself.
    const { data: stakeAvailability = null } = useQuery(
        stakeAvailabilityQuery(
            api,
            selectedAccount?.address,
            Boolean(api && selectedAccount?.address && isSubtensorApiConnected)
        )
    );

    const plausible = usePlausible<SubnetSwapEvents>();

    // Add audio reference for success sound
    const successAudioRef = useRef<HTMLAudioElement | null>(null);

    // Initialize audio on component mount
    useEffect(() => {
        // Create audio element for success sound
        successAudioRef.current = new Audio('/sounds/success-ding.mp3');

        // Clean up on unmount
        return () => {
            if (successAudioRef.current) {
                successAudioRef.current.pause();
                successAudioRef.current = null;
            }
        };
    }, []);

    const [isLoading, setIsLoading] = useState(false);
    const [isValidatorsLoading, setIsValidatorsLoading] = useState(false);
    const [inputAmount, setInputAmount] = useState<string>('');

    // destination validator
    const [selectedToValidator, setSelectedToValidator] = useState<string | null>(null);
    // source validator
    const [selectedFromValidator, setSelectedFromValidator] = useState<string | null>(null);

    // Update the type of txStatus
    const [txStatus, setTxStatus] = useState<SwapTransactionStatus>('idle');

    // Add new state for source and destination subnet
    const [selectedNetuid, setSelectedNetuid] = useState<number | null>(null);

    // Add state for user's stake info across subnets
    const [userStakeInfo, setUserStakeInfo] = useState<
        {
            netuid: number;
            name: string;
            symbol: string;
            totalStake: number;
            validators: Array<{
                hotkey: string;
                name: string;
                stake: number;
            }>;
        }[]
    >([]);

    const userStakesMap = useMemo(() => {
        if (!selectedAccount?.address) return undefined;
        const netuidStake = userStakeInfo.find(s => s.netuid === selectedNetuid);
        const map = new Map<string, number>();
        if (!netuidStake) return map;

        for (const v of netuidStake.validators) {
            if (v.stake > 0) {
                map.set(v.hotkey, v.stake);
            }
        }
        return map;
    }, [selectedAccount?.address, userStakeInfo, selectedNetuid]);

    // One row per validator. The rate does not depend on the account, so a
    // subnet change reuses a read the swap panel may already have.
    const latestApy = useLatestAlphaApy(
        selectedNetuid != null && selectedNetuid >= 0 ? selectedNetuid : null
    );
    const currentAlphaApyData = useMemo(() => latestApy.data ?? [], [latestApy.data]);
    const isApyDataLoading = latestApy.isLoading;

    const { formStateKey, prevFormStateKey, hasFormStateKeyChanged, shouldApply } = useFormStateKey(
        selectedAccount?.address,
        selectedNetuid,
        'transfer'
    );
    if (hasFormStateKeyChanged) {
        setSelectedFromValidator(null);
        setSelectedToValidator(null);
        setInputAmount('');
        const prevAccount = prevFormStateKey.split(':')[0] ?? '';
        const nextAccount = formStateKey.split(':')[0] ?? '';
        if (prevAccount !== nextAccount) {
            setUserStakeInfo([]);
        }
    }

    // Add these new states after the other useState declarations
    const [apiStatus, setApiStatus] = useState<'connected' | 'disconnected'>('disconnected');
    const [walletStatus, setWalletStatus] = useState<'connected' | 'disconnected'>('disconnected');
    // Signer availability is independent of a known address restored from localStorage.
    // 'checking' avoids flashing a reconnect prompt before the first check completes.
    const [signerStatus, setSignerStatus] = useState<'checking' | 'available' | 'unavailable'>(
        'checking'
    );
    const [lastChecked, setLastChecked] = useState<Date | null>(null);

    // Add new state for showing coldkey input and coldkey value
    const [showColdkeyInput, setShowColdkeyInput] = useState<boolean>(false);
    const [destinationColdkey, setDestinationColdkey] = useState<string>('');

    // Add state for tracking copied hotkeys
    const [copiedHotkey, setCopiedHotkey] = useState<string | null>(null);

    // Add a function to validate the coldkey
    const isValidColdkey = (coldkey: string): boolean => {
        // Check if it's 48 characters, starts with "5", and only contains alphanumeric characters
        return coldkey.length === 48 && coldkey.startsWith('5') && /^[a-zA-Z0-9]+$/.test(coldkey);
    };

    // Add handler for coldkey input change
    const handleColdkeyInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setDestinationColdkey(e.target.value);
    };

    // Add toggle for showing/hiding coldkey input
    const toggleColdkeyInput = () => {
        setShowColdkeyInput(!showColdkeyInput);
        if (showColdkeyInput) {
            setDestinationColdkey(''); // Clear the input when hiding
        }
    };

    // Handler for copying hotkey
    const handleCopyHotkey = async (hotkey: string) => {
        try {
            await navigator.clipboard.writeText(hotkey);
            setCopiedHotkey(hotkey);
            setTimeout(() => setCopiedHotkey(null), 1200);
        } catch (error) {
            console.error('Failed to copy hotkey:', error);
        }
    };

    // Replace single alert with array of alerts
    const [alerts, setAlerts] = useState<TransactionAlert[]>([]);

    const [availableValidators, setAvailableValidators] = useState<
        { hotkey: string; name: string }[]
    >([]);

    useEffect(() => {
        const fetchAndSetValidatorIdentities = async () => {
            try {
                const data = await fetchValidatorIdentities();
                setAvailableValidators(data);
            } catch (error) {
                console.error('Error fetching validator identities:', error);
            }
        };

        fetchAndSetValidatorIdentities();
    }, []);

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

        // Add or update validators from availableValidators in a readable way
        availableValidators.forEach(({ hotkey, name }) => {
            const existsInMap = validatorMap.has(hotkey);

            // If validator already exists, update its name if needed
            if (existsInMap) {
                const existing = validatorMap.get(hotkey);
                if (existing && name && name !== existing.name) {
                    existing.name = name;
                }
                return;
            }

            // Otherwise, add new validator with default APY 0
            validatorMap.set(hotkey, { hotkey, name, apy: 0 });

            // Custom logic for RoundTable21
            if (
                name.includes('RoundTable21') &&
                !hotkey.endsWith(`sn${selectedNetuid}`) &&
                existsInMap
            ) {
                validatorMap.delete(hotkey);
            }
        });

        // Get processed validators
        const result = Array.from(validatorMap.values()).sort((a, b) => {
            const aHasLatentHoldings =
                a.name.includes('Latent Holdings') || a.name.includes('TAO.app');
            const bHasLatentHoldings =
                b.name.includes('Latent Holdings') || b.name.includes('TAO.app');

            if (aHasLatentHoldings && !bHasLatentHoldings) return -1;
            if (!aHasLatentHoldings && bHasLatentHoldings) return 1;

            // If both have or don't have Latent Holdings, check for fallback names
            const aIsFallback = a.name.includes('...');
            const bIsFallback = b.name.includes('...');

            if (aIsFallback && !bIsFallback) return 1;
            if (!aIsFallback && bIsFallback) return -1;

            if (b.apy !== a.apy) {
                return b.apy - a.apy;
            }

            return Math.random() - 0.5;
        });

        return result;
    }, [availableValidators, currentAlphaApyData, selectedNetuid]);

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

    // Select the top validator by default when validators load
    useEffect(() => {
        if (isApyDataLoading) return;
        if (validators.length > 0 && !selectedToValidator) {
            if (selectedNetuid === 0) {
                // For Root subnet (0), try to find "Latent Holdings" validator
                const latentHoldingsValidator = validators.find(v =>
                    v.name.includes('Latent Holdings')
                );
                if (latentHoldingsValidator) {
                    setSelectedToValidator(latentHoldingsValidator.hotkey);
                } else {
                    // Fallback to the first validator if "Latent Holdings" is not found
                    setSelectedToValidator(validators[0].hotkey);
                }
            } else {
                // For other subnets, use the top validator (which should be sorted by APY)
                setSelectedToValidator(validators[0].hotkey);
            }
        }
    }, [validators, selectedToValidator, selectedNetuid, isApyDataLoading]);

    const fetchBalances = async (requestKey = formStateKey) => {
        if (!selectedAccount || !api) return;

        setIsLoading(true);
        try {
            const coldkey = selectedAccount.address;
            const stakeInfo = await getStakeInfoForColdkey(api, coldkey);
            if (!shouldApply(requestKey)) return;
            const processedStakeInfo = processStakeInfo(
                stakeInfo,
                availableValidators,
                subnetScreenerItems
            );
            if (!shouldApply(requestKey)) return;
            setUserStakeInfo(processedStakeInfo);
            dataStatusActions?.clear('stake info');

            const selectedSubnet = processedStakeInfo.find(s => s.netuid === selectedNetuid);
            if (selectedSubnet && selectedSubnet.validators.length > 0 && !selectedFromValidator) {
                setSelectedFromValidator(selectedSubnet.validators[0].hotkey);
            }
        } catch (error) {
            if (shouldApply(requestKey)) dataStatusActions?.report('stake info', error);
            console.error('Error fetching balances:', error);
        } finally {
            if (shouldApply(requestKey)) {
                setIsLoading(false);
            }
        }
    };

    useEffect(() => {
        const requestKey = formStateKey;
        if (selectedAccount) {
            fetchBalances(requestKey);
        }
    }, [
        api,
        selectedAccount,
        selectedFromValidator,
        validators,
        subnetScreenerItems,
        selectedNetuid,
        availableValidators,
        formStateKey,
    ]);

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setInputAmount(e.target.value);
    };

    const handleMaxClick = () => {
        if (selectedFromValidator) {
            const stake = userStakeInfo
                .find(s => s.netuid === selectedNetuid)
                ?.validators.find(v => v.hotkey === selectedFromValidator)?.stake;
            if (stake) {
                setInputAmount(stake.toString());
            }
        }
    };

    const handleValidatorChange = (value: string) => {
        setSelectedToValidator(value);
    };

    const handleStakedValidatorChange = (value: string) => {
        setSelectedFromValidator(value);
        setInputAmount('');
    };

    // Get the currently selected validator's stake for MAX button
    const selectedFromValidatorStake = useMemo(() => {
        if (!selectedFromValidator) return 0;
        const stake = userStakeInfo
            .find(s => s.netuid === selectedNetuid)
            ?.validators.find(v => v.hotkey === selectedFromValidator)?.stake;
        return stake || 0;
    }, [selectedFromValidator, userStakeInfo]);

    // The lock is one floor per coldkey and subnet, not per hotkey. A move
    // between hotkeys on the same subnet never touches it; a transfer to
    // another coldkey carries whatever part of the amount is past the unlocked
    // alpha, and the recipient takes over that lock.
    const subnetAvailability =
        selectedNetuid !== null ? stakeAvailability?.get(selectedNetuid) : undefined;
    const lockedOnSubnet = subnetAvailability?.locked ?? 0;
    const lockedCarriedToColdkey = showColdkeyInput
        ? lockedAlphaCarriedByTransfer(parseFloat(inputAmount), subnetAvailability)
        : 0;

    // Both transfer paths land the stake on selectedToValidator: transferStake
    // keeps the hotkey (from === to), and the batch moves onto it first.
    const transferHotkey = selectedToValidator;
    const convictionLookupReady = Boolean(
        api &&
        selectedAccount?.address &&
        showColdkeyInput &&
        isValidColdkey(destinationColdkey) &&
        selectedNetuid !== null &&
        selectedNetuid > 0 &&
        lockedOnSubnet > 0 &&
        transferHotkey
    );
    // Whether the carried conviction survives. A failed read leaves data
    // undefined and the notice falls back to the rule in words.
    const { data: convictionOutcome = null } = useQuery({
        queryKey: [
            TRANSFER_CONVICTION_QUERY_KEY,
            selectedAccount?.address ?? null,
            destinationColdkey,
            selectedNetuid,
            transferHotkey,
        ] as const,
        queryFn: () =>
            getTransferConvictionOutcome(api!, {
                coldkey: selectedAccount!.address,
                destinationColdkey,
                netuid: selectedNetuid!,
                transferHotkey: transferHotkey!,
            }),
        enabled: convictionLookupReady,
    });
    const convictionCarriedToColdkey = convictionOutcome
        ? convictionCarried(
              convictionOutcome.conviction,
              lockedCarriedToColdkey,
              convictionOutcome.lockedMass
          )
        : 0;

    // Function to show an alert - update to add to array instead of replacing
    const showAlert = (type: 'success' | 'error' | 'warning', title: string, message: string) => {
        // For error alerts, check if we already have the same error message visible
        // This prevents duplicate 'Transaction Failed' alerts
        if (type === 'error') {
            // Check for existing error alerts with same title (Transaction Failed)
            // For cancellation errors, we want to be more aggressive about preventing duplicates
            const isCancellationError =
                message.toLowerCase().includes('cancel') || message === 'Cancelled';

            if (isCancellationError) {
                // For cancellation errors, only show one "Transaction Failed: Cancelled" alert
                // Remove all existing cancellation errors first
                setAlerts(prev =>
                    prev.filter(
                        a =>
                            !(
                                a.type === 'error' &&
                                a.title === title &&
                                (a.message.toLowerCase().includes('cancel') ||
                                    a.message === 'Cancelled')
                            )
                    )
                );
            } else {
                // For other errors, just check for exact duplicates
                const existingErrors = alerts.filter(
                    a =>
                        a.isVisible &&
                        a.type === 'error' &&
                        a.title === title &&
                        a.message === message
                );

                if (existingErrors.length > 0) {
                    // We already have this exact error alert showing, don't add another
                    return;
                }
            }
        }

        const newAlert: TransactionAlert = {
            id: Date.now().toString(), // Unique ID for each alert
            type,
            title,
            message,
            isVisible: true,
        };

        // Add the new alert
        setAlerts(prev => [...prev, newAlert]);

        // Play success sound for successful transactions
        if (type === 'success' && successAudioRef.current) {
            successAudioRef.current.play().catch(err => {
                console.error('Could not play success sound:', err);
            });
        }

        // Auto-hide only success alerts after 20 seconds
        // Waiting/processing alerts will stay visible until the next status update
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
                // Hide any transaction-related alerts
                if (
                    alert.title.includes('Transaction') ||
                    alert.title.includes('Waiting') ||
                    alert.title.includes('Preparing') ||
                    alert.title.includes('Broadcasting')
                ) {
                    return { ...alert, isVisible: false };
                }
                return alert;
            })
        );
    };

    const handleSwap = async () => {
        if (isApyDataLoading || isLoading) {
            showAlert(
                'warning',
                'Please Wait',
                'Please wait for the current subnet data to finish loading'
            );
            return;
        }

        if (!selectedFromValidator) {
            showAlert('warning', 'Validator Required', 'Please select a source validator first');
            return;
        }

        if (!selectedToValidator) {
            showAlert(
                'warning',
                'Validator Required',
                'Please select a destination validator first'
            );
            return;
        }

        const fromBelongsToNetuid = userStakeInfo
            .find(s => s.netuid === selectedNetuid)
            ?.validators.some(v => v.hotkey === selectedFromValidator);
        if (!fromBelongsToNetuid) {
            showAlert(
                'warning',
                'Validator Required',
                'Please select a source validator for the current subnet'
            );
            return;
        }

        if (validators.length > 0 && !validators.some(v => v.hotkey === selectedToValidator)) {
            showAlert(
                'warning',
                'Validator Required',
                'Please select a destination validator for the current subnet'
            );
            return;
        }

        if (!selectedAccount) {
            openModal();
            return;
        }

        if (selectedNetuid === null || selectedNetuid === -1) {
            showAlert('warning', 'Subnet Required', 'Please select a subnet first');
            return;
        }

        setIsLoading(true);
        setTxStatus('signing');

        try {
            const amount = inputAmount;

            // Set up transaction status handler
            const handleTxStatus = (status: SwapTransactionStatus, message?: string) => {
                // Update current status
                setTxStatus(status);

                // Clear existing transaction alerts before showing new ones
                // This ensures only one status is visible at a time
                clearTransactionAlerts();

                // Show appropriate alerts for status updates
                switch (status) {
                    case 'signing':
                        showAlert(
                            'warning',
                            'Waiting to Sign',
                            'Please approve the transaction in your wallet extension'
                        );
                        break;
                    case 'broadcasting':
                        showAlert(
                            'warning',
                            'Transaction Sent',
                            'Confirming in 2 to 12 seconds...'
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
                        showAlert(
                            'success',
                            'Transaction Confirmed',
                            message || 'Your transaction is successful'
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
                    case 'error':
                        showAlert(
                            'error',
                            'Transaction Failed',
                            message
                                ? friendlyLockError(message)
                                : 'There was an error processing your transaction'
                        );
                        break;
                }
            };

            let txHash: string;

            if (!api) {
                throw new Error('API not ready');
            }

            // if same hotkey and changes coldkey and/or netuid, use transferStake
            if (
                selectedFromValidator === selectedToValidator && // same hotkey
                showColdkeyInput && // if moving to another coldkey
                isValidColdkey(destinationColdkey) // if destinationColdkey is valid
            ) {
                txHash = await transferStake(
                    api,
                    destinationColdkey,
                    selectedFromValidator,
                    selectedNetuid.toString(),
                    selectedNetuid.toString(),
                    parseFloat(amount),
                    {
                        account: selectedAccount,
                        allAccounts: walletAccounts,
                        onStatusChange: handleTxStatus,
                    }
                );
            } else if (
                showColdkeyInput &&
                destinationColdkey &&
                isValidColdkey(destinationColdkey)
            ) {
                txHash = await batchCrossHotkeysTransfer(
                    api,
                    destinationColdkey,
                    selectedFromValidator,
                    selectedToValidator,
                    selectedNetuid.toString(),
                    selectedNetuid.toString(),
                    parseFloat(amount),
                    {
                        account: selectedAccount,
                        allAccounts: walletAccounts,
                        onStatusChange: handleTxStatus,
                    }
                );
            } else {
                txHash = await moveStake(
                    api,
                    selectedFromValidator,
                    selectedToValidator,
                    selectedNetuid.toString(),
                    selectedNetuid.toString(),
                    parseFloat(amount),
                    {
                        account: selectedAccount,
                        allAccounts: walletAccounts,
                        onStatusChange: handleTxStatus,
                    }
                );
            }

            plausible('move_stake', {
                props: {
                    subnet_id: selectedNetuid,
                    amount: parseFloat(amount),
                    from_validator_hotkey: selectedFromValidator,
                    to_validator_hotkey: selectedToValidator,
                    price: subnetScreenerItems.find(s => s.netuid === selectedNetuid)?.price || 0,
                },
            });
            posthog.capture('move_stake', {
                subnet_id: selectedNetuid,
                amount: parseFloat(amount),
                from_validator_hotkey: selectedFromValidator,
                to_validator_hotkey: selectedToValidator,
                price: subnetScreenerItems.find(s => s.netuid === selectedNetuid)?.price || 0,
            });

            // Reset inputs after successful transaction
            setInputAmount('');

            if (selectedAccount) {
                const coldkey = selectedAccount.address;
                setTimeout(() => {
                    fetchBalances();
                    void queryClient.invalidateQueries({
                        queryKey: [STAKE_AVAILABILITY_QUERY_KEY, coldkey],
                    });
                    void queryClient.invalidateQueries({
                        queryKey: [TRANSFER_CONVICTION_QUERY_KEY, coldkey],
                    });
                }, 1000);
            }
        } catch (txError: any) {
            setIsLoading(false);

            // Parse the error message for Subtensor custom errors
            const errorMessage = txError.message || '';
            const parsedError = parseSubtensorError(errorMessage);

            // Track transaction failure
            posthog.capture('transaction_failure', {
                transaction_type: 'move_stake',
                subnet_id: selectedNetuid,
                error_message: errorMessage || 'Unknown error',
            });
            plausible('transaction_failure', {
                props: {
                    transaction_type: 'move_stake',
                    subnet_id: selectedNetuid,
                    error_message: errorMessage || 'Unknown error',
                },
            });

            if (parsedError) {
                showAlert('error', 'Transaction Failed', parsedError);
            } else {
                // Default error handling
                showAlert(
                    'error',
                    'Transaction Failed',
                    errorMessage || 'There was an error processing your transaction'
                );
            }
        }
    };

    // Determine which balances to display based on swap direction
    const selectedTokenSymbol = useMemo(() => {
        if (selectedNetuid === null) return '';
        if (selectedNetuid <= 0) return 'T';
        const subnet = userStakeInfo.find(s => s.netuid === selectedNetuid);
        return subnet?.symbol || `α`;
    }, [selectedNetuid, userStakeInfo]);

    // Find the selected validator details for display
    const selectedValidatorDetails = selectedToValidator
        ? validators.find(v => v.hotkey === selectedToValidator)
        : null;

    // Helper function to format APY value safely. Values from /apy/alpha are
    // already percentages (e.g. 6.9 means 6.9%), including sub-1% values.
    const formatApy = (value: number): string => {
        if (typeof value !== 'number' || isNaN(value)) return '0.00%';
        return `${value.toFixed(2)}%`;
    };

    // Helper function to process stake info for the UI
    const processStakeInfo = (
        stakeInfo: Array<{ netuid: number; stake: number; validator: string }>,
        availableValidators: Array<{ hotkey: string; name: string }>,
        subnetScreenerItems: SubnetScreenerItem[]
    ) => {
        // Group by subnet
        const subnetMap = new Map<
            number,
            {
                netuid: number;
                totalStake: number;
                validators: Array<{ hotkey: string; name: string; stake: number }>;
            }
        >();

        stakeInfo.forEach(item => {
            if (item.stake <= 0) return;

            if (!subnetMap.has(item.netuid)) {
                subnetMap.set(item.netuid, {
                    netuid: item.netuid,
                    totalStake: 0,
                    validators: [],
                });
            }

            const subnet = subnetMap.get(item.netuid)!;
            const validatorInfo = availableValidators.find(v => v.hotkey === item.validator);

            subnet.validators.push({
                hotkey: item.validator,
                name:
                    validatorInfo?.name ||
                    `${item.validator.substring(0, 6)}...${item.validator.substring(item.validator.length - 6)}`,
                stake: item.stake,
            });

            subnet.totalStake += item.stake;
        });

        // Convert to array and add subnet details
        return Array.from(subnetMap.values())
            .map(subnet => {
                const subnetInfo =
                    subnet.netuid === 0
                        ? { subnet_name: 'Root', symbol: 'T' }
                        : subnetScreenerItems.find(s => s.netuid === subnet.netuid) || {
                              subnet_name: `Subnet ${subnet.netuid}`,
                              symbol: `α${subnet.netuid}`,
                          };

                return {
                    ...subnet,
                    name: subnetInfo.subnet_name || `Subnet ${subnet.netuid}`,
                    symbol: subnetInfo.symbol || `α${subnet.netuid}`,
                };
            })
            .sort((a, b) => a.netuid - b.netuid);
    };

    // Add handler for source subnet change
    const handleSourceSubnetChange = (value: string) => {
        setSelectedNetuid(parseInt(value));
    };

    // Add effect to update stakedValidators when source subnet changes
    useEffect(() => {
        if (selectedNetuid !== null && selectedNetuid !== -1) {
            const selectedSubnet = userStakeInfo.find(s => s.netuid === selectedNetuid);
            if (selectedSubnet && selectedSubnet.validators.length > 0) {
                // Select the first validator by default if none is selected
                if (!selectedFromValidator) {
                    setSelectedFromValidator(selectedSubnet.validators[0].hotkey);
                }
            }
        }
    }, [selectedNetuid, userStakeInfo, selectedFromValidator]);

    // API status comes from the RPC; wallet/signer status from a live extension instance.
    // A known address restored from localStorage is not proof that signing is possible.
    useEffect(() => {
        const checkWallet = async () => {
            try {
                // Shares getSigner()'s lookup, which never calls enable()/connect() and so
                // cannot trigger "source has not been authorized" on page load.
                const { isSignerAvailable } = await import('@/lib/wallet-utils');
                const hasSigner = await isSignerAvailable(selectedAccount, walletAccounts);
                setWalletStatus(hasSigner ? 'connected' : 'disconnected');
                setSignerStatus(hasSigner ? 'available' : 'unavailable');
            } catch (error) {
                console.error('Wallet signer check failed:', error);
                setWalletStatus('disconnected');
                setSignerStatus('unavailable');
            }
        };

        const checkApi = async () => {
            try {
                const knownAddress = selectedAccount?.address;
                if (!knownAddress || !api) {
                    setApiStatus('disconnected');
                    return;
                }
                const balance = await getColdkeyBalance(api, knownAddress);
                setApiStatus(!isNaN(balance) && balance >= 0 ? 'connected' : 'disconnected');
            } catch (error) {
                console.error('Connection check failed:', error);
                setApiStatus('disconnected');
            }
        };

        const checkConnections = async () => {
            await Promise.all([checkWallet(), checkApi()]);
            setLastChecked(new Date());
        };

        checkConnections();
        const intervalId = setInterval(checkConnections, 60000);
        return () => clearInterval(intervalId);
    }, [selectedAccount, api, walletAccounts]);

    // Submission requires a verified signer; a reconnect prompt stays clickable
    const isCheckingSigner = !!selectedAccount && signerStatus === 'checking';
    const canSignTransfer = !!selectedAccount && signerStatus === 'available';
    const needsReconnect = !!selectedAccount && signerStatus === 'unavailable';

    return (
        <>
            <div className="bg-card flex h-full w-full flex-col rounded-md border p-2">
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
                    <div className="mb-4 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <div className="flex flex-col gap-1">
                                <div className="flex items-center gap-2">
                                    <h3 className="text-lg font-bold">
                                        {selectedAccount
                                            ? `Transfer Alpha From ${selectedAccount.address.substring(0, 4)}...${selectedAccount.address.substring(selectedAccount.address.length - 4)}`
                                            : 'Transfer Alpha'}
                                    </h3>
                                    <TooltipProvider delayDuration={0}>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <div className="flex items-center gap-1">
                                                    <div
                                                        className={`h-2 w-2 rounded-full ${
                                                            apiStatus === 'connected' &&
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
                                                            className={`h-2 w-2 rounded-full ${apiStatus === 'connected' ? 'bg-green-500' : 'bg-red-500'}`}
                                                        ></div>
                                                        <span>
                                                            {apiStatus === 'connected'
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
                                                        <div className="mt-1 text-xs opacity-70">
                                                            Last checked:{' '}
                                                            {lastChecked.toLocaleTimeString()}
                                                        </div>
                                                    )}
                                                </div>
                                            </TooltipContent>
                                        </Tooltip>
                                    </TooltipProvider>
                                </div>
                                <span className="text-muted-foreground text-xs">
                                    Move your tokens between validators and/or coldkeys
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Subnet Selection */}
                    <div className="space-y-4">
                        <div className="bg-background border-border rounded-lg border p-4">
                            <div className="mb-2 flex items-center justify-between">
                                <span className="text-sm font-medium">Subnet:</span>
                                {selectedNetuid !== null && (
                                    <span className="text-muted-foreground text-xs">
                                        <span className="hidden md:inline">
                                            Total SN{selectedNetuid} Balance:{' '}
                                        </span>
                                        <span className="md:hidden">Total Balance: </span>
                                        <AnimatedValue
                                            value={
                                                userStakeInfo.find(s => s.netuid === selectedNetuid)
                                                    ?.totalStake || 0
                                            }
                                            decimals={2}
                                            symbol={
                                                selectedNetuid === -1 || selectedNetuid === 0
                                                    ? 'T'
                                                    : userStakeInfo.find(
                                                          s => s.netuid === selectedNetuid
                                                      )?.symbol || 'α'
                                            }
                                        />
                                    </span>
                                )}
                            </div>
                            <div className="flex items-center gap-2">
                                <div className="flex-1">
                                    {userStakeInfo.length > 0 ? (
                                        <Select
                                            value={selectedNetuid?.toString() ?? ''}
                                            onValueChange={handleSourceSubnetChange}
                                        >
                                            <SelectTrigger className="border-border bg-background h-10 w-full border text-sm">
                                                {selectedNetuid !== null ? (
                                                    <div className="flex w-full items-center justify-between">
                                                        <span className="mr-2 flex items-center truncate font-medium">
                                                            <SubnetLogo
                                                                netuid={selectedNetuid}
                                                                className="mr-2"
                                                            />
                                                            {selectedNetuid === -1
                                                                ? 'Balance'
                                                                : userStakeInfo.find(
                                                                      s =>
                                                                          s.netuid ===
                                                                          selectedNetuid
                                                                  )?.name ||
                                                                  `Subnet ${selectedNetuid}`}
                                                        </span>
                                                    </div>
                                                ) : (
                                                    <span className="text-muted-foreground">
                                                        Please select a subnet first
                                                    </span>
                                                )}
                                            </SelectTrigger>
                                            <SelectContent
                                                className="max-h-[220px] w-[calc(100vw-3rem)] sm:w-auto"
                                                align="center"
                                                side="bottom"
                                                sideOffset={4}
                                                avoidCollisions
                                            >
                                                <div className="max-h-[220px] overflow-y-auto py-1">
                                                    {userStakeInfo.map(subnet => (
                                                        <SelectItem
                                                            key={subnet.netuid}
                                                            value={subnet.netuid.toString()}
                                                            className="border-border hover:bg-accent/50 focus:bg-accent/70 border-b px-3 py-3 text-sm transition-colors last:border-b-0"
                                                        >
                                                            <div className="flex w-full items-center justify-between">
                                                                <span className="flex items-center truncate font-medium">
                                                                    <SubnetLogo
                                                                        netuid={subnet.netuid}
                                                                        className="mr-3 flex-shrink-0"
                                                                    />
                                                                    {subnet.netuid === -1
                                                                        ? 'TAO Balance'
                                                                        : `SN ${subnet.netuid} - ${subnet.name}`}
                                                                </span>
                                                                <span className="text-muted-foreground ml-3 text-sm whitespace-nowrap">
                                                                    {subnet.totalStake.toFixed(4)}{' '}
                                                                    <Ticker
                                                                        symbol={subnet.symbol}
                                                                    />
                                                                </span>
                                                            </div>
                                                        </SelectItem>
                                                    ))}
                                                </div>
                                            </SelectContent>
                                        </Select>
                                    ) : (
                                        <div className="text-muted-foreground border-border bg-background/50 rounded border py-3 text-center text-sm">
                                            {stakeInfoUnavailable
                                                ? USER_DATA_ERROR
                                                : 'No subnets found'}
                                        </div>
                                    )}
                                </div>
                                {selectedNetuid !== null && selectedNetuid !== -1 && (
                                    <TooltipProvider delayDuration={0}>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Button
                                                    type="button"
                                                    variant={
                                                        showColdkeyInput ? 'outline' : 'default'
                                                    }
                                                    className="h-10 border-white px-3 whitespace-nowrap"
                                                    onClick={toggleColdkeyInput}
                                                >
                                                    {showColdkeyInput
                                                        ? 'Same Coldkey?'
                                                        : 'Move to another coldkey?'}
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent side="top" align="center">
                                                <span className="text-xs">
                                                    {showColdkeyInput
                                                        ? 'Click here if you want to transfer to the same coldkey.'
                                                        : 'By default, tokens transfer to the same coldkey on a different validator. Click to transfer to a different coldkey.'}
                                                </span>
                                            </TooltipContent>
                                        </Tooltip>
                                    </TooltipProvider>
                                )}
                            </div>
                        </div>

                        {/* Destination Coldkey Input - Only show when toggle is on */}
                        {showColdkeyInput && selectedNetuid !== null && selectedNetuid !== -1 && (
                            <div className="bg-background border-border rounded-lg border p-4">
                                <div className="mb-2 flex items-center justify-between">
                                    <div className="flex items-center gap-1">
                                        <span className="text-sm font-medium">
                                            Destination Coldkey:
                                        </span>
                                        <ClickableInfoTooltip
                                            content={
                                                <span className="text-muted-foreground text-xs">
                                                    Enter the coldkey address where you want to move
                                                    the stake to. If you want to move the stake to
                                                    the same coldkey, click "Same Coldkey?"
                                                </span>
                                            }
                                            iconSize={12}
                                        />
                                    </div>
                                </div>
                                <div className="relative">
                                    <Input
                                        type="text"
                                        placeholder="Enter address (5...)"
                                        value={destinationColdkey}
                                        onChange={handleColdkeyInputChange}
                                        className="h-10 w-full border bg-transparent pr-10 text-sm"
                                    />
                                    {destinationColdkey && (
                                        <div className="absolute top-1/2 right-3 -translate-y-1/2 transform">
                                            {isValidColdkey(destinationColdkey) ? (
                                                <FiCheck className="size-icon-lg text-up" />
                                            ) : (
                                                <FiX className="size-icon-lg text-down" />
                                            )}
                                        </div>
                                    )}
                                </div>
                                {lockedOnSubnet > 0 && (
                                    <p
                                        className="text-muted-foreground mt-2 text-xs"
                                        data-testid="transfer-lock-notice"
                                    >
                                        {lockedCarriedToColdkey > 0 ? (
                                            <>
                                                This transfer carries{' '}
                                                <span className="text-foreground font-medium">
                                                    {formatNumber(lockedCarriedToColdkey, 4)}{' '}
                                                    {selectedTokenSymbol}
                                                </span>{' '}
                                                of your locked alpha to the destination
                                                coldkey.{' '}
                                            </>
                                        ) : (
                                            <>
                                                You have {formatNumber(lockedOnSubnet, 4)}{' '}
                                                {selectedTokenSymbol} locked on this subnet. Any
                                                amount past your unlocked alpha carries the lock to
                                                the destination coldkey.{' '}
                                            </>
                                        )}
                                        The lock moves with it: the recipient must accept locked
                                        alpha, and the transfer fails if they already hold a lock on
                                        another hotkey here.{' '}
                                        {lockedCarriedToColdkey > 0 &&
                                        convictionOutcome?.recipientLockHotkey &&
                                        convictionOutcome.recipientLockHotkey !== transferHotkey ? (
                                            <span
                                                className="text-red-500"
                                                data-testid="transfer-lock-hotkey-mismatch"
                                            >
                                                This transfer will fail: the destination coldkey
                                                already holds a lock on{' '}
                                                <AddressDisplay
                                                    address={convictionOutcome.recipientLockHotkey}
                                                    variant="hotkey"
                                                    head={6}
                                                    tail={6}
                                                    tag="inline"
                                                    textClassName="text-xs"
                                                />
                                                . Choose that validator as the destination, or
                                                transfer no more than your unlocked alpha.
                                            </span>
                                        ) : lockedCarriedToColdkey > 0 && convictionOutcome ? (
                                            convictionOutcome.survives ? (
                                                <span data-testid="transfer-conviction-kept">
                                                    Its conviction (
                                                    {formatNumber(convictionCarriedToColdkey, 4)}{' '}
                                                    {selectedTokenSymbol}) moves with it: the lock
                                                    lands on{' '}
                                                    <AddressDisplay
                                                        address={convictionOutcome.landingHotkey}
                                                        variant="hotkey"
                                                        head={6}
                                                        tail={6}
                                                        tag="inline"
                                                        textClassName="text-xs"
                                                    />
                                                    , owned by the same coldkey as your lock&apos;s
                                                    hotkey.
                                                </span>
                                            ) : (
                                                <span
                                                    className="text-amber-500"
                                                    data-testid="transfer-conviction-forfeited"
                                                >
                                                    Its conviction (
                                                    {formatNumber(convictionCarriedToColdkey, 4)}{' '}
                                                    {selectedTokenSymbol}) is forfeited: the lock
                                                    lands on{' '}
                                                    <AddressDisplay
                                                        address={convictionOutcome.landingHotkey}
                                                        variant="hotkey"
                                                        head={6}
                                                        tail={6}
                                                        tag="inline"
                                                        textClassName="text-xs"
                                                    />
                                                    , which a different coldkey owns than your
                                                    lock&apos;s hotkey{' '}
                                                    <AddressDisplay
                                                        address={convictionOutcome.lockHotkey}
                                                        variant="hotkey"
                                                        head={6}
                                                        tail={6}
                                                        tag="inline"
                                                        textClassName="text-xs"
                                                    />
                                                    .
                                                </span>
                                            )
                                        ) : (
                                            <>
                                                Conviction moves only when the hotkey the lock lands
                                                on has the same owner as your lock&apos;s hotkey;
                                                otherwise it is forfeited.
                                            </>
                                        )}
                                    </p>
                                )}
                            </div>
                        )}

                        {/* From Validator Selection */}
                        {selectedNetuid !== null && selectedNetuid !== -1 && (
                            <div className="bg-background border-border rounded-lg border p-4">
                                <div className="mb-2 flex items-center justify-between">
                                    <div className="flex items-center gap-1">
                                        <span className="text-sm font-medium">From Validator:</span>
                                        <ClickableInfoTooltip
                                            content={
                                                <span className="text-muted-foreground text-xs">
                                                    Select the validator you want to transfer from
                                                </span>
                                            }
                                            iconSize={12}
                                        />
                                    </div>
                                    {selectedFromValidator && (
                                        <span className="text-muted-foreground text-xs">
                                            <span className="hidden md:inline">
                                                Validator SN{selectedNetuid} Balance:{' '}
                                            </span>
                                            <span className="md:hidden">Vali. Balance: </span>
                                            <AnimatedValue
                                                value={selectedFromValidatorStake}
                                                decimals={2}
                                                symbol={
                                                    selectedNetuid === 0
                                                        ? 'T'
                                                        : userStakeInfo.find(
                                                              s => s.netuid === selectedNetuid
                                                          )?.symbol || 'α'
                                                }
                                            />
                                        </span>
                                    )}
                                </div>
                                {userStakeInfo.find(s => s.netuid === selectedNetuid)?.validators
                                    .length ? (
                                    <ValidatorSelectorModal
                                        validators={validators}
                                        netuid={selectedNetuid ?? 0}
                                        selectedValidator={selectedFromValidator}
                                        onValidatorChange={handleStakedValidatorChange}
                                        isLoading={isApyDataLoading}
                                        userStakes={userStakesMap}
                                        sortBy="myStake"
                                    />
                                ) : (
                                    <div className="text-muted-foreground border-border bg-background/50 rounded border py-3 text-center text-sm">
                                        No staked validators found
                                    </div>
                                )}
                                {/* From Validator Hotkey Display */}
                                {selectedFromValidator && (
                                    <div className="mt-2 flex items-center gap-2">
                                        <span className="text-muted-foreground text-xs">
                                            Hotkey:
                                        </span>
                                        <AddressDisplay
                                            address={selectedFromValidator}
                                            variant="hotkey"
                                            head={6}
                                            tail={6}
                                            tag="inline"
                                            textClassName="text-xs"
                                        />
                                        <button
                                            onClick={() => handleCopyHotkey(selectedFromValidator)}
                                            className="text-muted-foreground hover:text-primary rounded p-1 transition-colors"
                                            title="Copy hotkey"
                                        >
                                            {copiedHotkey === selectedFromValidator ? (
                                                <FiCheck className="h-3.5 w-3.5 text-green-500" />
                                            ) : (
                                                <FiCopy className="h-3.5 w-3.5" />
                                            )}
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* To Validator Selection */}
                        {selectedNetuid !== null && selectedNetuid !== -1 && (
                            <div className="bg-background border-border rounded-lg border p-4">
                                <div className="mb-2 flex items-center justify-between">
                                    <div className="flex items-center gap-1">
                                        <span className="text-sm font-medium">To Validator:</span>
                                        <ClickableInfoTooltip
                                            content={
                                                <span className="text-muted-foreground text-xs">
                                                    Select the validator you want to transfer to
                                                </span>
                                            }
                                            iconSize={12}
                                        />
                                    </div>
                                </div>
                                {isApyDataLoading ? (
                                    <div className="text-muted-foreground border-border bg-background/50 flex items-center justify-center rounded border py-3 text-sm">
                                        <FiLoader className="size-icon-sm mr-2 animate-spin" />
                                        Loading validators...
                                    </div>
                                ) : validators.length === 0 ? (
                                    <div className="text-muted-foreground border-border bg-background/50 rounded border py-3 text-center text-sm">
                                        No validators available
                                    </div>
                                ) : (
                                    <ValidatorSelectorModal
                                        validators={validators}
                                        netuid={selectedNetuid ?? 0}
                                        selectedValidator={selectedToValidator}
                                        onValidatorChange={handleValidatorChange}
                                        isLoading={isApyDataLoading}
                                        userStakes={userStakesMap}
                                        sortBy="myStake"
                                    />
                                )}
                                {/* To Validator Hotkey Display */}
                                {selectedToValidator && (
                                    <div className="mt-2 flex items-center gap-2">
                                        <span className="text-muted-foreground text-xs">
                                            Hotkey:
                                        </span>
                                        <AddressDisplay
                                            address={selectedToValidator}
                                            variant="hotkey"
                                            head={6}
                                            tail={6}
                                            tag="inline"
                                            textClassName="text-xs"
                                        />
                                        <button
                                            onClick={() => handleCopyHotkey(selectedToValidator)}
                                            className="text-muted-foreground hover:text-primary rounded p-1 transition-colors"
                                            title="Copy hotkey"
                                        >
                                            {copiedHotkey === selectedToValidator ? (
                                                <FiCheck className="h-3.5 w-3.5 text-green-500" />
                                            ) : (
                                                <FiCopy className="h-3.5 w-3.5" />
                                            )}
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Amount Input */}
                        {selectedNetuid !== null &&
                            selectedNetuid !== -1 &&
                            selectedFromValidator && (
                                <div className="bg-background border-border rounded-lg border p-4">
                                    <div className="mb-2 flex items-center justify-between">
                                        <span className="text-sm font-medium">Amount</span>
                                        <span
                                            className="text-muted-foreground text-xs"
                                            data-testid="transfer-available"
                                        >
                                            Available:{' '}
                                            <AnimatedValue
                                                value={selectedFromValidatorStake}
                                                decimals={4}
                                                symbol={
                                                    selectedNetuid === 0
                                                        ? 'T'
                                                        : userStakeInfo.find(
                                                              s => s.netuid === selectedNetuid
                                                          )?.symbol || 'α'
                                                }
                                            />
                                            {lockedOnSubnet > 0 && (
                                                <span>
                                                    {' '}
                                                    · {formatNumber(lockedOnSubnet, 4)} locked on SN
                                                    {selectedNetuid}
                                                </span>
                                            )}
                                        </span>
                                    </div>
                                    <div className="flex w-full items-center">
                                        <Input
                                            type="number"
                                            placeholder="0.0"
                                            value={inputAmount}
                                            onChange={handleInputChange}
                                            min="0.0"
                                            max={selectedFromValidatorStake.toString()}
                                            step="any"
                                            className="h-10 flex-1 border bg-transparent text-lg"
                                        />
                                        <div className="ml-2 flex items-center gap-2">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={handleMaxClick}
                                                className="h-10 px-3"
                                            >
                                                MAX
                                            </Button>
                                            <div className="bg-foreground text-background flex h-10 items-center justify-center rounded px-3 font-medium">
                                                <Ticker symbol={selectedTokenSymbol} />
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                    </div>
                </div>

                {stakeInfoUnavailable && (
                    <p className="text-muted-foreground mt-2 text-center text-xs">
                        {USER_DATA_ERROR}
                    </p>
                )}

                {/* Transfer button in fixed position at bottom */}
                <div className="mt-4">
                    <Button
                        className="h-auto w-full py-2 text-base"
                        disabled={
                            isCheckingSigner ||
                            stakeInfoUnavailable ||
                            (canSignTransfer &&
                                (isLoading ||
                                    isApyDataLoading ||
                                    selectedNetuid === null ||
                                    !inputAmount ||
                                    parseFloat(inputAmount) <= 0 ||
                                    (selectedNetuid !== -1 && !selectedToValidator) ||
                                    (selectedNetuid !== -1 && !selectedFromValidator) ||
                                    txStatus === 'signing' ||
                                    txStatus === 'broadcasting' ||
                                    txStatus === 'inBlock' ||
                                    (selectedToValidator === selectedFromValidator &&
                                        !showColdkeyInput) ||
                                    (selectedToValidator === selectedFromValidator &&
                                        destinationColdkey == selectedAccount?.address) ||
                                    (showColdkeyInput && !isValidColdkey(destinationColdkey))))
                        }
                        onClick={canSignTransfer ? handleSwap : () => openModal()}
                    >
                        {(isLoading && txStatus === 'idle') || isApyDataLoading ? (
                            <>
                                <FiLoader className="size-icon-md mr-2 animate-spin" />
                                Loading
                            </>
                        ) : !selectedAccount ? (
                            'Connect Wallet'
                        ) : stakeInfoUnavailable ? (
                            USER_DATA_ERROR
                        ) : isCheckingSigner ? (
                            'Checking Wallet'
                        ) : needsReconnect ? (
                            'Reconnect Wallet'
                        ) : selectedNetuid === null ? (
                            'Select Subnet'
                        ) : !selectedFromValidator ? (
                            'Select From Validator'
                        ) : !selectedToValidator ? (
                            'Select To Validator'
                        ) : destinationColdkey == selectedAccount.address &&
                          selectedToValidator === selectedFromValidator ? (
                            'Cannot Transfer to Same Coldkey and Same Validator'
                        ) : selectedToValidator === selectedFromValidator && !showColdkeyInput ? (
                            'Cannot Transfer to Same Validator'
                        ) : !inputAmount || parseFloat(inputAmount) <= 0 ? (
                            'Enter Amount'
                        ) : showColdkeyInput && !isValidColdkey(destinationColdkey) ? (
                            'Enter Valid Destination Coldkey'
                        ) : (
                            'Transfer'
                        )}
                    </Button>
                </div>
            </div>
        </>
    );
}
