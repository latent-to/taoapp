'use client';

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
    removeLiquidityPosition,
    getCurrentPrice,
    modifyLiquidityPositionByAmounts,
    useTaoappValidatorAddress,
} from '@/lib/subtensor-utils';
import { fetchValidatorIdentities } from '@/lib/tao-api-service';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useWallet } from '@/context/wallet-context';
import type { TransactionStatus } from '@/lib/subtensor-utils';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { LiquidityPosition } from '@/components/liquidity/SubnetLiquidity';

// Extracted reusable modules
import { useLiquidityChart } from '@/components/liquidity/hooks/useLiquidityChart';
import { usePriceRange } from '@/components/liquidity/hooks/usePriceRange';
import { useTransactionAlerts } from '@/components/liquidity/hooks/useTransactionAlerts';
import { LiquidityChart } from '@/components/liquidity/LiquidityChart';
import { PositionInfo } from '@/components/liquidity/PositionInfo';
import { DepositInputs } from '@/components/liquidity/DepositInputs';
import { ValidatorIdentity } from '@/types';
import { USER_DATA_ERROR, logDataError } from '@/lib/data-error';
import { useAddressLabel } from '@/components/ui/address-name-tag';

interface ModifyLiquidityPositionDialogProps {
    isOpen: boolean;
    onClose: () => void;
    position: LiquidityPosition | null;
    currentPrice: number;
}

