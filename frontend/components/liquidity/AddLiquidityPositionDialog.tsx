'use client';

/**
 * Add Liquidity Position Dialog
 * Leverages refactored, reusable modules from ModifyLiquidityPositionDialog:
 * - useLiquidityChart: Chart data management
 * - usePriceRange: Price range state and validation
 * - useTransactionAlerts: Alert system
 * - LiquidityChart: Chart visualization
 * - PriceRangeInputs: Price bound inputs
 * - DepositInputs: Token deposit inputs
 *
 * This demonstrates DRY principles and code reusability across similar features.
 */

import React, { useState, useEffect, useRef } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
    getColdkeyBalance,
    getStakeInfoForColdkey,
    getCurrentPrice,
    addLiquidityPosition,
    useTaoappValidatorAddress,
} from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useWallet } from '@/context/wallet-context';
import type { TransactionStatus } from '@/lib/subtensor-utils';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { MdLightbulbOutline } from 'react-icons/md';

// Extracted reusable modules (shared with ModifyLiquidityPositionDialog)
import { useLiquidityChart } from './hooks/useLiquidityChart';
import { usePriceRange } from './hooks/usePriceRange';
import { useTransactionAlerts } from './hooks/useTransactionAlerts';
import { LiquidityChart } from './LiquidityChart';
import { PriceRangeInputs } from './PriceRangeInputs';
import { DepositInputs } from './DepositInputs';
import { fetchValidatorIdentities } from '@/lib/tao-api-service';
import { ValidatorIdentity } from '@/types';
import { USER_DATA_ERROR, logDataError } from '@/lib/data-error';
import { useAddressLabel } from '@/components/ui/address-name-tag';

interface AddLiquidityPositionDialogProps {
    isOpen: boolean;
    onClose: () => void;
    netuid: number;
    currentPrice: number;
}

