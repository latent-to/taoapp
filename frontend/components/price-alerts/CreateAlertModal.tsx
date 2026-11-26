'use client';

import { useState } from 'react';
import posthog from 'posthog-js';
import { PriceAlert, SubnetScreenerItem } from '@/types';
import { PriceAlertManager } from '@/lib/price-alerts';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    FiTrendingUp,
    FiTrendingDown,
    FiBarChart,
    FiArrowUp,
    FiArrowDown,
    FiDollarSign,
    FiCornerRightUp,
} from 'react-icons/fi';
import { SubnetLogo } from '@/components/ui/subnet-logo';

interface CreateAlertModalProps {
    isOpen: boolean;
    onClose: () => void;
    onCreateAlert: (alert: PriceAlert) => void;
    subnets: SubnetScreenerItem[];
}

const METRIC_OPTIONS: Array<{
    value: PriceAlert['metric'];
    label: string;
    icon: React.ReactNode;
    description: string;
}> = [
    {
        value: 'price',
        label: 'Price',
        icon: <FiDollarSign className="h-4 w-4" />,
        description: 'Current subnet price in TAO',
    },
    {
        value: 'total_volume_pct_change',
        label: 'Volume Change',
        icon: <FiBarChart className="h-4 w-4" />,
        description: 'Total volume percentage change over the past 24 hours',
    },
    {
        value: 'price_1h_pct_change',
        label: '1H Price Change',
        icon: <FiCornerRightUp className="h-4 w-4" />,
        description: 'Price change percentage over the past hour',
    },
    {
        value: 'price_1d_pct_change',
        label: '24H Price Change',
        icon: <FiTrendingUp className="h-4 w-4" />,
        description: 'Price change percentage over the past 24 hours',
    },
    {
        value: 'ath_60d',
        label: '60D High Break',
        icon: <FiArrowUp className="h-4 w-4" />,
        description: 'Alert when price breaks above 60-day high',
    },
    {
        value: 'atl_60d',
        label: '60D Low Break',
        icon: <FiArrowDown className="h-4 w-4" />,
        description: 'Alert when price breaks below 60-day low',
    },
];

