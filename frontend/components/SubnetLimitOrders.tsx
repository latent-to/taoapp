'use client';

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { TaoSymbol } from '@/components/ui/tao-symbol';
import { Input } from '@/components/ui/input';
import { AllocationPosition, SubnetScreenerItem } from '@/types';
import { FiLoader, FiAlertTriangle, FiInfo, FiAlertCircle } from 'react-icons/fi';
import { useWallet } from '@/context/wallet-context';
import { getColdkeyBalance } from '@/lib/subtensor-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { usePlausible } from 'next-plausible';
import { SubnetSwapEvents } from '@/types/analytics';
import { fetchColdkeyPortfolioAllocation } from '@/lib/tao-api-service';
import {
    getEstimatedStakeFee,
    raoToTao,
    addLimitOrder,
    getSubnetEnabledLiquidity,
    useTaoappValidatorAddress,
} from '@/lib/subtensor-utils';
import { useSubnetContext } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

interface SubnetLimitOrdersProps {
    subnetInfo: SubnetScreenerItem;
}

interface SubnetValidator {
    hotkey: string;
    name: string;
    stake: number;
}

export default function SubnetLimitOrders({ subnetInfo }: SubnetLimitOrdersProps) {
    const { selectedAccount } = useWallet();
    const { api } = useSubtensorApi();

    const [availableBalance, setAvailableBalance] = useState<number>(0);
    const [isBalanceLoading, setIsBalanceLoading] = useState<boolean>(false);
    const [orderType, setOrderType] = useState<'buy' | 'sell'>('buy');

    const [quantity, setQuantity] = useState<string>('');
    const [limitPrice, setLimitPrice] = useState<string>((subnetInfo.price * 0.95).toFixed(4));
    const [isPriceDirty, setIsPriceDirty] = useState<boolean>(false);
    const [sliderValue, setSliderValue] = useState<number>(0); // 0-100 percentage
    const [subnetValidators, setSubnetValidators] = useState<SubnetValidator[]>([]);
    const { data: taoAppValidatorAddress } = useTaoappValidatorAddress();
    const [selectedValidator, setSelectedValidator] = useState<string>(
        taoAppValidatorAddress || ''
    );
    const [estimatedFee, setEstimatedFee] = useState<string>('0');

    // Liquidity check state
    const [isLiquidityEnabled, setIsLiquidityEnabled] = useState<boolean | null>(null);
    const [isLiquidityLoading, setIsLiquidityLoading] = useState<boolean>(true);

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

    const { subnetScreenerItems, refreshSubnets, isRefreshing, lastUpdated } = useSubnetContext();

    const liveSubnetInfo =
        subnetScreenerItems.find(s => s.netuid === subnetInfo.netuid) || subnetInfo;

    const plausible = usePlausible<SubnetSwapEvents>();

    useEffect(() => {
        if (taoAppValidatorAddress) {
            setSelectedValidator(taoAppValidatorAddress);
        }
    }, [taoAppValidatorAddress]);

    // Check if liquidity is enabled for this subnet
    useEffect(() => {
        let isMounted = true;

        const checkLiquidityEnabled = async () => {
            if (liveSubnetInfo.netuid == null || liveSubnetInfo.netuid === -1 || !api) {
                if (isMounted) {
                    setIsLiquidityEnabled(false);
                    setIsLiquidityLoading(false);
                }
                return;
            }

            try {
                const enabled = await getSubnetEnabledLiquidity(api, liveSubnetInfo.netuid);
                console.log('enabled', enabled);
                if (isMounted) {
                    setIsLiquidityEnabled(enabled);
                    setIsLiquidityLoading(false);
                }
            } catch (error) {
                console.error('Error checking liquidity status:', error);
                if (isMounted) {
                    setIsLiquidityEnabled(false);
                    setIsLiquidityLoading(false);
                }
            }
        };

        checkLiquidityEnabled();

        return () => {
            isMounted = false;
        };
    }, [liveSubnetInfo.netuid, api]);

    // Fetch available balance
    useEffect(() => {
        if (!selectedAccount?.address || !api) {
            setAvailableBalance(0);
            setIsBalanceLoading(false);
            return;
        }

        const fetchAvailableBalance = async () => {
            setIsBalanceLoading(true);
            try {
                if (orderType === 'buy') {
                    const balance = await getColdkeyBalance(api, selectedAccount.address);
                    setAvailableBalance(balance);
                } else {
                    setAvailableBalance(subnetValidators[0]?.stake || 0);
                }
            } catch (error) {
                console.error('Error fetching available balance:', error);
            } finally {
                setIsBalanceLoading(false);
            }
        };

        fetchAvailableBalance();
        const intervalId = setInterval(fetchAvailableBalance, 30000);
        return () => clearInterval(intervalId);
    }, [selectedAccount?.address, orderType, subnetValidators, api]);

    // Update total quantity when slider changes
    useEffect(() => {
        if (sliderValue !== null && !isNaN(sliderValue)) {
            const calculatedAmount = (availableBalance * sliderValue) / 100;
            const newAmount =
                calculatedAmount === 0
                    ? ''
                    : calculatedAmount
                          .toFixed(8)
                          .replace(/\.0+$/, '')
                          .replace(/(\.[0-9]*[1-9])0+$/, '$1');
            setQuantity(newAmount);
        }
    }, [sliderValue, availableBalance]);

    // When orderType changes, set default price only if not dirty
    useEffect(() => {
        if (!isPriceDirty) {
            setLimitPrice(
                orderType === 'buy'
                    ? (liveSubnetInfo.price * 0.95).toFixed(4)
                    : (liveSubnetInfo.price * 1.05).toFixed(4)
            );
        }
        // Reset dirty flag if we set the default
        setIsPriceDirty(false);
    }, [orderType]);

    useEffect(() => {
        let isMounted = true;
        async function fetchData() {
            if (
                !selectedAccount?.address ||
                liveSubnetInfo.netuid == null ||
                liveSubnetInfo.netuid === -1
            )
                return;
            try {
                const portfolio = await fetchColdkeyPortfolioAllocation({
                    coldkey: selectedAccount.address,
                });
                // Build validators list from portfolio
                let validators: SubnetValidator[] = portfolio.positions
                    .filter((item: AllocationPosition) => item.netuid === liveSubnetInfo.netuid)
                    .map(item => ({
                        hotkey: item.hotkey,
                        name: item.validator_name || '',
                        stake: item.stake ?? 0,
                    }));

                validators.sort((a, b) => b.stake - a.stake);
                if (isMounted) setSubnetValidators(validators);
                setSelectedValidator(validators[0]?.hotkey);
            } catch (error) {
                console.error('Error fetching APY or validator data:', error);
            }
        }
        fetchData();
        return () => {
            isMounted = false;
        };
    }, [liveSubnetInfo.netuid, selectedAccount?.address]);

    useEffect(() => {
        let isMounted = true;
        if (!selectedAccount?.address || !api || !taoAppValidatorAddress) return;

        async function estimateFee() {
            try {
                const coldkey = selectedAccount!.address;
                const amount = parseFloat(quantity);

                if (isNaN(amount) || amount <= 0 || !api) {
                    if (isMounted) setEstimatedFee('0');
                    return;
                }

                let fee: string;

                if (orderType === 'buy') {
                    fee = await getEstimatedStakeFee(
                        api,
                        null,
                        coldkey,
                        [taoAppValidatorAddress!, liveSubnetInfo.netuid],
                        coldkey,
                        amount
                    );
                } else {
                    fee = await getEstimatedStakeFee(
                        api,
                        [selectedValidator, liveSubnetInfo.netuid],
                        coldkey,
                        null,
                        coldkey,
                        amount
                    );
                }

                if (isMounted) setEstimatedFee(raoToTao(fee).toFixed(4));
            } catch (error) {
                if (isMounted) setEstimatedFee('Error');
                console.error('Error estimating fee:', error);
            }
        }

        estimateFee();

        return () => {
            isMounted = false;
        };
    }, [
        selectedAccount?.address,
        selectedValidator,
        liveSubnetInfo.netuid,
        quantity,
        orderType,
        api,
        taoAppValidatorAddress,
    ]);

    const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseInt(e.target.value);
        setSliderValue(value);
    };

    const handleQuantityChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        if (/^\d*(\.\d{0,8})?$/.test(value)) {
            setQuantity(value);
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

    const handleQuantityBlur = () => {
        if (quantity) {
            const formatted = parseFloat(quantity)
                .toFixed(8)
                .replace(/\.0+$/, '')
                .replace(/(\.[0-9]*[1-9])0+$/, '$1');
            setQuantity(formatted);
        }
    };

    const handleLimitPriceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        if (/^\d*(\.\d{0,8})?$/.test(value)) {
            setLimitPrice(value);
            setIsPriceDirty(true);
        }
    };

    const handleLimitPriceBlur = () => {
        if (limitPrice) {
            const formatted = parseFloat(limitPrice)
                .toFixed(8)
                .replace(/\.0+$/, '')
                .replace(/(\.[0-9]*[1-9])0+$/, '$1');
            setLimitPrice(formatted);
        }
    };

    // Submit handler for limit order
    const handleSubmitLimitOrder = async () => {
        if (!selectedAccount?.address) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please connect your wallet',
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
        if (!quantity || parseFloat(quantity) <= 0) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please enter a valid quantity',
                isVisible: true,
            });
            return;
        }

        if (!limitPrice || parseFloat(limitPrice) <= 0) {
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Please enter a valid limit price',
                isVisible: true,
            });
            return;
        }

        try {
            setIsSubmitting(true);

            setAlert({
                type: 'warning',
                title: 'Processing',
                message: 'Creating limit order...',
                isVisible: true,
            });

            const txHash = await addLimitOrder(
                api,
                liveSubnetInfo.netuid,
                parseFloat(limitPrice),
                orderType,
                parseFloat(quantity),
                { account: selectedAccount },
                selectedValidator
            );

            setAlert({
                type: 'success',
                title: 'Success',
                message: 'Limit order created successfully!',
                isVisible: true,
            });

            // Reset form
            setTimeout(() => {
                setQuantity('');
                setLimitPrice('');
                setSliderValue(0);
                setAlert(prev => ({ ...prev, isVisible: false }));
            }, 3000);
        } catch (error) {
            console.error('Error creating limit order:', error);
            setAlert({
                type: 'error',
                title: 'Error',
                message: 'Failed to create limit order. Please try again.',
                isVisible: true,
            });
        } finally {
            setIsSubmitting(false);
        }
    };

    // Function to close the alert
    const closeAlert = () => {
        setAlert(prev => ({ ...prev, isVisible: false }));
    };

    // Calculate total value
    const totalValue =
        quantity && limitPrice
            ? (orderType === 'buy'
                  ? parseFloat(quantity) / parseFloat(limitPrice)
                  : parseFloat(quantity) * parseFloat(limitPrice)
              ).toFixed(4)
            : '0';

    return (
        <div className="bg-card flex h-full w-full flex-col rounded-md border p-3 pt-2">
            {/* Transaction Alert */}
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
                <h3 className="text-lg font-bold">Limit Order</h3>
                <ClickableInfoTooltip
                    content="Limit orders allow you to buy or sell at a specific price. The order will only execute when the market reaches your specified price."
                    side="left"
                />
            </div>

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

            <div className="flex flex-1 flex-col overflow-y-auto pr-1">
                {/* Total Quantity Section */}
                <div className="bg-background border-border mb-3 rounded-lg border p-3">
                    <div className="mb-1 flex justify-between">
                        <span className="text-muted-foreground text-xs">Quantity</span>
                        <span className="text-muted-foreground flex items-center gap-1 text-xs leading-none">
                            Available:
                            {isBalanceLoading ? (
                                <span className="flex items-center gap-1">
                                    <FiLoader className="size-icon-sm animate-spin" />
                                </span>
                            ) : (
                                <div className="flex items-center gap-1 text-xs">
                                    <span className="transition-opacity duration-200">
                                        {availableBalance.toFixed(orderType === 'buy' ? 4 : 2)}
                                    </span>
                                    {orderType === 'sell' && (
                                        <span
                                            className="relative inline-block"
                                            style={{ width: '1em', height: '1em' }}
                                        >
                                            <ClickableInfoTooltip
                                                content="Calculated using only the validator with the most amount of stake. This will update as your stake changes or if another validator becomes the top validator with the most stake."
                                                side="top"
                                                icon={
                                                    <FiInfo
                                                        style={{
                                                            position: 'absolute',
                                                            top: '50%',
                                                            left: 0,
                                                            width: '1em',
                                                            height: '1em',
                                                            display: 'block',
                                                            pointerEvents: 'auto',
                                                            transform: 'translateY(-50%)',
                                                        }}
                                                    />
                                                }
                                            />
                                        </span>
                                    )}
                                </div>
                            )}
                        </span>
                    </div>
                    <div className="mb-1 flex items-center">
                        <Input
                            type="text"
                            placeholder="0"
                            value={quantity}
                            onChange={handleQuantityChange}
                            onBlur={handleQuantityBlur}
                            min="0"
                            max={availableBalance.toString()}
                            inputMode="decimal"
                            pattern="^\d*(\.\d{0,8})?$"
                            className="border-0 bg-transparent p-0 text-lg font-medium focus-visible:ring-2 focus-visible:ring-offset-0"
                        />
                        <div className="bg-primary text-primary-foreground rounded px-2 py-1 text-sm font-medium">
                            {orderType === 'sell' ? liveSubnetInfo.symbol : <TaoSymbol />}
                        </div>
                    </div>

                    {/* Slider */}
                    <div className="relative mb-1">
                        <input
                            type="range"
                            min="0"
                            max={orderType === 'buy' ? '99' : '100'}
                            value={sliderValue}
                            onChange={handleSliderChange}
                            className="bg-muted slider h-2 w-full cursor-pointer appearance-none rounded-lg"
                            style={{
                                background: `linear-gradient(to right, #f97316 0%, #f97316 ${sliderValue * 0.995}%, #374151 ${sliderValue * 0.995}%, #374151 100%)`,
                            }}
                        />
                        <div className="text-muted-foreground mt-1 flex justify-between text-xs">
                            <span>0%</span>
                            <span className="flex items-center justify-center gap-1 italic">
                                {sliderValue > 0 ? sliderValue.toFixed(0) + '%' : ''}
                                {sliderValue > 98.5 && orderType === 'buy' ? (
                                    <ClickableInfoTooltip
                                        content="You are about to spend all of your available balance. Consider leaving some TAO for transaction fees."
                                        side="top"
                                        icon={
                                            <FiAlertTriangle className="size-icon-sm text-warning" />
                                        }
                                    />
                                ) : null}
                            </span>
                            <span>100%</span>
                        </div>
                    </div>
                </div>

                {/* Limit Price Section */}
                <div className="bg-background border-border mb-3 rounded-lg border p-3">
                    <div className="mb-1 flex justify-between">
                        <span className="text-muted-foreground text-xs">Price</span>
                        <span className="text-muted-foreground text-xs">
                            {(() => {
                                const diff =
                                    ((parseFloat(limitPrice || '0') - liveSubnetInfo.price) /
                                        liveSubnetInfo.price) *
                                    100;
                                const sign = diff >= 0 ? '+' : '';
                                const color = 'text-blue-500';
                                return (
                                    <span className={color}>
                                        {sign}
                                        {diff.toFixed(2)}%
                                    </span>
                                );
                            })()}
                        </span>
                    </div>
                    <div className="flex items-center">
                        <Input
                            type="text"
                            placeholder="0.01"
                            value={limitPrice}
                            onChange={handleLimitPriceChange}
                            onBlur={handleLimitPriceBlur}
                            min="0"
                            inputMode="decimal"
                            pattern="^\\d*(\\.\\d{0,8})?$"
                            className="border-0 bg-transparent p-0 text-lg font-medium focus-visible:ring-2 focus-visible:ring-offset-0"
                        />
                        <div
                            className="bg-primary text-primary-foreground ml-2 flex items-center justify-center rounded px-2 py-1 text-sm font-medium whitespace-nowrap"
                            style={{ height: '2.25rem' }}
                        >
                            <TaoSymbol />/{liveSubnetInfo.symbol}
                        </div>
                    </div>
                </div>

                {/* Order Summary */}
                <div className="bg-muted/30 mt-3 rounded-lg p-2 text-xs">
                    <div className="mb-1 flex justify-between">
                        <span className="text-muted-foreground">Current Price</span>
                        <span>{liveSubnetInfo.price}</span>
                    </div>
                    <div className="mb-1 flex justify-between">
                        <span className="text-muted-foreground">Order Type</span>
                        <span className="capitalize">{orderType} Limit</span>
                    </div>
                    <div className="mb-1 flex justify-between">
                        <span className="text-muted-foreground">Order Value</span>
                        <span>
                            {totalValue}{' '}
                            {orderType === 'buy' ? liveSubnetInfo.symbol : <TaoSymbol />}
                        </span>
                    </div>
                    <div className="mb-1 flex justify-between">
                        <span className="text-muted-foreground flex items-center">
                            Fee
                            <ClickableInfoTooltip
                                content={
                                    <p className="max-w-xs">
                                        Network fee for this transaction. This fee is paid to the
                                        blockchain, not to TAOApp.
                                    </p>
                                }
                            />
                        </span>

                        <span>
                            {estimatedFee}{' '}
                            {orderType === 'buy' ? <TaoSymbol /> : liveSubnetInfo.symbol}
                        </span>
                    </div>
                </div>
            </div>

            {isLiquidityEnabled === false && (
                <div className="border-warning bg-warning/10 mb-3 rounded-md border p-3">
                    <div className="flex items-start">
                        <FiAlertCircle className="text-warning mt-0.5 mr-2 h-4 w-4 flex-shrink-0" />
                        <span className="text-warning text-xs">
                            User Liquidity Provision is not yet enabled on this subnet.
                        </span>
                    </div>
                </div>
            )}

            {/* Submit Button */}
            <div className="mt-4 space-y-2">
                <Button
                    onClick={handleSubmitLimitOrder}
                    disabled={
                        isSubmitting ||
                        !quantity ||
                        parseFloat(quantity) <= 0 ||
                        !limitPrice ||
                        parseFloat(limitPrice) <= 0 ||
                        (orderType === 'buy' && parseFloat(limitPrice) > liveSubnetInfo.price) ||
                        (orderType === 'sell' && parseFloat(limitPrice) < liveSubnetInfo.price) ||
                        isLiquidityLoading ||
                        isLiquidityEnabled === false
                    }
                    className="w-full"
                >
                    {isSubmitting ? (
                        <span className="flex items-center">
                            <FiLoader className="size-icon-md mr-2 animate-spin" />
                            Creating Limit Order...
                        </span>
                    ) : isLiquidityLoading ? (
                        <span className="flex items-center">
                            <FiLoader className="size-icon-md mr-2 animate-spin" />
                            Checking Liquidity...
                        </span>
                    ) : isLiquidityEnabled === false ? (
                        'Liquidity Not Enabled'
                    ) : orderType === 'buy' && parseFloat(limitPrice) > liveSubnetInfo.price ? (
                        'Limit price must be < market price'
                    ) : orderType === 'sell' && parseFloat(limitPrice) < liveSubnetInfo.price ? (
                        'Limit price must be > market price'
                    ) : (
                        `Create ${orderType === 'buy' ? 'Buy' : 'Sell'} Limit Order`
                    )}
                </Button>
            </div>
        </div>
    );
}