export function AddLiquidityPositionDialog({
    isOpen,
    onClose,
    netuid,
    currentPrice: initialCurrentPrice,
}: AddLiquidityPositionDialogProps) {
    const [depositTao, setDepositTao] = useState<string>('');
    const [depositAlpha, setDepositAlpha] = useState<string>('');
    const [ckTaoBalance, setCkTaoBalance] = useState<number>(0);
    const [ckAlphaBalance, setCkAlphaBalance] = useState<number>(0);
    // hotkey address of validator where the alpha is staked
    // if multiple validators, use the one with the most stake that is not TAO.app
    const [validatorAddress, setValidatorAddress] = useState<string>('');
    const [validatorName, setValidatorName] = useState<string>('');
    // A validator without an on-chain identity falls back to its account label, if any.
    const { data: validatorLabel } = useAddressLabel(
        validatorName === validatorAddress ? validatorAddress : ''
    );
    const validatorDisplayName =
        validatorName === validatorAddress
            ? (validatorLabel?.label ?? validatorName)
            : validatorName;
    const [isAdding, setIsAdding] = useState(false);
    const [addingStatus, setAddingStatus] = useState<TransactionStatus>('idle');
    const [currentPrice, setCurrentPrice] = useState<number>(initialCurrentPrice);
    const [isMobile, setIsMobile] = useState(false);

    const { api } = useSubtensorApi();
    const [priceLoadFailed, setPriceLoadFailed] = useState(false);
    const [balancesLoadFailed, setBalancesLoadFailed] = useState(false);

    const { selectedAccount, accounts: walletAccounts } = useWallet();

    const successAudioRef = useRef<HTMLAudioElement | null>(null);

    // Initialize audio on component mount
    useEffect(() => {
        successAudioRef.current = new Audio('/sounds/success-ding.mp3');

        return () => {
            if (successAudioRef.current) {
                successAudioRef.current.pause();
                successAudioRef.current = null;
            }
        };
    }, []);

    // Detect mobile
    useEffect(() => {
        const checkMobile = () => {
            setIsMobile(window.innerWidth < 768);
        };
        checkMobile();
        window.addEventListener('resize', checkMobile);
        return () => window.removeEventListener('resize', checkMobile);
    }, []);

    // Use extracted hooks (same as ModifyLiquidityPositionDialog)
    const { timeRange, setTimeRange, chartData, isLoadingChart, priceBounds } = useLiquidityChart({
        netuid,
        currentPrice,
        isOpen,
    });

    const {
        minPrice,
        maxPrice,
        setMinPrice,
        setMaxPrice,
        priceRangeValid,
        isDraggingMin,
        isDraggingMax,
        handleMouseMove,
        startDragging,
        stopDragging,
    } = usePriceRange({
        // For new positions, initialize with suggested range around current price
        initialMin: Math.ceil(currentPrice * 0.9 * 10000) / 10000,
        initialMax: Math.floor(currentPrice * 1.1 * 10000) / 10000,
        chartPriceBounds: priceBounds,
    });

    const { alerts, showAlert, hideAlert, clearTransactionAlerts } = useTransactionAlerts();
    const { data: taoAppValidatorAddress } = useTaoappValidatorAddress();

    // Fetch current price every minute
    useEffect(() => {
        if (!api || !isOpen) return;

        const fetchPrice = async () => {
            try {
                const price = await getCurrentPrice(api, netuid);
                setCurrentPrice(price);
                setPriceLoadFailed(false);
            } catch (error) {
                setPriceLoadFailed(true);
                logDataError(error, `SN${netuid} price`);
            }
        };

        // Fetch immediately
        fetchPrice();

        // Then fetch every minute
        const interval = setInterval(fetchPrice, 60000);

        return () => clearInterval(interval);
    }, [api, netuid, isOpen]);

    useEffect(() => {
        async function fetchBalance() {
            if (!api || !selectedAccount?.address) {
                setCkTaoBalance(0);
                setCkAlphaBalance(0);
                setValidatorAddress('');
                setValidatorName('');
                return;
            }

            try {
                const [balance, stakeInfo, validatorIdentities] = await Promise.all([
                    getColdkeyBalance(api, selectedAccount.address),
                    getStakeInfoForColdkey(api, selectedAccount.address),
                    fetchValidatorIdentities(),
                ]);
                setCkTaoBalance(balance);
                setBalancesLoadFailed(false);

                const largest = stakeInfo
                    .filter((s: any) => s.netuid === netuid)
                    .sort((a: any, b: any) => b.stake - a.stake)[0];
                if (largest) {
                    setCkAlphaBalance(largest.stake);
                    setValidatorAddress(largest.validator);
                    setValidatorName(
                        validatorIdentities.find(
                            (v: ValidatorIdentity) => v.hotkey === largest.validator
                        )?.name || largest.validator
                    );
                }
            } catch (error) {
                setBalancesLoadFailed(true);
                logDataError(error, 'wallet balances');
            }
        }

        fetchBalance();
    }, [api, selectedAccount?.address]);

    // Determine which deposits are allowed based on price position
    const isPriceBelowRange = currentPrice < parseFloat(minPrice);
    const isPriceAboveRange = currentPrice > parseFloat(maxPrice);
    const isPriceInRange = !isPriceBelowRange && !isPriceAboveRange;

    // Auto-set deposits to 0 when price is out of range
    useEffect(() => {
        if (isPriceBelowRange) {
            // Below range: 100% Alpha, 0% TAO
            setDepositTao('0');
        } else if (isPriceAboveRange) {
            // Above range: 100% TAO, 0% Alpha
            setDepositAlpha('0');
        }
    }, [isPriceBelowRange, isPriceAboveRange]);

    // Validation for add button
    const canAddPosition = () => {
        // No position without a real price and real balances to size it against.
        if (priceLoadFailed || balancesLoadFailed) return false;
        if (!priceRangeValid) return false;

        const tao = parseFloat(depositTao);
        const alpha = parseFloat(depositAlpha);

        // Determine what deposits are required based on price position
        if (isPriceBelowRange) {
            // Below range: only Alpha needed
            if (isNaN(alpha) || alpha <= 0) return false;
            if (alpha > ckAlphaBalance) return false;
        } else if (isPriceAboveRange) {
            // Above range: only TAO needed
            if (isNaN(tao) || tao <= 0) return false;
            if (tao > ckTaoBalance) return false;
        } else {
            // In range: both tokens needed
            if (isNaN(tao) && isNaN(alpha)) return false;
            if (tao <= 0 && alpha <= 0) return false;
            // Check balances only for non-zero deposits
            if (!isNaN(tao) && tao > 0 && tao > ckTaoBalance) return false;
            if (!isNaN(alpha) && alpha > 0 && alpha > ckAlphaBalance) return false;
        }

        return true;
    };

    const handleAddPosition = async () => {
        if (!api || !selectedAccount) {
            showAlert('error', 'Wallet Not Connected', 'Please connect your wallet to continue');
            return;
        }

        if (isPriceAboveRange && !validatorAddress && taoAppValidatorAddress) {
            setValidatorAddress(taoAppValidatorAddress);
        } else if (!validatorAddress) {
            showAlert('error', 'No Validator Selected', 'Please stake to a validator first');
            return;
        }

        setIsAdding(true);
        clearTransactionAlerts();

        try {
            const taoAmount = parseFloat(depositTao) || 0;
            const alphaAmount = parseFloat(depositAlpha) || 0;
            const minPriceNum = parseFloat(minPrice);
            const maxPriceNum = parseFloat(maxPrice);

            const txHash = await addLiquidityPosition(
                api,
                validatorAddress,
                netuid,
                minPriceNum,
                maxPriceNum,
                taoAmount,
                alphaAmount,
                {
                    account: selectedAccount,
                    allAccounts: walletAccounts,
                    onStatusChange: (status, message) => {
                        setAddingStatus(status);

                        // Clear existing transaction alerts before showing new ones
                        clearTransactionAlerts();

                        if (status === 'signing') {
                            showAlert(
                                'warning',
                                'Waiting to Sign',
                                'Please approve the transaction in your wallet extension'
                            );
                        } else if (status === 'broadcasting') {
                            showAlert(
                                'warning',
                                'Transaction Sent',
                                'Confirming in 2 to 12 seconds...'
                            );
                        } else if (status === 'inBlock') {
                            showAlert(
                                'warning',
                                'Transaction In Block',
                                message || 'Included in a block — waiting for finalization...'
                            );
                        } else if (status === 'finalized') {
                            showAlert(
                                'success',
                                'Position Created',
                                'Your liquidity position has been successfully created'
                            );
                            if (successAudioRef.current) {
                                successAudioRef.current.play().catch(err => {
                                    console.warn('Could not play success sound:', err);
                                });
                            }

                            setTimeout(() => {
                                onClose();
                            }, 4500);
                        } else if (status === 'error') {
                            showAlert(
                                'error',
                                'Transaction Failed',
                                message || 'Failed to add liquidity position'
                            );
                        }
                    },
                }
            );

            console.log('Transaction hash:', txHash);
        } catch (error: any) {
            console.error('Error adding position:', error);
        } finally {
            setIsAdding(false);
        }
    };

    return (
        <>
            {/* Transaction alerts container - outside Dialog for proper z-index */}
            <div className="fixed top-4 right-8 z-[99999] flex max-w-md flex-col items-end space-y-3">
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

            <Dialog open={isOpen} onOpenChange={onClose}>
                {isMobile ? (
                    <DialogContent className="p-6">
                        <DialogHeader>
                            <DialogTitle className="text-md font-semibold">
                                Desktop Required
                            </DialogTitle>
                        </DialogHeader>
                        <div className="py-8 text-center">
                            <p className="text-muted-foreground text-sm">
                                Please use a desktop browser to add liquidity positions.
                            </p>
                            <Button onClick={onClose} className="mt-6" variant="outline">
                                Close
                            </Button>
                        </div>
                    </DialogContent>
                ) : (
                    <DialogContent className="!h-[80vh] !max-h-[80vh] !w-[60vw] !max-w-[60vw] overflow-y-auto p-6">
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
                                Add Liquidity Position
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <div
                                                className="cursor-help"
                                                style={{
                                                    animation:
                                                        'pulse-lightbulb 3s ease-in-out infinite',
                                                }}
                                            >
                                                <MdLightbulbOutline className="size-icon-lg text-warning" />
                                            </div>
                                        </TooltipTrigger>
                                        <TooltipContent
                                            side="bottom"
                                            className="max-w-md border border-blue-500/30 bg-gradient-to-br from-gray-900 to-gray-950 p-4 text-xs shadow-xl"
                                        >
                                            <div className="mb-3 flex items-center gap-2 border-b border-blue-500/20 pb-2">
                                                <div className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-500/10">
                                                    <span className="text-sm">💡</span>
                                                </div>
                                                <span className="font-semibold text-blue-400">
                                                    Liquidity Provider Tips
                                                </span>
                                            </div>
                                            <div className="space-y-2.5">
                                                <div className="flex gap-2">
                                                    <span className="mt-0.5 text-green-400">•</span>
                                                    <span className="text-gray-300">
                                                        Your liquidity will be{' '}
                                                        <span className="font-medium text-green-400">
                                                            active
                                                        </span>{' '}
                                                        when price is within your range
                                                    </span>
                                                </div>
                                                <div className="flex gap-2">
                                                    <span className="mt-0.5 text-amber-400">•</span>
                                                    <span className="text-gray-300">
                                                        You earn fees{' '}
                                                        <span className="font-medium text-amber-400">
                                                            proportional
                                                        </span>{' '}
                                                        to your share of liquidity in the range
                                                    </span>
                                                </div>
                                                <div className="flex gap-2">
                                                    <span className="mt-0.5 text-blue-400">•</span>
                                                    <span className="text-gray-300">
                                                        <span className="font-medium text-blue-400">
                                                            Wider ranges
                                                        </span>{' '}
                                                        = more consistent fees but lower
                                                        concentration
                                                    </span>
                                                </div>
                                                <div className="flex gap-2">
                                                    <span className="mt-0.5 text-purple-400">
                                                        •
                                                    </span>
                                                    <span className="text-gray-300">
                                                        <span className="font-medium text-purple-400">
                                                            Narrower ranges
                                                        </span>{' '}
                                                        = higher fees when active but less likely
                                                        for price to stay in range consistently
                                                    </span>
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </DialogTitle>
                            <DialogDescription className="text-muted-foreground mb-0 text-xs">
                                Use the sliders on the right to set your price range and deposit
                                amounts to provide liquidity. The platform, TAOApp, does not charge
                                a fee for adding, modifying, or removing liquidity.
                            </DialogDescription>
                        </DialogHeader>
                        <style jsx>{`
                            @keyframes pulse-lightbulb {
                                0%,
                                100% {
                                    opacity: 0.7;
                                    transform: scale(1);
                                }
                                50% {
                                    opacity: 1;
                                    transform: scale(1.1);
                                }
                            }
                        `}</style>

                        <div className="space-y-3">
                            {/* Reusable Chart Component */}
                            <LiquidityChart
                                chartData={chartData}
                                isLoadingChart={isLoadingChart}
                                timeRange={timeRange}
                                onTimeRangeChange={setTimeRange}
                                currentPrice={currentPrice}
                                minPrice={minPrice}
                                maxPrice={maxPrice}
                                priceBounds={priceBounds}
                                isDraggingMin={isDraggingMin}
                                isDraggingMax={isDraggingMax}
                                onMouseMove={e => {
                                    if (e.currentTarget instanceof HTMLElement) {
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const chartHeight = rect.height;
                                        handleMouseMove(e, chartHeight);
                                    }
                                }}
                                onMouseUp={stopDragging}
                                onStartDragging={startDragging}
                            />

                            {/* Controls Section */}
                            <div className="grid grid-cols-2 gap-3">
                                {/* Reusable Price Range Inputs */}
                                <PriceRangeInputs
                                    minPrice={minPrice}
                                    maxPrice={maxPrice}
                                    onMinPriceChange={setMinPrice}
                                    onMaxPriceChange={setMaxPrice}
                                    currentPrice={currentPrice}
                                />

                                {/* Reusable Deposit Inputs */}
                                <DepositInputs
                                    netuid={netuid}
                                    depositTao={depositTao}
                                    depositAlpha={depositAlpha}
                                    onDepositTaoChange={setDepositTao}
                                    onDepositAlphaChange={setDepositAlpha}
                                    taoBalance={ckTaoBalance}
                                    alphaBalance={ckAlphaBalance}
                                    validatorName={validatorDisplayName}
                                    validatorAddress={validatorAddress}
                                    currentPrice={currentPrice}
                                    taoDisabled={isPriceBelowRange}
                                    alphaDisabled={isPriceAboveRange}
                                />
                            </div>

                            {/* Validation messages */}
                            {!priceRangeValid && (
                                <div className="text-down mt-2 text-center text-xs">
                                    Min price must be less than max price and greater than 0
                                </div>
                            )}

                            {/* {isPriceBelowRange && (
                        <div className="mt-2 text-center text-xs text-blue-400">
                            Price is below range - position will be 100% Alpha tokens
                        </div>
                    )}

                    {isPriceAboveRange && (
                        <div className="mt-2 text-center text-xs text-blue-400">
                            Price is above range - position will be 100% TAO tokens
                        </div>
                    )} */}

                            {priceRangeValid && parseFloat(depositTao) > ckTaoBalance && (
                                <div className="text-down mt-2 text-center text-xs">
                                    Insufficient TAO balance
                                </div>
                            )}

                            {(priceLoadFailed || balancesLoadFailed) && (
                                <p className="text-muted-foreground mt-2 text-center text-xs">
                                    {USER_DATA_ERROR}
                                </p>
                            )}

                            {/* Action Buttons */}
                            <div className="flex gap-3 pt-3">
                                <Button
                                    variant="outline"
                                    onClick={onClose}
                                    className="h-10 flex-1 border-gray-600 text-sm font-medium text-gray-400 hover:bg-gray-800"
                                    style={{
                                        backgroundColor: '#23272f',
                                        color: '#b0b6c3',
                                        borderColor: '#3a3f4b',
                                    }}
                                    disabled={isAdding}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    className="h-10 flex-1 text-sm font-medium"
                                    style={{
                                        backgroundColor: canAddPosition() ? '#10b981' : '#1e293b',
                                        color: canAddPosition() ? '#fff' : '#64748b',
                                    }}
                                    disabled={!canAddPosition() || isAdding}
                                    onClick={handleAddPosition}
                                >
                                    {isAdding ? (
                                        <div className="flex items-center gap-2">
                                            <span>
                                                {addingStatus === 'signing'
                                                    ? 'Signing...'
                                                    : addingStatus === 'broadcasting'
                                                      ? 'Broadcasting...'
                                                      : 'Adding...'}
                                            </span>
                                        </div>
                                    ) : (
                                        'Add Liquidity'
                                    )}
                                </Button>
                            </div>
                        </div>
                    </DialogContent>
                )}
            </Dialog>
        </>
    );
}