export function ModifyLiquidityPositionDialog({
    isOpen,
    onClose,
    position,
    currentPrice: initialCurrentPrice,
}: ModifyLiquidityPositionDialogProps) {
    const [depositTao, setDepositTao] = useState<string>('0.00');
    const [depositAlpha, setDepositAlpha] = useState<string>('0.00');
    const [ckTaoBalance, setCkTaoBalance] = useState<number>(0);
    const [ckAlphaBalance, setCkAlphaBalance] = useState<number>(0);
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

    const [isClosing, setIsClosing] = useState(false);
    const [closingStatus, setClosingStatus] = useState<TransactionStatus>('idle');
    const [isModifying, setIsModifying] = useState(false);
    const [modifyingStatus, setModifyingStatus] = useState<TransactionStatus>('idle');
    const [isMobile, setIsMobile] = useState(false);
    const [currentPrice, setCurrentPrice] = useState<number>(initialCurrentPrice);

    const { api } = useSubtensorApi();
    const { selectedAccount } = useWallet();
    const [priceLoadFailed, setPriceLoadFailed] = useState(false);
    const [balancesLoadFailed, setBalancesLoadFailed] = useState(false);
    const { data: taoAppValidatorAddress } = useTaoappValidatorAddress();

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

    // Use extracted hooks
    const { timeRange, setTimeRange, chartData, isLoadingChart, priceBounds } = useLiquidityChart({
        netuid: position?.netuid || 0,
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
        initialMin: position?.tickLowPrice,
        initialMax:
            position?.tickHighPrice && position.tickHighPrice <= 18446000000000000
                ? position.tickHighPrice
                : undefined,
        chartPriceBounds: priceBounds,
    });

    const { alerts, showAlert, hideAlert, clearTransactionAlerts } = useTransactionAlerts();

    // Fetch current price every minute
    useEffect(() => {
        if (!api || !isOpen || !position) return;

        const fetchPrice = async () => {
            try {
                const price = await getCurrentPrice(api, position.netuid);
                setCurrentPrice(price);
                setPriceLoadFailed(false);
            } catch (error) {
                setPriceLoadFailed(true);
                logDataError(error, `SN${position.netuid} price`);
            }
        };

        // Fetch immediately
        fetchPrice();

        // Then fetch every minute
        const interval = setInterval(fetchPrice, 60000);

        return () => clearInterval(interval);
    }, [api, position?.netuid, isOpen]);

    // Initialize form values when position changes
    useEffect(() => {
        if (position) {
            setDepositTao(position.taoAmount.toString());
            setDepositAlpha(position.alphaAmount.toString());
        }
    }, [position]);

    // Determine which deposits are allowed based on price position
    const isPriceBelowRange = currentPrice < parseFloat(minPrice);
    const isPriceAboveRange = currentPrice > parseFloat(maxPrice);

    // Fetch coldkey balance
    useEffect(() => {
        async function fetchBalance() {
            if (!api || !position?.coldkey) {
                setCkTaoBalance(0);
                setCkAlphaBalance(0);
                setValidatorAddress('');
                setValidatorName('');
                return;
            }

            try {
                const [balance, stakeInfo, validatorIdentities] = await Promise.all([
                    getColdkeyBalance(api, position.coldkey),
                    getStakeInfoForColdkey(api, position.coldkey),
                    fetchValidatorIdentities(),
                ]);
                setCkTaoBalance(balance + position.taoAmount);
                setBalancesLoadFailed(false);

                // Find the largest stake from other subnets
                const largest = stakeInfo
                    .filter((s: any) => s.netuid === position.netuid)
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
    }, [api, position?.coldkey]);

    // Reusable transaction handler to avoid code duplication
    const handleTransaction = async (
        actionName: string,
        successMessage: string,
        errorMessage: string,
        setLoading: (loading: boolean) => void,
        setStatus: (status: TransactionStatus) => void,
        transactionFn: () => Promise<string>
    ) => {
        if (!position || !api || !selectedAccount) {
            console.error(`Missing required data for ${actionName}`);
            return;
        }

        setLoading(true);
        clearTransactionAlerts();

        try {
            await transactionFn();
        } catch (error: any) {
            console.error(`Error ${actionName}:`, error);
        } finally {
            setLoading(false);
        }
    };

    // Status change handler shared by all transactions
    const createStatusChangeHandler = (
        successMessage: string,
        errorMessage: string,
        setStatus: (status: TransactionStatus) => void
    ) => {
        return (status: TransactionStatus, message?: string) => {
            setStatus(status);
            clearTransactionAlerts();

            switch (status) {
                case 'preparing':
                    showAlert(
                        'warning',
                        'Preparing Transaction',
                        'Setting up transaction parameters...'
                    );
                    break;
                case 'signing':
                    showAlert(
                        'warning',
                        'Waiting to Sign',
                        'Please approve the transaction in your wallet extension'
                    );
                    break;
                case 'broadcasting':
                    showAlert('warning', 'Transaction Sent', 'Confirming in 2 to 12 seconds...');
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
                        successMessage,
                        `Your liquidity position has been successfully ${successMessage.toLowerCase()}`
                    );
                    if (successAudioRef.current) {
                        successAudioRef.current.play().catch(err => {
                            console.warn('Could not play success sound:', err);
                        });
                    }

                    setTimeout(() => {
                        onClose();
                    }, 4500);

                    break;
                case 'error':
                    showAlert('error', 'Transaction Failed', message || errorMessage);
                    break;
            }
        };
    };

    const handleModifyPosition = async () => {
        await handleTransaction(
            'modifying position',
            'Position Modified',
            'Failed to modify position',
            setIsModifying,
            setModifyingStatus,
            () =>
                modifyLiquidityPositionByAmounts(
                    api!,
                    position!.netuid,
                    validatorAddress,
                    position!,
                    parseFloat(depositTao),
                    parseFloat(depositAlpha),
                    {
                        account: selectedAccount!,
                        onStatusChange: createStatusChangeHandler(
                            'Position Modified',
                            'There was an error modifying your position',
                            setModifyingStatus
                        ),
                    }
                )
        );
    };

    const handleClosePosition = async () => {
        if (!taoAppValidatorAddress) {
            console.error('TAO.app validator address not found');
            return;
        }
        await handleTransaction(
            'closing position',
            'Position Closed',
            'Failed to close position',
            setIsClosing,
            setClosingStatus,
            () =>
                removeLiquidityPosition(
                    api!,
                    position!.netuid,
                    position!.id,
                    {
                        account: selectedAccount!,
                        onStatusChange: createStatusChangeHandler(
                            'Position Closed',
                            'There was an error closing your position',
                            setClosingStatus
                        ),
                    },
                    taoAppValidatorAddress
                )
        );
    };

    if (!position) return null;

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
                                Please use a desktop browser to modify liquidity positions.
                            </p>
                            <Button onClick={onClose} className="mt-6" variant="outline">
                                Close
                            </Button>
                        </div>
                    </DialogContent>
                ) : (
                    <DialogContent className="!h-[80vh] !max-h-[80vh] !w-[50vw] !max-w-[50vw] overflow-y-auto p-6">
                        <DialogHeader>
                            <DialogTitle className="text-base font-semibold">
                                Modify Position #{position.id}
                            </DialogTitle>
                            <DialogDescription className="text-muted-foreground text-xs">
                                To change a position's price range, remove your liquidity and create
                                a new position. Removing and modifying liquidity withdraws your
                                tokens and earned fees to your wallet. The platform, TAOApp, does
                                not charge a fee for adding, modifying, or removing liquidity.
                            </DialogDescription>
                        </DialogHeader>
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
                                onMouseMove={() => {}}
                                onMouseUp={() => {}}
                                onStartDragging={() => {}}
                                enableDragging={false}
                            />

                            {/* Controls Section */}
                            <div className="grid grid-cols-2 gap-4">
                                <PositionInfo
                                    netuid={position.netuid}
                                    taoAmount={position.taoAmount}
                                    alphaAmount={position.alphaAmount}
                                    feesTao={position.feesTao}
                                    feesAlpha={position.feesAlpha}
                                    currentPrice={currentPrice}
                                />

                                <DepositInputs
                                    netuid={position.netuid}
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

                            {!priceRangeValid && (
                                <div className="text-down mt-2 text-center text-xs">
                                    Min price must be less than max price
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
                                    className="h-10 flex-1 border-gray-600 text-sm font-medium text-gray-400 transition-colors duration-150"
                                    style={{
                                        backgroundColor: '#23272f',
                                        color: '#b0b6c3',
                                        borderColor: '#3a3f4b',
                                    }}
                                    onMouseEnter={e => {
                                        e.currentTarget.style.backgroundColor = '#2d323c';
                                    }}
                                    onMouseLeave={e => {
                                        e.currentTarget.style.backgroundColor = '#23272f';
                                    }}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    className="h-10 flex-1 text-sm font-medium transition-colors duration-150"
                                    style={{
                                        backgroundColor: priceRangeValid ? '#3b82f6' : '#1e293b',
                                        color: priceRangeValid ? '#fff' : '#64748b',
                                    }}
                                    disabled={
                                        !priceRangeValid ||
                                        isModifying ||
                                        priceLoadFailed ||
                                        balancesLoadFailed ||
                                        parseFloat(depositTao) > ckTaoBalance ||
                                        parseFloat(depositAlpha) > ckAlphaBalance
                                    }
                                    onClick={handleModifyPosition}
                                    onMouseEnter={e => {
                                        if (priceRangeValid) {
                                            e.currentTarget.style.backgroundColor = '#2563eb';
                                        }
                                    }}
                                    onMouseLeave={e => {
                                        if (priceRangeValid) {
                                            e.currentTarget.style.backgroundColor = '#3b82f6';
                                        }
                                    }}
                                >
                                    {isModifying ? (
                                        <div className="flex items-center gap-2">
                                            <span>
                                                {modifyingStatus === 'signing'
                                                    ? 'Signing...'
                                                    : modifyingStatus === 'broadcasting'
                                                      ? 'Broadcasting...'
                                                      : 'Modifying...'}
                                            </span>
                                        </div>
                                    ) : parseFloat(depositTao) > ckTaoBalance ||
                                      parseFloat(depositAlpha) > ckAlphaBalance ? (
                                        'Insufficient Balance'
                                    ) : (
                                        'Modify'
                                    )}
                                </Button>
                                <Button
                                    className="h-10 flex-1 border-gray-700 text-sm font-medium transition-colors duration-150"
                                    variant="outline"
                                    style={{
                                        backgroundColor:
                                            position.feesTao === 0 && position.feesAlpha === 0
                                                ? '#b91c1c'
                                                : '#6d28d9',
                                        color: '#fff',
                                        borderColor: '#3a3f4b',
                                    }}
                                    disabled={isClosing || !taoAppValidatorAddress}
                                    onClick={handleClosePosition}
                                    onMouseEnter={e => {
                                        if (position.feesTao === 0 && position.feesAlpha === 0) {
                                            e.currentTarget.style.backgroundColor = '#991b1b';
                                        } else {
                                            e.currentTarget.style.backgroundColor = '#7c3aed';
                                        }
                                    }}
                                    onMouseLeave={e => {
                                        if (position.feesTao === 0 && position.feesAlpha === 0) {
                                            e.currentTarget.style.backgroundColor = '#b91c1c';
                                        } else {
                                            e.currentTarget.style.backgroundColor = '#6d28d9';
                                        }
                                    }}
                                >
                                    {isClosing ? (
                                        <div className="flex items-center gap-2">
                                            <span>
                                                {closingStatus === 'signing'
                                                    ? 'Signing...'
                                                    : closingStatus === 'broadcasting'
                                                      ? 'Broadcasting...'
                                                      : 'Closing...'}
                                            </span>
                                        </div>
                                    ) : position.feesTao === 0 && position.feesAlpha === 0 ? (
                                        'Close'
                                    ) : (
                                        'Claim & Close'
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