export function CreateAlertModal({
    isOpen,
    onClose,
    onCreateAlert,
    subnets,
}: CreateAlertModalProps) {
    const [selectedNetuid, setSelectedNetuid] = useState<string>('');
    const [selectedMetric, setSelectedMetric] = useState<PriceAlert['metric']>('price');
    const [alertCondition, setAlertCondition] = useState<'above' | 'below'>('above');
    const [targetValue, setTargetValue] = useState<string>('');
    const [isCreating, setIsCreating] = useState(false);
    const [error, setError] = useState<string>('');

    const selectedSubnet = subnets.find(s => s.netuid.toString() === selectedNetuid);
    const selectedMetricOption = METRIC_OPTIONS.find(m => m.value === selectedMetric);

    // Check if the metric is ATH/ATL which has special behavior
    const isAthAtlMetric = selectedMetric === 'ath_60d' || selectedMetric === 'atl_60d';

    // Get current value for the selected metric
    const getCurrentValue = () => {
        if (!selectedSubnet) return 0;
        return PriceAlertManager.getCurrentValue(selectedSubnet, selectedMetric);
    };

    // Check if form is valid for submission
    const isFormValid = () => {
        if (!selectedNetuid || !selectedSubnet) {
            return false;
        }

        // For ATH/ATL metrics, we don't need target value input
        if (isAthAtlMetric) {
            return true;
        }

        if (!targetValue) {
            return false;
        }

        const value = parseFloat(targetValue);
        if (isNaN(value)) {
            return false;
        }

        // For percentage changes, allow negative values
        if (selectedMetric.includes('pct_change')) {
            return true;
        }

        // For other metrics, must be positive
        if (value <= 0) {
            return false;
        }

        // Additional logic: above/below checks for non-percentage metrics
        const currentValue = getCurrentValue();
        if (alertCondition === 'above' && value <= currentValue) {
            return false;
        }
        if (alertCondition === 'below' && value >= currentValue) {
            return false;
        }

        return true;
    };

    // Helper for contextual error message
    function getTargetValueError(): string | null {
        if (!selectedSubnet || isAthAtlMetric || !targetValue) return null;
        const value = parseFloat(targetValue);
        if (isNaN(value)) return 'Please enter a valid value';
        if (!selectedMetric.includes('pct_change')) {
            if (value <= 0) return 'Value must be positive';
            const currentValue = getCurrentValue();
            if (alertCondition === 'above' && value <= currentValue) {
                return `Target value must be higher than current value (${currentValue.toFixed(6)} ${PriceAlertManager.getMetricUnit(selectedMetric)}) for "above" alerts`;
            }
            if (alertCondition === 'below' && value >= currentValue) {
                return `Target value must be lower than current value (${currentValue.toFixed(6)} ${PriceAlertManager.getMetricUnit(selectedMetric)}) for "below" alerts`;
            }
        }
        return null;
    }

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (!selectedNetuid || !selectedSubnet) {
            setError('Please select a subnet');
            return;
        }

        let value: number;

        // For ATH/ATL metrics, use the current ATH/ATL value as target
        if (isAthAtlMetric) {
            value = getCurrentValue();
            if (value === 0) {
                setError(
                    `No ${selectedMetric === 'ath_60d' ? '60D high' : '60D low'} data available for this subnet`
                );
                return;
            }
        } else {
            if (!targetValue) {
                setError('Please enter a target value');
                return;
            }

            value = parseFloat(targetValue);
            if (isNaN(value)) {
                setError('Please enter a valid value');
                return;
            }
        }

        try {
            setIsCreating(true);
            const alert = PriceAlertManager.createAlert(
                selectedSubnet.netuid,
                selectedSubnet.subnet_name,
                selectedMetric,
                alertCondition,
                value
            );
            // PostHog: Track price alert created
            posthog.capture('price_alert_created', {
                netuid: selectedSubnet.netuid,
                subnet_name: selectedSubnet.subnet_name,
                metric: selectedMetric,
                condition: alertCondition,
                target_value: value,
            });
            onCreateAlert(alert);
            resetForm();
        } catch (error) {
            setError('Failed to create alert');
        } finally {
            setIsCreating(false);
        }
    };

    const resetForm = () => {
        setSelectedNetuid('');
        setSelectedMetric('price');
        setAlertCondition('above');
        setTargetValue('');
        setError('');
    };

    const handleClose = () => {
        resetForm();
        onClose();
    };

    return (
        <Dialog open={isOpen} onOpenChange={handleClose}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Add Alert</DialogTitle>
                    <DialogDescription className="sr-only">
                        Configure a new price alert
                    </DialogDescription>
                </DialogHeader>

                <form onSubmit={handleSubmit} className="space-y-4">
                    {/* Subnet Selection */}
                    <div className="space-y-2">
                        <Label htmlFor="subnet">Subnet</Label>
                        <Select value={selectedNetuid} onValueChange={setSelectedNetuid}>
                            <SelectTrigger>
                                <SelectValue placeholder="Select a subnet" />
                            </SelectTrigger>
                            <SelectContent className="max-h-64 overflow-y-auto">
                                {subnets
                                    .filter(subnet => subnet.netuid !== 0 && subnet.alpha_in > 100)
                                    .sort((a, b) => a.netuid - b.netuid)
                                    .map(subnet => (
                                        <SelectItem
                                            key={subnet.netuid}
                                            value={subnet.netuid.toString()}
                                        >
                                            <div className="flex items-center gap-2">
                                                <SubnetLogo netuid={subnet.netuid} size="sm" />
                                                <span className="font-mono text-sm">
                                                    SN{subnet.netuid}
                                                </span>
                                                <span>
                                                    {subnet.subnet_name.length > 16
                                                        ? `${subnet.subnet_name.substring(0, 16)}..`
                                                        : subnet.subnet_name}
                                                </span>
                                            </div>
                                        </SelectItem>
                                    ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {/* Metric Selection */}
                    {selectedSubnet && (
                        <div className="space-y-2">
                            <Label>Alert Metric</Label>
                            <Select
                                value={selectedMetric}
                                onValueChange={(value: PriceAlert['metric']) =>
                                    setSelectedMetric(value)
                                }
                            >
                                <SelectTrigger>
                                    <SelectValue>
                                        {selectedMetricOption && (
                                            <div className="flex items-center gap-2">
                                                {selectedMetricOption.icon}
                                                <span>{selectedMetricOption.label}</span>
                                            </div>
                                        )}
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {METRIC_OPTIONS.map(option => (
                                        <SelectItem key={option.value} value={option.value}>
                                            <div className="flex items-center gap-2">
                                                {option.icon}
                                                <div>
                                                    <div className="font-medium">
                                                        {option.label}
                                                    </div>
                                                    <div className="text-xs text-gray-500">
                                                        {option.description}
                                                    </div>
                                                </div>
                                            </div>
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}

                    {/* Alert Condition */}
                    {!isAthAtlMetric && selectedSubnet && (
                        <div className="space-y-2">
                            <Label>Alert Condition</Label>

                            <div className="flex gap-2">
                                <Button
                                    type="button"
                                    variant={alertCondition === 'above' ? 'default' : 'outline'}
                                    onClick={() => setAlertCondition('above')}
                                    className="flex-1 gap-2"
                                >
                                    <FiTrendingUp className="h-4 w-4 text-green-500" />
                                    Above
                                </Button>
                                <Button
                                    type="button"
                                    variant={alertCondition === 'below' ? 'default' : 'outline'}
                                    onClick={() => setAlertCondition('below')}
                                    className="flex-1 gap-2"
                                >
                                    <FiTrendingDown className="h-4 w-4 text-red-500" />
                                    Below
                                </Button>
                            </div>
                        </div>
                    )}

                    {/* Target Value */}
                    {!isAthAtlMetric && selectedSubnet && (
                        <div className="space-y-2">
                            <Label htmlFor="value">
                                {`Target Value (${PriceAlertManager.getMetricUnit(selectedMetric)})`}
                            </Label>
                            <div className="relative flex items-center">
                                <Input
                                    id="value"
                                    type="number"
                                    step={
                                        selectedMetric.includes('pct_change')
                                            ? '0.01'
                                            : '0.00000001'
                                    }
                                    min={selectedMetric.includes('pct_change') ? undefined : '0'}
                                    placeholder={
                                        selectedSubnet
                                            ? getCurrentValue().toFixed(
                                                  selectedMetric.includes('pct_change') ? 2 : 6
                                              )
                                            : '0'
                                    }
                                    value={targetValue}
                                    onChange={e => setTargetValue(e.target.value)}
                                    className="[appearance:textfield] pr-20 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                />
                                {selectedSubnet &&
                                    targetValue &&
                                    !isNaN(parseFloat(targetValue)) &&
                                    !selectedMetric.includes('pct_change') &&
                                    (() => {
                                        const value = parseFloat(targetValue);
                                        const current = getCurrentValue();
                                        const percent =
                                            current !== 0 ? ((value - current) / current) * 100 : 0;
                                        const isAbove = percent > 0;
                                        const isZero = percent === 0;
                                        let color = 'text-gray-400';
                                        if (!isZero)
                                            color = isAbove ? 'text-green-500' : 'text-red-500';
                                        return (
                                            <span
                                                className={`absolute right-3 font-mono text-xs ${color}`}
                                                style={{ pointerEvents: 'none' }}
                                            >
                                                {percent > 0 ? '+' : ''}
                                                {percent.toFixed(2)}%
                                            </span>
                                        );
                                    })()}
                            </div>
                            {/* Contextual error message for target value */}
                            {getTargetValueError() && (
                                <div className="mt-1 text-xs text-orange-400">
                                    {getTargetValueError()}
                                </div>
                            )}
                            {selectedSubnet && (
                                <p className="text-muted-foreground text-xs">
                                    Current {selectedMetricOption?.label}:{' '}
                                    <span
                                        className="cursor-pointer underline"
                                        onClick={() =>
                                            setTargetValue(
                                                getCurrentValue().toFixed(
                                                    selectedMetric.includes('pct_change') ? 2 : 6
                                                )
                                            )
                                        }
                                        tabIndex={0}
                                        role="button"
                                        aria-label="Use current value"
                                        onKeyDown={e => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                                setTargetValue(
                                                    getCurrentValue().toFixed(
                                                        selectedMetric.includes('pct_change')
                                                            ? 2
                                                            : 6
                                                    )
                                                );
                                            }
                                        }}
                                    >
                                        {getCurrentValue().toFixed(
                                            selectedMetric.includes('pct_change') ? 2 : 6
                                        )}
                                    </span>{' '}
                                    {PriceAlertManager.getMetricUnit(selectedMetric)}
                                </p>
                            )}
                        </div>
                    )}
                    {isAthAtlMetric && (
                        <p className="text-xs text-amber-600">
                            Alert will trigger when price{' '}
                            {selectedMetric === 'ath_60d'
                                ? 'breaks above 60D high of ' +
                                  (getCurrentValue().toFixed(6) ?? '0.000000') +
                                  ' TAO'
                                : 'breaks below 60D low of ' +
                                  (getCurrentValue().toFixed(6) ?? '0.000000') +
                                  ' TAO'}
                            .
                        </p>
                    )}

                    {error && (
                        <div className="rounded bg-red-50 p-2 text-sm text-red-600">{error}</div>
                    )}

                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={handleClose}>
                            Cancel
                        </Button>
                        <Button type="submit" disabled={!isFormValid() || isCreating}>
                            {isCreating ? 'Adding...' : 'Add Alert'}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
