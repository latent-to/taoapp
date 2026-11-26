'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { TaoSymbol } from '@/components/ui/tao-symbol';
import { Input } from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { AllocationPosition, ChartDataPoint, SubnetScreenerItem } from '@/types';
import {
    FiInfo,
    FiLoader,
    FiLock,
    FiSettings,
    FiCheckCircle,
    FiAlertTriangle,
} from 'react-icons/fi';
import { useWallet } from '@/context/wallet-context';
import { useSubstrateBalance } from '@/hooks/subtensor/useSubstrateBalance';
import { getColdkeyBalance, getSubnetLiquidityPositions } from '@/lib/subtensor-utils';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
    fetchColdkeyPortfolioAllocation,
    retrieveProxyAccount,
    createTWAPOrder,
} from '@/lib/tao-api-service';
import { useLatestAlphaApy } from '@/hooks/useLatestAlphaApy';
import {
    getEstimatedStakeFee,
    getProxyStakeTxnWeightFee,
    raoToTao,
    revokeProxy,
    checkProxyExists,
    checkChildKeys,
    fundProxyAccountAndRevenueAccount,
    useTaoappValidatorAddress,
} from '@/lib/subtensor-utils';
import type { ProxySigningResult } from '@/types';
import { ensureWalletAuthenticated, isWalletAuthenticated } from '@/lib/wallet-auth';
import ProxyAuth from './ProxyAuth';
import { AddressDisplay } from '@/components/ui/address-display';
import { CopyButton } from './CopyButton';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { usePlausible } from 'next-plausible';
import posthog from 'posthog-js';
import { SubnetSwapEvents } from '@/types/analytics';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useFormStateKey } from '@/hooks/useFormStateKey';
import { AVAILABLE_TAO_LABEL } from '@/lib/constants';
import { pickTopApyValidator } from '@/lib/validator-utils';

interface SubnetTWAPProps {
    subnetInfo: SubnetScreenerItem;
    initialAlphaApyData: ChartDataPoint[];
    // False while the tab is open but hidden. The panel stays mounted, so its
    // timers have to skip those ticks themselves.
    active?: boolean;
}

interface SubnetValidator {
    hotkey: string;
    name: string;
    stake: number;
    apy: number;
}

