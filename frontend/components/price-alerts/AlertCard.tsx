'use client';

import { PriceAlert } from '@/types';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
    FiTrendingUp,
    FiTrendingDown,
    FiTrash2,
    FiEdit3,
    FiBarChart,
    FiClock,
    FiTarget,
    FiArrowUp,
    FiArrowDown,
} from 'react-icons/fi';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { PriceAlertManager } from '@/lib/price-alerts';

interface AlertCardProps {
    alert: PriceAlert;
    onUpdate: (alertId: string, updates: Partial<PriceAlert>) => void;
    onDelete: (alertId: string) => void;
    onToggle: (alertId: string) => void;
}

// Helper function to get metric icon
function getMetricIcon(metric: PriceAlert['metric']) {
    switch (metric) {
        case 'price':
            return <FiTrendingUp className="h-3 w-3" />;
        case 'total_volume_pct_change':
            return <FiBarChart className="h-3 w-3" />;
        case 'price_1h_pct_change':
            return <FiClock className="h-3 w-3" />;
        case 'price_1d_pct_change':
            return <FiTarget className="h-3 w-3" />;
        case 'ath_60d':
            return <FiArrowUp className="h-3 w-3" />;
        case 'atl_60d':
            return <FiArrowDown className="h-3 w-3" />;
        default:
            return <FiTrendingUp className="h-3 w-3" />;
    }
}

export function AlertCard({ alert, onUpdate, onDelete, onToggle }: AlertCardProps) {
    const [isEditing, setIsEditing] = useState(false);
    const [editValue, setEditValue] = useState(alert.targetValue.toString());

    // Determine border and accent colors based on alert state
    const getBorderColor = () => {
        if (!alert.isActive) return 'border-gray-500';
        if (alert.isTriggered) return 'border-orange-500';
        return 'border-blue-500';
    };

    const getSubnetNumberColor = () => {
        if (!alert.isActive) return 'text-gray-400';
        if (alert.isTriggered) return 'text-orange-400';
        return 'text-blue-400';
    };

    const getStatusColor = () => {
        if (!alert.isActive) return 'text-gray-500';
        if (alert.isTriggered) return 'text-orange-500';
        return 'text-blue-500';
    };

    const getStatusText = () => {
        if (!alert.isActive) return 'Inactive';
        if (alert.isTriggered) return 'Triggered';
        return 'Waiting';
    };

    const formatValue = (value: number) => {
        if (alert.metric.includes('pct_change')) {
            return value.toFixed(2);
        }
        return value.toFixed(6);
    };

    const metricDisplayName = PriceAlertManager.getMetricDisplayName(alert.metric);
    const metricUnit = PriceAlertManager.getMetricUnit(alert.metric);

    // Check if this is an ATH/ATL metric for special display
    const isAthAtlMetric = alert.metric === 'ath_60d' || alert.metric === 'atl_60d';

    return (
        <Card className={`border-l-4 p-2 sm:p-3 ${getBorderColor()}`}>
            <div className="mb-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-base font-semibold">
                    <SubnetLogo netuid={alert.netuid} size="sm" />
                    <span className={getSubnetNumberColor()}>
                        {alert.netuid ? `SN${alert.netuid}` : ''}
                    </span>
                    <span className="max-w-[7rem] truncate text-white">{alert.subnetName}</span>
                    <Badge
                        variant="outline"
                        className={`px-1 py-0.5 text-xs font-medium ${
                            alert.isActive
                                ? 'border-blue-500 text-blue-400'
                                : 'border-gray-500 text-gray-400'
                        }`}
                    >
                        {alert.isActive ? 'Active' : 'Inactive'}
                    </Badge>
                </div>
                <div className="flex items-center gap-1">
                    <Switch checked={alert.isActive} onCheckedChange={() => onToggle(alert.id)} />
                    {!isAthAtlMetric && (
                        <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => setIsEditing(true)}
                            className="p-1"
                        >
                            <FiEdit3 className="h-4 w-4" />
                        </Button>
                    )}
                    <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => onDelete(alert.id)}
                        className="p-1"
                    >
                        <FiTrash2 className="h-4 w-4 text-red-500" />
                    </Button>
                </div>
            </div>
            <div className="text-muted-foreground mb-1 text-xs">
                {isAthAtlMetric ? (
                    <span className="font-semibold text-white">
                        Alert when price{' '}
                        {alert.metric === 'ath_60d' ? 'breaks above' : 'breaks below'}{' '}
                        {formatValue(alert.targetValue)} {metricUnit}
                    </span>
                ) : (
                    <>
                        Alert when {metricDisplayName.toLowerCase()} is{' '}
                        <span className="font-semibold text-white">
                            {alert.condition === 'above' ? (
                                <>
                                    above{' '}
                                    <FiTrendingUp className="inline-block h-3 w-3 text-green-500" />
                                </>
                            ) : (
                                <>
                                    below{' '}
                                    <FiTrendingDown className="inline-block h-3 w-3 text-red-500" />
                                </>
                            )}{' '}
                            {formatValue(alert.targetValue)} {metricUnit}
                        </span>
                    </>
                )}
            </div>
            <div className="mb-1 flex items-center gap-2 text-xs">
                <span className="flex items-center gap-1">
                    {getMetricIcon(alert.metric)}
                    Current {metricDisplayName.toLowerCase()}:
                </span>
                <span className="font-mono font-semibold text-white">
                    {alert.currentValue ? formatValue(alert.currentValue) : '---'} {metricUnit}
                </span>
                <span className={getStatusColor()}>● {getStatusText()}</span>
            </div>
            <div className="text-muted-foreground text-[11px]">
                Created{' '}
                {new Date(alert.createdAt).toLocaleDateString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: 'numeric',
                    hour12: true,
                })}
            </div>
            {isEditing && !isAthAtlMetric && (
                <div className="mt-2 flex items-center gap-2">
                    <Input
                        type="number"
                        value={editValue}
                        onChange={e => setEditValue(e.target.value)}
                        className="h-7 w-20 px-2 py-1 text-xs"
                        step={alert.metric.includes('pct_change') ? '0.01' : '0.0001'}
                        min={alert.metric.includes('pct_change') ? undefined : '0'}
                    />
                    <Button
                        size="sm"
                        onClick={() => {
                            onUpdate(alert.id, { targetValue: parseFloat(editValue) });
                            setIsEditing(false);
                        }}
                        className="h-7 px-2 text-xs"
                    >
                        Save
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setIsEditing(false)}
                        className="h-7 px-2 text-xs"
                    >
                        Cancel
                    </Button>
                </div>
            )}
        </Card>
    );
}