export default function SubnetTWAP({
    subnetInfo,
    initialAlphaApyData,
    active = true,
}: SubnetTWAPProps) {
    const { selectedAccount, accounts: walletAccounts, openModal } = useWallet();
    const { api, isConnected: isSubtensorApiConnected, reconnect } = useSubtensorApi();
    const { data: taoAppValidatorAddress } = useTaoappValidatorAddress();
    const signerAddress = selectedAccount?.proxy ? selectedAccount.signer.address : '';
    const { data: signerSubstrateBalance } = useSubstrateBalance(signerAddress, active ? 5000 : 0);
    const signerBalance = signerSubstrateBalance ?? 0;

    const [availableBalance, setAvailableBalance] = useState<number>(0);
    const [isBalanceLoading, setIsBalanceLoading] = useState<boolean>(false);
    const loadedBalanceKeyRef = useRef<string | null>(null);
    const [selectedValidator, setSelectedValidator] = useState<SubnetValidator | null>(null);
    const [topAvailableValidator, setTopAvailableValidator] = useState<SubnetValidator | null>(
        null
    );
    const [isValidatorLoading, setIsValidatorLoading] = useState<boolean>(false);

    // TWAP Proxy Authorization State
    const [proxyAuthStatus, setProxyAuthStatus] = useState<'idle' | 'checking' | 'authorized'>(
        'idle'
    );
    const [proxyAuthData, setProxyAuthData] = useState<ProxySigningResult | null>(null);
    const [existingProxyAddress, setExistingProxyAddress] = useState<string | null>(null);
    const [hideProxyEnabled, setHideProxyEnabled] = useState<boolean>(true);

    const [totalQuantity, setTotalQuantity] = useState<string>('');
    const [rawTotalQuantity, setRawTotalQuantity] = useState<string>('');
    const [sliderValue, setSliderValue] = useState<number>(0); // 0-100 percentage
    const [totalMinutes, setTotalMinutes] = useState<number>(60); // default 1h
    const [frequency, setFrequency] = useState<string>('5m');
    const [qtyPerSubOrder, setQtyPerSubOrder] = useState<string>('--');

    const [orderType, setOrderType] = useState<'buy' | 'sell'>('buy');
    const [stakeSource, setStakeSource] = useState<'free' | 'root'>('free');
    const [popoverOpen, setPopoverOpen] = useState(false);
    const popoverTimeout = useRef<NodeJS.Timeout | null>(null);

    const [priceImpact, setPriceImpact] = useState<number>(0);

    // Add new state for fee estimation
    const [stakeFee, setStakeFee] = useState<{
        total: string | null;
        isLoading: boolean;
    }>({
        total: null,
        isLoading: false,
    });
    const [txnWeightFee, setTxnWeightFee] = useState<number>(0);
    const [totalFee, setTotalFee] = useState<number>(0);
    const [serviceFee, setServiceFee] = useState<number>(0);

    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [unstakeFromValidator, setUnstakeFromValidator] = useState<'all' | 'single'>('all');

    const [subnetValidators, setSubnetValidators] = useState<SubnetValidator[]>([]);

    const { formStateKey, hasFormStateKeyChanged, shouldApply } = useFormStateKey(
        selectedAccount?.address,
        subnetInfo.netuid,
        orderType
    );
    if (hasFormStateKeyChanged) {
        loadedBalanceKeyRef.current = null;
        setSelectedValidator(null);
        setTopAvailableValidator(null);
        setSubnetValidators([]);
        setAvailableBalance(0);
        setIsValidatorLoading(true);
        setIsBalanceLoading(true);
        setTotalQuantity('');
        setRawTotalQuantity('');
        setSliderValue(0);
    }

    // Form submission state
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [alert, setAlert] = useState<{
        type: 'success' | 'error' | 'warning';
        title: string;
        message: string;
        isVisible: boolean;
    }>({
        type: 'success',
        title: '',
        message: '',
        isVisible: false,
    });

    const plausible = usePlausible<SubnetSwapEvents>();

    // Quick select time periods (now only minutes)
    const timePresets = [
        { label: '10 Min', minutes: 10 },
        { label: '30 Min', minutes: 30 },
        { label: '1H', minutes: 60 },
        { label: '4H', minutes: 240 },
        { label: '8H', minutes: 480 },
    ];

    // Frequency options
    const frequencyOptions = [
        { value: '1m', label: '1m' },
        { value: '5m', label: '5m' },
        { value: '10m', label: '10m' },
        { value: '15m', label: '15m' },
        { value: '30m', label: '30m' },
        { value: '45m', label: '45m' },
        { value: '60m', label: '1h' },
        { value: '2h', label: '2h' },
    ];

    // For UI, derive hours and minutes from totalMinutes
    const hours = Math.floor(totalMinutes / 60).toString();
    const minutes = (totalMinutes % 60).toString();

    // Check for existing proxy when account changes
    useEffect(() => {
        async function checkExistingProxy() {
            if (!selectedAccount?.address || !api) {
                setProxyAuthStatus('idle');
                setExistingProxyAddress(null);
                setProxyAuthData(null);
                return;
            }

            try {
                setProxyAuthStatus('checking');

                // The proxy API only serves the authenticated wallet; don't
                // prompt for a signature from a passive effect — the sign-in
                // happens during proxy authorization / order submission
                if (!(await isWalletAuthenticated(selectedAccount.address))) {
                    setProxyAuthStatus('idle');
                    setExistingProxyAddress(null);
                    setProxyAuthData(null);
                    return;
                }

                const existingProxy = await retrieveProxyAccount({
                    controllerAccount: selectedAccount.address,
                    proxyType: 'Staking',
                    delay: 0,
                });

                const proxyAccountAddress = existingProxy.proxyAccountAddress;

                // Verify the proxy actually exists on-chain
                const proxyExistsOnChain = await checkProxyExists(
                    api,
                    selectedAccount.address,
                    existingProxy.proxyAccountAddress
                );

                if (proxyExistsOnChain) {
                    // Found existing proxy on-chain, set as authorized
                    setExistingProxyAddress(proxyAccountAddress);
                    setProxyAuthStatus('authorized');
                    // Create mock auth data for existing proxy
                    setProxyAuthData({
                        originalMessage: 'Existing proxy account',
                        messageBytes: new Uint8Array(),
                        signature: '',
                        proxyAccountAddress: proxyAccountAddress,
                        controllerAccount: selectedAccount.address,
                    });
                } else {
                    // Proxy exists in storage but not on-chain, need authorization
                    setExistingProxyAddress(proxyAccountAddress);
                    setProxyAuthStatus('idle');
                    setProxyAuthData(null);
                }
            } catch (error) {
                console.error('Error checking for existing proxy:', error);
                setProxyAuthStatus('idle');
                setExistingProxyAddress(null);
                setProxyAuthData(null);
            }
        }

        checkExistingProxy();
    }, [selectedAccount?.address, api]);

    // Periodic check for existing proxy validity (every minute)
    useEffect(() => {
        if (
            !active ||
            !selectedAccount?.address ||
            proxyAuthStatus !== 'authorized' ||
            !existingProxyAddress ||
            !api
        ) {
            return;
        }

        const checkProxyValidity = async () => {
            try {
                // Verify the proxy still exists on-chain
                const proxyExistsOnChain = await checkProxyExists(
                    api,
                    selectedAccount.address,
                    existingProxyAddress
                );

                if (!proxyExistsOnChain) {
                    // Proxy no longer exists on-chain, reset state
                    setProxyAuthStatus('idle');
                    setExistingProxyAddress(null);
                    setProxyAuthData(null);
                } else {
                    setProxyAuthStatus('authorized');
                    setExistingProxyAddress(existingProxyAddress);
                    setProxyAuthData({
                        originalMessage: 'Existing proxy account',
                        messageBytes: new Uint8Array(),
                        signature: '',
                        proxyAccountAddress: existingProxyAddress,
                        controllerAccount: selectedAccount.address,
                    });
                }
            } catch (error) {
                console.error('Error checking proxy validity:', error);
                // On error, reset state to be safe
                setProxyAuthStatus('idle');
                setExistingProxyAddress(null);
                setProxyAuthData(null);
            }
        };

        checkProxyValidity();
        const intervalId = setInterval(checkProxyValidity, 60000); // 60000ms = 1 minute

        return () => clearInterval(intervalId);
    }, [active, selectedAccount?.address, proxyAuthStatus, existingProxyAddress, api]);

    // Same latest-per-validator read as the swap panel, so opening TWAP does
    // not page the window again.
    const latestApy = useLatestAlphaApy(
        subnetInfo.netuid == null || subnetInfo.netuid <= 0 ? null : subnetInfo.netuid
    );

    // Fetch portfolio validators when destination subnet, account, or direction changes
    useEffect(() => {
        const requestKey = formStateKey;
        let cancelled = false;
        async function fetchData() {
            if (
                !selectedAccount?.address ||
                subnetInfo.netuid == null ||
                subnetInfo.netuid === 0 ||
                subnetInfo.netuid === -1 ||
                !api ||
                !taoAppValidatorAddress
            ) {
                if (shouldApply(requestKey, cancelled)) {
                    setSubnetValidators([]);
                    setSelectedValidator(null);
                    setTopAvailableValidator(null);
                    setIsValidatorLoading(false);
                }
                return;
            }
            if (latestApy.isLoading) {
                setIsValidatorLoading(true);
                return;
            }
            const apyData = latestApy.data ?? [];
            try {
                setIsValidatorLoading(true);
                // Fetch portfolio for the connected account
                const portfolio = await fetchColdkeyPortfolioAllocation({
                    coldkey: selectedAccount.address,
                });
                if (!shouldApply(requestKey, cancelled)) return;
                // Build validators list from portfolio
                let validators: SubnetValidator[] = portfolio.positions
                    .filter((item: AllocationPosition) => item.netuid === subnetInfo.netuid)
                    .map(item => ({
                        hotkey: item.hotkey,
                        name: item.validator_name || '',
                        stake: item.stake ?? 0,
                        apy: 0,
                    }));
                // Merge APY data into validators
                if (Array.isArray(apyData)) {
                    validators = validators.map(validator => {
                        const validatorApy = apyData.find(a => a.hotkey === validator.hotkey);
                        return {
                            ...validator,
                            apy:
                                typeof validatorApy?.alpha_apy === 'number'
                                    ? validatorApy.alpha_apy
                                    : 0,
                        };
                    });
                }
                validators.sort((a, b) => b.stake - a.stake);
                if (!shouldApply(requestKey, cancelled)) return;
                setSubnetValidators(validators);

                // Check if the specific validator exists, otherwise select highest APY
                const latentValidator = {
                    hotkey: taoAppValidatorAddress,
                    name: 'TAO.app',
                    stake: 0,
                    apy: 0,
                };
                const childKeys = await checkChildKeys(
                    api,
                    latentValidator.hotkey,
                    subnetInfo.netuid
                );

                if (!shouldApply(requestKey, cancelled)) return;

                if (childKeys.length > 0) {
                    setTopAvailableValidator(latentValidator);
                    setSelectedValidator(latentValidator);
                } else {
                    // Highest APY in the latest snapshot among pools with real
                    // stake: a dust pool's rate is diluted by the first stake
                    // that lands on it (issue #1710).
                    const highestApyValidator = pickTopApyValidator(apyData);
                    if (highestApyValidator) {
                        const nextValidator: SubnetValidator = {
                            hotkey: highestApyValidator.hotkey as string,
                            name: highestApyValidator.validator_name as string,
                            stake: 0,
                            apy: highestApyValidator.alpha_apy as number,
                        };
                        setTopAvailableValidator(nextValidator);
                        setSelectedValidator(nextValidator);
                    } else {
                        setSelectedValidator(null);
                    }
                }
            } catch (error) {
                console.error('Error fetching APY or validator data:', error);
            } finally {
                if (shouldApply(requestKey, cancelled)) {
                    setIsValidatorLoading(false);
                }
            }
        }
        fetchData();
        return () => {
            cancelled = true;
        };
    }, [
        formStateKey,
        subnetInfo.netuid,
        selectedAccount?.address,
        api,
        taoAppValidatorAddress,
        shouldApply,
        latestApy.data,
        latestApy.isLoading,
    ]);

    useEffect(() => {
        if (orderType === 'sell') {
            if (availableBalance > 0) {
                setSelectedValidator(subnetValidators[0]);
            } else {
                setSelectedValidator(null);
            }
        } else {
            if (topAvailableValidator) {
                setSelectedValidator(topAvailableValidator);
            } else {
                setSelectedValidator(null);
            }
        }
    }, [orderType, availableBalance, subnetValidators, topAvailableValidator]);

    useEffect(() => {
        if (!active) return;
        const requestKey = formStateKey;
        let cancelled = false;
        if (!selectedAccount?.address || !api) {
            if (shouldApply(requestKey, cancelled)) {
                setAvailableBalance(0);
                setIsBalanceLoading(false);
            }
            return;
        }
        const fetchAvailableBalance = async () => {
            if (!shouldApply(requestKey, cancelled)) return;
            const showBalanceLoading = loadedBalanceKeyRef.current !== requestKey;
            if (showBalanceLoading) {
                setIsBalanceLoading(true);
            }
            try {
                if (orderType === 'sell') {
                    const portfolio = await fetchColdkeyPortfolioAllocation({
                        coldkey: selectedAccount.address,
                    });
                    if (!shouldApply(requestKey, cancelled)) return;
                    const rootStakes = portfolio.positions.filter(
                        (item: any) => item.netuid === subnetInfo.netuid
                    );

                    if (unstakeFromValidator === 'all') {
                        const totalRootStake = rootStakes.reduce(
                            (sum, item) => sum + (item.stake || 0),
                            0
                        );
                        setAvailableBalance(totalRootStake);
                    } else {
                        const selectedHotkey =
                            typeof selectedValidator === 'string'
                                ? selectedValidator
                                : selectedValidator?.hotkey;
                        const totalRootStake = rootStakes.find(
                            (item: any) => item.hotkey === selectedHotkey
                        );
                        setAvailableBalance(totalRootStake?.stake || 0);
                    }

                    return;
                }
                if (stakeSource === 'root') {
                    const portfolio = await fetchColdkeyPortfolioAllocation({
                        coldkey: selectedAccount.address,
                    });
                    if (!shouldApply(requestKey, cancelled)) return;
                    const rootStakes = portfolio.positions.filter(
                        (item: AllocationPosition) => item.netuid === 0
                    );
                    if (unstakeFromValidator === 'all') {
                        const totalRootStake = rootStakes.reduce(
                            (sum, item) => sum + (item.stake || 0),
                            0
                        );
                        setAvailableBalance(totalRootStake);
                    } else {
                        const selectedHotkey =
                            typeof selectedValidator === 'string'
                                ? selectedValidator
                                : selectedValidator?.hotkey;
                        const totalRootStake = rootStakes.find(
                            (item: any) => item.hotkey === selectedHotkey
                        );
                        setAvailableBalance(totalRootStake?.stake || 0);
                    }
                } else {
                    const balance = await getColdkeyBalance(api, selectedAccount.address);
                    if (!shouldApply(requestKey, cancelled)) return;
                    setAvailableBalance(balance);
                }
            } catch (error) {
                console.error('Error fetching available balance:', error);
            } finally {
                if (shouldApply(requestKey, cancelled)) {
                    loadedBalanceKeyRef.current = requestKey;
                    if (showBalanceLoading) {
                        setIsBalanceLoading(false);
                    }
                }
            }
        };
        fetchAvailableBalance();
        const intervalId = setInterval(fetchAvailableBalance, 30000);
        return () => {
            cancelled = true;
            clearInterval(intervalId);
        };
    }, [
        active,
        formStateKey,
        selectedAccount?.address,
        stakeSource,
        orderType,
        unstakeFromValidator,
        selectedValidator,
        api,
        subnetInfo.netuid,
        shouldApply,
    ]);

    // Update total quantity when slider changes
    useEffect(() => {
        // Only update if the slider is the source of change
        if (sliderValue !== null && !isNaN(sliderValue)) {
            const calculatedAmount = (availableBalance * sliderValue) / 100;
            // Use up to 8 decimals, but do not force trailing zeros
            const newAmount =
                calculatedAmount === 0
                    ? ''
                    : calculatedAmount
                          .toFixed(8)
                          .replace(/\.0+$/, '')
                          .replace(/(\.[0-9]*[1-9])0+$/, '$1');
            setTotalQuantity(newAmount);
            setRawTotalQuantity(newAmount);
            calculateQtyPerSubOrder(newAmount, totalMinutes, frequency);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sliderValue, availableBalance, totalMinutes, frequency]);

    const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseInt(e.target.value);
        setSliderValue(value);
    };

    // When user changes hours input
    function handleHoursChange(e: React.ChangeEvent<HTMLInputElement>) {
        const value = e.target.value;
        if (value === '' || (/^\d+$/.test(value) && parseInt(value) <= 24)) {
            setTotalMinutes(parseInt(value || '0') * 60 + parseInt(minutes || '0'));
        }
    }
    // When user changes minutes input
    function handleMinutesChange(e: React.ChangeEvent<HTMLInputElement>) {
        const value = e.target.value;
        if (value === '' || (/^\d+$/.test(value) && parseInt(value) <= 59)) {
            setTotalMinutes(parseInt(hours || '0') * 60 + parseInt(value || '0'));
        }
    }

    // Update quick select
    function handleTimePresetClick(preset: { minutes: number }) {
        setTotalMinutes(preset.minutes);
        calculateQtyPerSubOrder(totalQuantity, preset.minutes, frequency);
    }

    const handleTotalQuantityChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        // Allow only numbers and up to 8 decimals
        if (/^\d*(\.\d{0,8})?$/.test(value)) {
            setTotalQuantity(value);
            setRawTotalQuantity(value);
            calculateQtyPerSubOrder(value, totalMinutes, frequency);
            // Update slider to match manual input
            if (availableBalance > 0) {
                const percentage = Math.min(
                    100,
                    (parseFloat(value || '0') / availableBalance) * 100
                );
                setSliderValue(percentage);
            }
        }
    };

    // On blur, format to 8 decimals (optional, or keep as is for raw input)
    const handleTotalQuantityBlur = () => {
        if (totalQuantity) {
            const formatted = parseFloat(totalQuantity)
                .toFixed(8)
                .replace(/\.0+$/, '')
                .replace(/(\.[0-9]*[1-9])0+$/, '$1');
            setTotalQuantity(formatted);
        }
    };

    const handleFrequencyChange = (value: string) => {
        setFrequency(value);
        calculateQtyPerSubOrder(totalQuantity, totalMinutes, value);
    };

    // Update qty per sub order calculation
    function calculateQtyPerSubOrder(quantity: string, totalMinutes: number, freq: string) {
        if (!quantity || quantity === '0' || totalMinutes === 0) {
            setQtyPerSubOrder('-');
            return;
        }
        const totalSeconds = totalMinutes * 60;
        const frequencySeconds = getFrequencyInSeconds(freq);
        if (frequencySeconds === 0) {
            setQtyPerSubOrder('-');
            return;
        }
        const numberOfOrders = Math.floor(totalSeconds / frequencySeconds);
        if (numberOfOrders === 0) {
            setQtyPerSubOrder('-');
            return;
        }
        const qtyPerOrder = parseFloat(quantity) / numberOfOrders;
        setQtyPerSubOrder(qtyPerOrder.toFixed(9));
    }

    // Update qty per sub order when relevant state changes
    useEffect(() => {
        calculateQtyPerSubOrder(totalQuantity, totalMinutes, frequency);
    }, [totalQuantity, totalMinutes, frequency]);

    const getFrequencyInSeconds = (freq: string): number => {
        const match = freq.match(/^(\d+)([mh])$/);
        if (!match) return 0;

        const [, number, unit] = match;
        const num = parseInt(number, 10);

        if (unit === 'm') {
            return num * 60;
        } else if (unit === 'h') {
            return num * 3600;
        }

        return 0;
    };

    // Calculate AMM price impact for a single order using state (new logic)
    const calculateAMMPriceImpact = React.useCallback(
        (inputAmount: number): number => {
            const isTtoA = orderType === 'buy';
            // T = TAO, A = Alpha
            const reserveT = subnetInfo.tao_in;
            const reserveA = subnetInfo.alpha_in;
            if (reserveT < 0.00001 || reserveA < 0.00001) return 0;
            const k = reserveT * reserveA;
            const initialPrice = isTtoA ? reserveA / reserveT : reserveT / reserveA;
            let newReserveT: number, newReserveA: number, newPrice: number;
            if (isTtoA) {
                newReserveT = reserveT + inputAmount;
                newReserveA = k / newReserveT;
                newPrice = newReserveA / newReserveT; // A per T
            } else {
                newReserveA = reserveA + inputAmount;
                newReserveT = k / newReserveA;
                newPrice = newReserveT / newReserveA; // T per A
            }
            const priceImpact = ((initialPrice - newPrice) / initialPrice) * 100;
            return priceImpact;
        },
        [orderType, subnetInfo]
    );

    // Update price impact whenever qtyPerSubOrder or dependencies change
    useEffect(() => {
        const qty = parseFloat(qtyPerSubOrder);
        if (!qty || isNaN(qty) || qty <= 0) {
            setPriceImpact(0);
        } else {
            setPriceImpact(calculateAMMPriceImpact(qty));
        }
    }, [qtyPerSubOrder, calculateAMMPriceImpact]);

    // Color code for price impact (same as SubnetSwap)
    function getPriceImpactColor(impact: number): string {
        if (impact < 0.1) return 'text-green-500';
        if (impact < 0.5) return 'text-green-400';
        if (impact < 1.0) return 'text-amber-400';
        if (impact < 3.0) return 'text-amber-500';
        if (impact < 5.0) return 'text-orange-500';
        return 'text-red-500';
    }

    // TWAP Proxy Authorization Handlers
    const handleProxyAuthorizationComplete = (data: ProxySigningResult) => {
        setProxyAuthData(data);
        setExistingProxyAddress(data.proxyAccountAddress);
        setProxyAuthStatus('authorized');
    };

    const handleProxyAuthorizationReset = () => {
        setProxyAuthStatus('idle');
        setProxyAuthData(null);
        setExistingProxyAddress(null);
    };

    const handleRevokeProxy = async () => {
        if (!selectedAccount) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please connect your wallet',
                isVisible: true,
            });
            return;
        }
        if (!proxyAuthData) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'No proxy data available',
                isVisible: true,
            });
            return;
        }
        if (!api) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'API not ready',
                isVisible: true,
            });
            return;
        }

        try {
            setAlert({
                type: 'warning',
                title: 'Processing',
                message: 'Revoking proxy...',
                isVisible: true,
            });

            await revokeProxy(api, proxyAuthData.proxyAccountAddress, 'Staking', 0, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: (status: string) => {
                    // Handle transaction status updates if needed
                    console.log('Transaction status:', status);
                },
            });

            setAlert({
                type: 'success',
                title: 'Success',
                message: 'Proxy revoked successfully',
                isVisible: true,
            });

            setProxyAuthStatus('idle');
            setProxyAuthData(null);
            setExistingProxyAddress(null);
        } catch (error) {
            console.error('Error revoking proxy:', error);
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Failed to revoke proxy',
                isVisible: true,
            });
        }
    };

    // Calculate total number of orders for display
    const totalOrders = (() => {
        if (!totalQuantity || totalQuantity === '0' || totalMinutes === 0) {
            return 0;
        }
        const totalSeconds = totalMinutes * 60;
        const frequencySeconds = getFrequencyInSeconds(frequency);
        return frequencySeconds > 0 ? Math.floor(totalSeconds / frequencySeconds) : 0;
    })();

    // Calculate maximum slider value based on fees
    const maxSliderValue = React.useMemo(() => {
        if (stakeSource === 'free' && orderType === 'buy' && totalOrders > 0) {
            const maxAmount = availableBalance - totalFee - 0.0001;
            if (maxAmount <= 0) return 0;
            return Math.min(100, (maxAmount / availableBalance) * 100);
        }
        return 100;
    }, [stakeSource, orderType, totalOrders, availableBalance]);

    // Helper for label
    const stakeSourceLabel = stakeSource === 'free' ? AVAILABLE_TAO_LABEL : 'Root';

    // Handlers for hover popover
    function handlePopoverEnter() {
        if (popoverTimeout.current) clearTimeout(popoverTimeout.current);
        setPopoverOpen(true);
    }
    function handlePopoverLeave() {
        if (popoverTimeout.current) clearTimeout(popoverTimeout.current);
        popoverTimeout.current = setTimeout(() => setPopoverOpen(false), 120);
    }

    // Add fee estimation function
    const estimateTransactionFees = async () => {
        if (
            !selectedAccount ||
            !qtyPerSubOrder ||
            parseFloat(qtyPerSubOrder) <= 0 ||
            !selectedValidator ||
            !proxyAuthData?.proxyAccountAddress ||
            !api ||
            !taoAppValidatorAddress
        ) {
            setStakeFee({
                total: null,
                isLoading: false,
            });
            setTxnWeightFee(0);
            return;
        }

        try {
            setStakeFee(prev => ({ ...prev, isLoading: true }));
            const coldkey = selectedAccount.address;
            const proxyAddress = proxyAuthData?.proxyAccountAddress;
            const amount = parseFloat(qtyPerSubOrder);

            if (orderType === 'buy') {
                const txnWeightFee = await getProxyStakeTxnWeightFee(
                    api,
                    proxyAddress,
                    'stake',
                    selectedValidator.hotkey,
                    subnetInfo.netuid,
                    amount
                );
                setTxnWeightFee(raoToTao(txnWeightFee));

                if (stakeSource === 'free') {
                    const fee = await getEstimatedStakeFee(
                        api,
                        null,
                        coldkey,
                        [taoAppValidatorAddress, subnetInfo.netuid],
                        coldkey,
                        amount
                    );
                    setStakeFee({
                        total: raoToTao(fee).toFixed(10),
                        isLoading: false,
                    });
                } else {
                    const fee = await getEstimatedStakeFee(
                        api,
                        [selectedValidator.hotkey, 0],
                        coldkey,
                        [taoAppValidatorAddress, subnetInfo.netuid],
                        coldkey,
                        amount
                    );
                    setStakeFee({
                        total: raoToTao(fee).toFixed(10),
                        isLoading: false,
                    });
                }
            } else {
                const txnWeightFee = await getProxyStakeTxnWeightFee(
                    api,
                    proxyAddress,
                    'unstake',
                    selectedValidator.hotkey,
                    subnetInfo.netuid,
                    amount
                );
                setTxnWeightFee(raoToTao(txnWeightFee));

                const fee = await getEstimatedStakeFee(
                    api,
                    [selectedValidator.hotkey, subnetInfo.netuid],
                    coldkey, // origin_coldkey_account=coldkey
                    stakeSource === 'root' ? [taoAppValidatorAddress, 0] : null,
                    coldkey, // destination_coldkey_account=coldkey
                    amount // amount=AMOUNT_TAO
                );

                setStakeFee({
                    total: raoToTao(fee).toFixed(10),
                    isLoading: false,
                });
            }
        } catch (error) {
            console.error('Error estimating fees:', error);
            setTxnWeightFee(0);
            setStakeFee({
                total: 'Error',
                isLoading: false,
            });
        }
    };

    // Call fee estimation when relevant parameters change
    useEffect(() => {
        if (totalQuantity && parseFloat(totalQuantity) > 0) {
            const timeoutId = setTimeout(estimateTransactionFees, 500);
            return () => clearTimeout(timeoutId);
        }
    }, [
        totalQuantity,
        orderType,
        stakeSource,
        selectedAccount?.address,
        subnetInfo.netuid,
        qtyPerSubOrder,
    ]);

    // Clear alert when form inputs change
    useEffect(() => {
        if (alert.isVisible) {
            setAlert(prev => ({ ...prev, isVisible: false }));
        }
    }, [
        totalQuantity,
        totalMinutes,
        frequency,
        orderType,
        selectedValidator,
        unstakeFromValidator,
    ]);

    useEffect(() => {
        if (rawTotalQuantity) {
            let serviceFee = 0;
            if (orderType === 'buy') {
                serviceFee = parseFloat(rawTotalQuantity) * 0.002;
            } else {
                serviceFee = parseFloat(rawTotalQuantity) * subnetInfo.price * 0.002;
            }
            setServiceFee(Math.max(serviceFee, 0.00001));
        } else {
            setServiceFee(0);
        }
    }, [orderType, rawTotalQuantity]);

    useEffect(() => {
        if (totalOrders > 0) {
            setTotalFee(txnWeightFee * totalOrders + serviceFee);
        } else {
            setTotalFee(0);
        }
    }, [txnWeightFee, totalOrders, serviceFee]);

    // Submit handler for TWAP order
    const handleSubmitTWAPOrder = async () => {
        const submitKey = formStateKey;
        if (
            !shouldApply(submitKey) ||
            isValidatorLoading ||
            isBalanceLoading ||
            !selectedValidator
        ) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please wait for the current subnet data to finish loading',
                isVisible: true,
            });
            return;
        }

        if (!selectedAccount?.address || !proxyAuthData?.proxyAccountAddress) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please ensure wallet is connected and proxy is authorized',
                isVisible: true,
            });
            return;
        }
        if (!api) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'API not ready',
                isVisible: true,
            });
            return;
        }

        // Validate form data
        if (!totalQuantity || parseFloat(totalQuantity) <= 0) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please enter a valid total quantity',
                isVisible: true,
            });
            return;
        }

        if (totalMinutes < 5) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Running time must be at least 5 minutes',
                isVisible: true,
            });
            return;
        }

        if (totalOrders <= 0) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Invalid order configuration - no orders would be generated',
                isVisible: true,
            });
            return;
        }

        if (!stakeFee.total || parseFloat(stakeFee.total) <= 0) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please adjust the order parameters to generate at least one order',
                isVisible: true,
            });
            return;
        }

        if (orderType === 'sell' && unstakeFromValidator === 'single' && !selectedValidator) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please select a validator for single validator unstaking',
                isVisible: true,
            });
            return;
        }

        try {
            setIsSubmitting(true);

            // The TWAP order API requires the session to be authenticated as
            // the controller wallet — sign in before moving any funds
            try {
                await ensureWalletAuthenticated(selectedAccount);
            } catch (authError) {
                console.error('Wallet authentication failed:', authError);
                setAlert({
                    type: 'error',
                    title: 'Authentication Required',
                    message:
                        'Please sign the authentication message with your wallet to place TWAP orders.',
                    isVisible: true,
                });
                return;
            }

            // Preflight: confirm the server can still resolve this
            // controller's proxy BEFORE any funds move, so a lookup outage or
            // a changed mapping can't strand the funding transfer
            try {
                const { proxyAccountAddress: resolvedProxy } = await retrieveProxyAccount({
                    controllerAccount: selectedAccount.address,
                    proxyType: 'Staking',
                    delay: 0,
                });
                if (resolvedProxy !== proxyAuthData.proxyAccountAddress) {
                    setProxyAuthStatus('idle');
                    setProxyAuthData(null);
                    setAlert({
                        type: 'error',
                        title: 'Proxy Mismatch',
                        message:
                            'Your authorized proxy no longer matches our records. No funds were moved — please re-authorize the proxy.',
                        isVisible: true,
                    });
                    return;
                }
            } catch (proxyCheckError) {
                console.error('Proxy preflight check failed:', proxyCheckError);
                setAlert({
                    type: 'error',
                    title: 'Error',
                    message:
                        'Unable to verify your proxy account. No funds were moved — please try again.',
                    isVisible: true,
                });
                return;
            }

            if (!shouldApply(submitKey) || !selectedValidator) {
                setAlert({
                    type: 'error',
                    title: 'Error',
                    message: 'Form data changed. Please review the order and try again.',
                    isVisible: true,
                });
                return;
            }

            // First, transfer TAO to the proxy account for transaction fees
            setAlert({
                type: 'warning',
                title: 'Processing',
                message: 'Funding proxy account with transaction fees...',
                isVisible: true,
            });

            try {
                const txnHash = await fundProxyAccountAndRevenueAccount(
                    api,
                    proxyAuthData.proxyAccountAddress,
                    txnWeightFee * totalOrders,
                    serviceFee,
                    {
                        account: selectedAccount,
                        allAccounts: walletAccounts,
                        onStatusChange: (status: string, message?: string) => {
                            if (status === 'idle') {
                                setAlert(prev => ({ ...prev, isVisible: false }));
                                return;
                            }
                            setAlert({
                                type:
                                    status === 'error'
                                        ? 'error'
                                        : status === 'success'
                                          ? 'success'
                                          : 'warning',
                                title:
                                    status === 'error'
                                        ? 'Error'
                                        : status === 'success'
                                          ? 'Success'
                                          : 'Processing',
                                message: message || 'Processing transaction...',
                                isVisible: true,
                            });
                        },
                    }
                );

                // If transfer is successful, create the TWAP order
                setAlert({
                    type: 'warning',
                    title: 'Processing',
                    message: 'Proxy funded successfully. Creating TWAP order...',
                    isVisible: true,
                });

                if (
                    txnHash === '0' ||
                    txnHash ===
                        '0x0000000000000000000000000000000000000000000000000000000000000000' ||
                    txnHash.length !== 66
                ) {
                    setAlert({
                        type: 'error',
                        title: 'Error',
                        message: 'Failed to fund proxy account. Please try again.',
                        isVisible: true,
                    });
                    return;
                }

                // Prepare TWAP order data (the proxy account is resolved
                // server-side from the authenticated controller)
                const twapOrderData = {
                    controller_account: selectedAccount.address,
                    netuid: subnetInfo.netuid,
                    direction: orderType,
                    total_amount: parseFloat(totalQuantity),
                    frequency: frequency,
                    running_time_minutes: totalMinutes,
                    validator_hotkey: selectedValidator?.hotkey,
                };

                // Create the TWAP order. Funding already happened, so a
                // failure here must not be reported as a transfer failure.
                let result;
                try {
                    result = await createTWAPOrder(twapOrderData);
                } catch (createError) {
                    console.error('Error creating TWAP order after funding:', createError);
                    setAlert({
                        type: 'error',
                        title: 'Order Not Created',
                        message:
                            'Your proxy was funded, but the TWAP order could not be created. No order is running — please try submitting again.',
                        isVisible: true,
                    });
                    return;
                }

                if (result) {
                    plausible('twap_stake', {
                        props: {
                            controller_account: selectedAccount.address,
                            subnet_id: subnetInfo.netuid,
                            amount_tao:
                                orderType === 'buy'
                                    ? parseFloat(totalQuantity)
                                    : parseFloat(totalQuantity) * subnetInfo.price,
                            direction: orderType,
                        },
                    });
                    posthog.capture('twap_order_created', {
                        controller_account: selectedAccount.address,
                        subnet_id: subnetInfo.netuid,
                        amount_tao:
                            orderType === 'buy'
                                ? parseFloat(totalQuantity)
                                : parseFloat(totalQuantity) * subnetInfo.price,
                        direction: orderType,
                    });

                    setAlert({
                        type: 'success',
                        title: 'Success',
                        message:
                            'The orders will begin execution shortly. Please check the "Orders" tab for status.',
                        isVisible: true,
                    });
                }
            } catch (transferError) {
                console.error('Error funding proxy account:', transferError);
                setAlert({
                    type: 'error',
                    title: 'Transfer Failed',
                    message: 'Failed to fund proxy account. TWAP order was not created.',
                    isVisible: true,
                });
                return; // Exit early, don't create the TWAP order
            }

            setTimeout(() => {
                setTotalQuantity('');
                setRawTotalQuantity('');
                setSliderValue(0);
                setTotalMinutes(60);
                setFrequency('5m');
                setAlert(prev => ({ ...prev, isVisible: false }));
            }, 5000);
        } catch (error) {
            console.error('Error creating TWAP order:', error);

            // Track transaction failure
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            posthog.capture('transaction_failure', {
                transaction_type: orderType === 'buy' ? 'stake' : 'unstake',
                subnet_id: subnetInfo.netuid,
                error_message: errorMessage,
            });
            plausible('transaction_failure', {
                props: {
                    transaction_type: orderType === 'buy' ? 'stake' : 'unstake',
                    subnet_id: subnetInfo.netuid,
                    error_message: errorMessage,
                },
            });

            if (error instanceof Error) {
                // Check if it's an HTTP error response
                if ('status' in error && typeof error.status === 'number') {
                    const status = error.status;
                    if (status >= 500) {
                        setAlert({
                            type: 'error',
                            title: 'Server Error',
                            message: 'Server error - please try again later',
                            isVisible: true,
                        });
                    } else if (status >= 400) {
                        setAlert({
                            type: 'error',
                            title: 'Client Error',
                            message: 'Client error - please check your input and try again',
                            isVisible: true,
                        });
                    } else {
                        setAlert({
                            type: 'error',
                            title: 'Error',
                            message: error.message,
                            isVisible: true,
                        });
                    }
                } else {
                    setAlert({
                        type: 'error',
                        title: 'Error',
                        message: error.message,
                        isVisible: true,
                    });
                }
            } else {
                setAlert({
                    type: 'error',
                    title: 'Error',
                    message: 'Failed to create TWAP order',
                    isVisible: true,
                });
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    // Function to close the alert
    const closeAlert = () => {
        setAlert(prev => ({ ...prev, isVisible: false }));
    };

    return (
        <div className="bg-card flex h-full w-full flex-col rounded-md border p-3 pt-2">
            {/* Transaction Alert - Fixed position in top-right corner */}
            {alert.isVisible && (
                <div className="fixed top-4 right-8 z-50 flex max-w-md flex-col items-end space-y-3">
                    <TransactionAlert
                        type={alert.type}
                        title={alert.title}
                        message={alert.message}
                        isVisible={alert.isVisible}
                        onClose={closeAlert}
                    />
                </div>
            )}

            <div className="mb-2 flex items-center justify-between">
                <h3 className="text-lg font-bold">TWAP Order</h3>
                <div className="ml-auto flex items-center gap-2">
                    {hideProxyEnabled &&
                        proxyAuthStatus === 'authorized' &&
                        existingProxyAddress && (
                            <button
                                onClick={() => setHideProxyEnabled(false)}
                                className="flex items-center justify-center text-green-500 hover:opacity-80"
                            >
                                <FiCheckCircle className="h-4 w-4" />
                            </button>
                        )}
                    <ClickableInfoTooltip
                        content="Time-Weighted Average Price orders split large trades into smaller chunks executed over time to minimize market impact."
                        side="left"
                    />
                </div>
            </div>

            {/* TWAP Proxy Authorization Section */}
            {proxyAuthStatus === 'checking' && (
                <div className="bg-muted/20 flex flex-1 items-center justify-center rounded-lg p-8">
                    <div className="flex flex-col items-center text-center">
                        <FiLoader className="text-muted-foreground mb-2 h-8 w-8 animate-spin" />
                        <p className="text-muted-foreground text-sm">
                            Checking for existing proxy account...
                        </p>
                    </div>
                </div>
            )}

            {proxyAuthStatus === 'idle' && !selectedAccount && (
                <div className="bg-muted/20 flex flex-1 items-center justify-center rounded-lg px-4 py-8">
                    <div className="flex flex-col items-center text-center">
                        <FiLock className="text-muted-foreground mb-3 h-6 w-6" />
                        <Button onClick={() => openModal()} className="mb-2">
                            Connect Wallet
                        </Button>
                        <p className="text-muted-foreground text-sm">to use TWAP orders</p>
                    </div>
                </div>
            )}

            {proxyAuthStatus === 'idle' && selectedAccount && (
                <ProxyAuth
                    selectedAccount={selectedAccount}
                    onAuthorizationComplete={handleProxyAuthorizationComplete}
                    onReset={handleProxyAuthorizationReset}
                />
            )}

            {proxyAuthStatus === 'idle' && selectedAccount && (
                <div className="bg-muted/20 flex flex-1 items-center justify-center rounded-lg px-4">
                    <div className="flex flex-col items-center text-center">
                        <FiLock className="text-muted-foreground mb-1 h-5 w-5" />
                        <p className="text-muted-foreground text-sm">
                            Please authorize a proxy account to use TWAP orders
                        </p>
                    </div>
                </div>
            )}

            {proxyAuthStatus === 'authorized' && existingProxyAddress && !hideProxyEnabled && (
                <div className="mb-2 flex items-center justify-between rounded border border-green-500/30 bg-green-500/10 px-2 py-1.5">
                    <div className="flex items-center">
                        <FiCheckCircle className="mr-2 h-4 w-4 text-green-500" />
                        <span className="mr-1 text-xs font-medium text-green-500">Proxy:</span>
                        <span className="text-muted-foreground mr-1 text-xs">
                            <AddressDisplay
                                address={existingProxyAddress}
                                href={null}
                                avatar={false}
                                head={4}
                                tail={2}
                            />
                        </span>
                        <CopyButton value={existingProxyAddress} />
                    </div>
                    <div className="flex gap-4">
                        <button
                            onClick={handleRevokeProxy}
                            title="Remove proxy from blockchain and reclaim deposit"
                            className="px-0 text-xs text-red-500 underline hover:text-red-600"
                            style={{ lineHeight: 1 }}
                        >
                            Revoke
                        </button>
                        <button
                            onClick={() => setHideProxyEnabled(true)}
                            title="Hide proxy info from this view"
                            className="text-muted-foreground hover:text-foreground px-0 text-xs underline"
                            style={{ lineHeight: 1 }}
                        >
                            Hide
                        </button>
                    </div>
                </div>
            )}

            {proxyAuthStatus === 'authorized' && (
                <>
                    {/* Buy Sell Toggle */}
                    <div className="bg-muted/60 mb-2 flex gap-0 overflow-hidden rounded">
                        <Button
                            className={`flex-1 rounded-none rounded-l py-1 font-semibold ${orderType === 'buy' ? 'bg-green-600 text-white' : 'bg-muted-800 text-muted-foreground'}`}
                            onClick={() => setOrderType('buy')}
                        >
                            Buy
                        </Button>
                        <Button
                            className={`flex-1 rounded-none rounded-r py-1 font-semibold ${orderType === 'sell' ? 'bg-red-600 text-white' : 'bg-muted-800 text-muted-foreground'}`}
                            onClick={() => setOrderType('sell')}
                        >
                            Sell
                        </Button>
                    </div>

                    {/* Buy From row */}
                    <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                            <span className="text-muted-foreground font-medium">
                                {orderType === 'buy' ? 'Buy From:' : 'Sell To:'}
                            </span>
                            <div
                                className="relative flex items-center"
                                onMouseEnter={handlePopoverEnter}
                                onMouseLeave={handlePopoverLeave}
                            >
                                <Popover open={popoverOpen}>
                                    <PopoverTrigger asChild>
                                        <div className="group text-muted-foreground bg-muted/40 hover:bg-muted flex cursor-pointer items-center rounded px-2 py-0.5 text-xs font-medium transition-colors">
                                            <span className="max-w-[80px] truncate">
                                                {stakeSourceLabel}
                                            </span>
                                            <svg
                                                className="ml-1 h-3 w-3 opacity-60 transition-opacity group-hover:opacity-100"
                                                viewBox="0 0 20 20"
                                                fill="currentColor"
                                            >
                                                <path
                                                    fillRule="evenodd"
                                                    d="M5.23 7.21a.75.75 0 011.06.02L10 10.584l3.71-3.354a.75.75 0 111.02 1.1l-4.25 3.85a.75.75 0 01-1.02 0l-4.25-3.85a.75.75 0 01.02-1.06z"
                                                    clipRule="evenodd"
                                                />
                                            </svg>
                                        </div>
                                    </PopoverTrigger>
                                    <PopoverContent
                                        align="start"
                                        sideOffset={4}
                                        className="w-32 p-1 text-xs"
                                    >
                                        <div className="flex flex-col gap-1">
                                            <button
                                                className={`w-full rounded px-2 py-1 text-left transition-colors ${stakeSource === 'free' ? 'bg-primary/10 font-semibold' : 'hover:bg-muted'}`}
                                                onClick={() => {
                                                    setStakeSource('free');
                                                    setPopoverOpen(false);
                                                }}
                                            >
                                                {AVAILABLE_TAO_LABEL}
                                            </button>
                                            <button
                                                className={`text-muted-foreground/50 w-full cursor-not-allowed rounded px-2 py-1 text-left transition-colors ${stakeSource === 'root' ? 'bg-primary/10 font-semibold' : 'hover:bg-muted'}`}
                                                disabled
                                                // onClick={() => {
                                                //     setStakeSource('root');
                                                //     setPopoverOpen(false);
                                                // }}
                                            >
                                                Root (Coming Soon)
                                            </button>
                                        </div>
                                    </PopoverContent>
                                </Popover>
                            </div>
                        </div>
                        {/* Advanced Settings Button */}
                        <div className="flex flex-1 justify-end">
                            <Popover open={advancedOpen} onOpenChange={setAdvancedOpen}>
                                <PopoverTrigger asChild>
                                    <button
                                        style={{ visibility: 'hidden' }} // TODO turn it back on when we have more advanced settings
                                        className="bg-muted/40 text-muted-foreground hover:bg-muted ml-2 flex items-center justify-center rounded border border-zinc-700 px-2 py-0.5 text-xs transition-colors"
                                        type="button"
                                        disabled={true} // TODO turn it back on when we have more advanced settings
                                        // onMouseOver={() => setAdvancedOpen(true)} TODO turn it back on when we have more advanced settings
                                        aria-label="Advanced Settings"
                                    >
                                        Advanced <FiSettings className="ml-1 h-4 w-4" />
                                    </button>
                                </PopoverTrigger>
                                <PopoverContent
                                    align="end"
                                    sideOffset={8}
                                    className="bg-muted z-50 w-100 rounded border border-zinc-800 p-5 text-xs shadow-lg"
                                >
                                    <div className="mb-3 flex items-center justify-between">
                                        <span className="text-sm font-semibold">Unstake From</span>
                                        <div className="flex gap-1 rounded bg-zinc-200 p-1 dark:bg-zinc-800">
                                            <button
                                                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${unstakeFromValidator === 'all' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted-800'}`}
                                                onClick={() => setUnstakeFromValidator('all')}
                                                type="button"
                                            >
                                                All Validators
                                            </button>
                                            <button
                                                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${unstakeFromValidator === 'single' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted-800'}`}
                                                onClick={() => setUnstakeFromValidator('single')}
                                                type="button"
                                            >
                                                Single Validator
                                            </button>
                                        </div>
                                    </div>
                                    {unstakeFromValidator === 'single' && (
                                        <div className="mb-2">
                                            <label className="text-muted-foreground mb-1 block text-xs font-semibold">
                                                Validator
                                            </label>
                                            <Select
                                                value={selectedValidator?.hotkey}
                                                onValueChange={value => {
                                                    const validator = subnetValidators.find(
                                                        v => v.hotkey === value
                                                    );
                                                    setSelectedValidator(validator || null);
                                                }}
                                            >
                                                <SelectTrigger className="border-border bg-background h-8 w-full border px-2 text-sm">
                                                    {selectedValidator ? (
                                                        <div className="flex w-full items-center justify-between">
                                                            <span className="mr-2 max-w-[120px] truncate font-medium">
                                                                {subnetValidators.find(
                                                                    v =>
                                                                        v.hotkey ===
                                                                        selectedValidator.hotkey
                                                                )?.name || 'Unknown'}
                                                            </span>
                                                            <span className="text-muted-foreground text-xs">
                                                                APY:{' '}
                                                                {subnetValidators
                                                                    .find(
                                                                        v =>
                                                                            v.hotkey ===
                                                                            selectedValidator.hotkey
                                                                    )
                                                                    ?.apy?.toFixed(2) || '--'}
                                                                %
                                                            </span>
                                                        </div>
                                                    ) : (
                                                        <span className="text-muted-foreground text-xs">
                                                            Select a validator
                                                        </span>
                                                    )}
                                                </SelectTrigger>
                                                <SelectContent
                                                    position="popper"
                                                    className="max-h-[180px] w-[calc(100vw-3rem)] max-w-[320px] sm:w-auto"
                                                    align="center"
                                                    side="bottom"
                                                    sideOffset={4}
                                                    avoidCollisions
                                                >
                                                    <div className="max-h-[180px] overflow-y-auto py-1">
                                                        {subnetValidators.map(validator => (
                                                            <SelectItem
                                                                key={validator.hotkey}
                                                                value={validator.hotkey}
                                                                className="border-border border-b px-2 py-2 text-xs last:border-b-0"
                                                            >
                                                                <div className="flex flex-col">
                                                                    <span
                                                                        className={`truncate font-medium`}
                                                                    >
                                                                        {validator.name}
                                                                    </span>
                                                                    <div className="mt-1 flex justify-between">
                                                                        <span className="text-muted-foreground font-mono text-xs">
                                                                            {validator.hotkey.substring(
                                                                                0,
                                                                                6
                                                                            )}
                                                                            ...
                                                                            {validator.hotkey.substring(
                                                                                validator.hotkey
                                                                                    .length - 6
                                                                            )}
                                                                        </span>
                                                                        <span className="text-muted-foreground text-xs whitespace-nowrap">
                                                                            APY:{' '}
                                                                            {validator.apy?.toFixed(
                                                                                2
                                                                            )}
                                                                            %
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </SelectItem>
                                                        ))}
                                                    </div>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    )}
                                </PopoverContent>
                            </Popover>
                        </div>
                    </div>

                    <div className="flex flex-1 flex-col overflow-y-auto pr-1">
                        {/* Total Quantity Section */}
                        <div className="bg-background border-border mb-3 rounded-lg border p-3">
                            <div className="mb-1 flex justify-between">
                                <span className="text-muted-foreground text-xs">Total Qty</span>
                                <span className="text-muted-foreground flex items-center gap-1 text-xs">
                                    Available:
                                    {isBalanceLoading ? (
                                        <span className="flex items-center gap-1">
                                            <FiLoader className="h-3 w-3 animate-spin" />
                                        </span>
                                    ) : (
                                        <span className="transition-opacity duration-200">
                                            {availableBalance.toFixed(4)}
                                        </span>
                                    )}
                                </span>
                            </div>
                            <div className="mb-1 flex items-center">
                                <Input
                                    type="text"
                                    placeholder="0"
                                    value={rawTotalQuantity}
                                    onChange={handleTotalQuantityChange}
                                    onBlur={handleTotalQuantityBlur}
                                    min="0"
                                    max={availableBalance.toString()}
                                    inputMode="decimal"
                                    pattern="^\\d*(\\.\\d{0,8})?$"
                                    className="border-0 bg-transparent p-0 text-lg font-medium focus-visible:ring-0 focus-visible:ring-offset-0"
                                />
                                <div className="bg-primary text-primary-foreground rounded px-2 py-1 text-sm font-medium">
                                    {orderType === 'sell' ? subnetInfo.symbol : <TaoSymbol />}
                                </div>
                            </div>
                            {orderType === 'sell' &&
                                rawTotalQuantity &&
                                parseFloat(rawTotalQuantity) > 0 && (
                                    <div className="text-muted-foreground text-xs italic">
                                        ≈{' '}
                                        {(parseFloat(rawTotalQuantity) * subnetInfo.price).toFixed(
                                            4
                                        )}{' '}
                                        TAO equivalent
                                    </div>
                                )}

                            {/* Slider */}
                            <div className="relative mb-1">
                                <input
                                    type="range"
                                    min="0"
                                    max={maxSliderValue}
                                    value={sliderValue}
                                    onChange={handleSliderChange}
                                    className="bg-muted slider h-2 w-full cursor-pointer appearance-none rounded-lg"
                                    style={{
                                        background: `linear-gradient(to right, #f97316 0%, #f97316 ${
                                            (sliderValue / maxSliderValue) * 99.5 // this way the knob looks nicer
                                        }%, #374151 ${
                                            (sliderValue / maxSliderValue) * 99.5 // this way the knob looks nicer
                                        }%, #374151 100%)`,
                                    }}
                                />
                                <div className="text-muted-foreground mt-1 flex justify-between text-xs">
                                    <span>0%</span>
                                    <span className="flex items-center justify-center gap-1 italic">
                                        {sliderValue > 0 ? sliderValue.toFixed(0) + '%' : ''}
                                        {sliderValue > 98 && orderType === 'buy' ? (
                                            <ClickableInfoTooltip
                                                content="You are about to spend all of your available balance. Consider leaving some TAO for transaction fees."
                                                side="top"
                                                icon={
                                                    <FiAlertTriangle className="text-amber-500" />
                                                }
                                            />
                                        ) : null}
                                    </span>
                                    <span>{maxSliderValue.toFixed(0)}%</span>
                                </div>
                            </div>
                        </div>

                        {/* Running Time Section */}
                        <div className="border-b border-zinc-800 pb-1">
                            <div className="mb-2 flex items-center justify-between">
                                <span className="text-muted-foreground flex items-center text-xs">
                                    Running Time (5m - 24h)
                                    <ClickableInfoTooltip
                                        content="Total duration over which your order will be executed"
                                        side="top"
                                        icon={
                                            <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                        }
                                    />
                                </span>
                            </div>

                            {/* Hour and Minutes inputs */}
                            <div className="mb-2 flex items-center gap-3">
                                <div className="flex flex-1 items-center gap-1">
                                    <Input
                                        type="text"
                                        value={hours}
                                        onChange={handleHoursChange}
                                        className="back h-8 text-center"
                                        placeholder="0"
                                    />
                                    <span className="text-muted-foreground text-xs whitespace-nowrap">
                                        Hr(s)
                                    </span>
                                </div>
                                <div className="flex flex-1 items-center gap-1">
                                    <Input
                                        type="text"
                                        value={minutes}
                                        onChange={handleMinutesChange}
                                        className="h-8 text-center"
                                        placeholder="0"
                                    />
                                    <span className="text-muted-foreground text-xs whitespace-nowrap">
                                        Min(s)
                                    </span>
                                </div>
                            </div>

                            {/* Quick select buttons */}
                            <div className="flex gap-1">
                                {timePresets.map(preset => (
                                    <Button
                                        key={preset.label}
                                        variant="outline"
                                        size="sm"
                                        onClick={() => handleTimePresetClick(preset)}
                                        className="h-7 flex-1 text-xs"
                                    >
                                        {preset.label}
                                    </Button>
                                ))}
                            </div>
                        </div>

                        {/* Frequency Section */}
                        <div className="flex items-center justify-between border-b border-zinc-800 py-2">
                            <div className="text-muted-foreground flex items-center text-xs">
                                Frequency
                                <ClickableInfoTooltip
                                    content={
                                        <p className="max-w-xs">
                                            How often each sub-order will be executed
                                        </p>
                                    }
                                />
                            </div>
                            <div className="w-20">
                                <Select value={frequency} onValueChange={handleFrequencyChange}>
                                    <SelectTrigger className="h-7 text-xs">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {frequencyOptions.map(option => (
                                            <SelectItem key={option.value} value={option.value}>
                                                {option.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>

                        {/* Order Details */}
                        <div className="bg-muted/30 mt-3 rounded-lg p-2 text-xs">
                            <div className="mb-1 flex justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    Validator
                                    <ClickableInfoTooltip
                                        content={
                                            orderType === 'sell'
                                                ? `If you have balance in SN${subnetInfo.netuid}, you will be unstaking from the validator with the most amont of alpha.`
                                                : 'Validator that will be staked to.'
                                        }
                                    />
                                </span>
                                <span>
                                    {isValidatorLoading ? (
                                        <span className="flex items-center">
                                            <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                            Loading...
                                        </span>
                                    ) : (
                                        selectedValidator?.name || '-'
                                    )}
                                </span>
                            </div>
                            <div className="mb-1 flex justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    Qty (per Order)
                                    <ClickableInfoTooltip
                                        content={
                                            'Amount that will be traded in each individual order'
                                        }
                                    />
                                </span>
                                <span>
                                    {qtyPerSubOrder !== '-'
                                        ? parseFloat(qtyPerSubOrder).toFixed(8)
                                        : '-'}{' '}
                                    {orderType === 'sell' ? subnetInfo.symbol : <TaoSymbol />}
                                </span>
                            </div>

                            <div className="mb-1 flex justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    Total Orders
                                    <ClickableInfoTooltip
                                        content={
                                            'Total number of individual orders that will be executed'
                                        }
                                    />
                                </span>
                                <span>{totalOrders}</span>
                            </div>
                            <div className="mb-1 flex justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    Price Impact per Order
                                    <ClickableInfoTooltip
                                        content={
                                            'The price impact of each individual order. This is the difference between the current price and the price at which the order will be executed.'
                                        }
                                    />
                                </span>
                                <span className={getPriceImpactColor(priceImpact)}>
                                    {isNaN(priceImpact) ? '-' : priceImpact.toFixed(2) + '%'}
                                </span>
                            </div>

                            <div className="mb-1 flex justify-between">
                                <span className="text-muted-foreground flex items-center">
                                    Fees
                                    {totalFee > 0 && (
                                        <ClickableInfoTooltip
                                            content={
                                                <div className="rounded-md border border-[#334155] bg-[#0c101c] px-3 py-2 text-xs">
                                                    <div className="mb-2">
                                                        <b>
                                                            {orderType === 'buy'
                                                                ? 'Stake '
                                                                : 'Unstake '}
                                                            Fee:
                                                        </b>{' '}
                                                        {(
                                                            parseFloat(stakeFee.total || '0') *
                                                            totalOrders
                                                        ).toFixed(9)}{' '}
                                                        {orderType === 'buy'
                                                            ? 'TAO'
                                                            : subnetInfo.symbol}{' '}
                                                        total
                                                        <br />
                                                        <span className="text-muted-foreground">
                                                            Each trade pays an estimated fee of{' '}
                                                            {parseFloat(
                                                                stakeFee.total || '0'
                                                            ).toFixed(9)}{' '}
                                                            {orderType === 'buy'
                                                                ? 'TAO'
                                                                : subnetInfo.symbol}{' '}
                                                            per order × {totalOrders} orders. This
                                                            fee is paid to the AMM pool and may
                                                            change if the price changes.
                                                        </span>
                                                    </div>
                                                    <div className="mb-2">
                                                        <b>Network Fee:</b>{' '}
                                                        {(txnWeightFee * totalOrders).toFixed(9)}{' '}
                                                        TAO total
                                                        <br />
                                                        <span className="text-muted-foreground">
                                                            Each trade pays a network fee of{' '}
                                                            {txnWeightFee.toFixed(9)} TAO per order
                                                            × {totalOrders} orders. This fee is paid
                                                            to the chain for processing each
                                                            transaction.
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <b>Service Fee:</b> {serviceFee.toFixed(9)}{' '}
                                                        TAO
                                                        <br />
                                                        <span className="text-muted-foreground">
                                                            0.2% of total order size.
                                                        </span>
                                                    </div>

                                                    <br />
                                                    <div>
                                                        You are authorizing a transfer of{' '}
                                                        {totalFee.toFixed(9)} TAO to pre-fund the
                                                        proxy account for network fee and service
                                                        fee. The{' '}
                                                        {orderType === 'buy' ? 'stake' : 'unstake'}{' '}
                                                        fee will be paid in{' '}
                                                        {orderType === 'buy'
                                                            ? 'TAO'
                                                            : 'the subnet tokens'}
                                                        , which will automatically be deducted from
                                                        your orders.
                                                    </div>
                                                </div>
                                            }
                                            side="top"
                                            icon={
                                                <FiAlertTriangle className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                                            }
                                        />
                                    )}
                                </span>
                                <span>
                                    {stakeFee.isLoading ? (
                                        <span className="flex items-center">
                                            <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                            Calculating...
                                        </span>
                                    ) : stakeFee.total === 'Error' ? (
                                        'Error calculating fee'
                                    ) : totalFee > 0 ? (
                                        `${totalFee.toFixed(6)} TAO`
                                    ) : (
                                        '—'
                                    )}
                                </span>
                            </div>
                        </div>
                    </div>

                    {selectedAccount?.proxy && (
                        <div
                            className={`mt-2 text-center text-xs ${signerBalance < 0.001 ? 'text-red-400' : 'text-white'}`}
                        >
                            Signing account (
                            <AddressDisplay
                                address={selectedAccount.signer.address}
                                href={null}
                                avatar={false}
                                tag="none"
                            />
                            ): {signerBalance.toFixed(4)} TAO
                            {signerBalance < 0.001 && ' — insufficient for fees'}
                        </div>
                    )}

                    {/* Submit Button and Status */}
                    <div className="mt-4 space-y-2">
                        <Button
                            onClick={handleSubmitTWAPOrder}
                            disabled={
                                isSubmitting ||
                                !totalQuantity ||
                                parseFloat(totalQuantity) <= 0 ||
                                totalMinutes < 5 ||
                                totalOrders <= 0 ||
                                parseFloat(stakeFee.total || '0') <= 0 ||
                                serviceFee <= 0 ||
                                isValidatorLoading ||
                                isBalanceLoading ||
                                (!selectedValidator && !isValidatorLoading) ||
                                (orderType === 'sell' &&
                                    unstakeFromValidator === 'single' &&
                                    !selectedValidator) ||
                                (orderType === 'buy' && parseFloat(qtyPerSubOrder) < 0.0002) ||
                                (orderType === 'sell' &&
                                    parseFloat(qtyPerSubOrder) * subnetInfo.price < 0.0002)
                            }
                            className="w-full"
                        >
                            {isSubmitting ? (
                                <span className="flex items-center">
                                    <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                    Creating TWAP Order...
                                </span>
                            ) : !selectedValidator && !isValidatorLoading && !isBalanceLoading ? (
                                'Cannot Find a Validator'
                            ) : isValidatorLoading || isBalanceLoading ? (
                                'Loading...'
                            ) : orderType === 'buy' && parseFloat(qtyPerSubOrder) < 0.0002 ? (
                                'Min. Stake Amount per Order is 0.0002 TAO '
                            ) : orderType === 'sell' &&
                              parseFloat(qtyPerSubOrder) * subnetInfo.price < 0.0002 ? (
                                'Min. Unstake Amount per Order is 0.0002 TAO'
                            ) : (
                                `Create ${orderType === 'buy' ? 'Buy' : 'Sell'} TWAP Order`
                            )}
                        </Button>
                    </div>
                </>
            )}
        </div>
    );
}
