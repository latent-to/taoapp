'use client';

import { useState, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { SubnetScreenerItem } from '@/types';
import { cn } from '@/lib/utils';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { Treemap, ResponsiveContainer, Tooltip } from 'recharts';

interface SubnetHeatmapProps {
    data: SubnetScreenerItem[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

type TimePeriod = '1h' | '1d' | '7d' | '1m';

function getColorFromValue(value: number): string {
    // Normalize the intensity based on percentage change
    const intensity = Math.min(Math.abs(value) / 50, 1); // Cap at 50% for max intensity

    if (value > 0) {
        // Green shades for positive values
        const greenIntensity = Math.floor(50 + intensity * 150); // Range from 50 to 200
        return `rgb(34, ${greenIntensity}, 34)`;
    } else if (value < 0) {
        // Red shades for negative values
        const redIntensity = Math.floor(50 + intensity * 150); // Range from 50 to 200
        return `rgb(${redIntensity}, 34, 34)`;
    } else {
        // Neutral gray for zero change
        return 'rgb(75, 85, 99)';
    }
}

/** Factory that captures onCellClick via closure so we don't rely on Recharts
 *  forwarding custom props through cloneElement. */
function createTreemapContent(onCellClick: (netuid: number) => void) {
    const TreemapContent = (props: any) => {
        const { x, y, width, height, color, name, pct_change, netuid } = props;

        // Priority: Logo > Netuid > Name > % Change
        // Determine space availability for different content levels
        const hasSpaceForFullContent = width > 100 && height > 80; // Logo + Name + Netuid + Value
        const hasSpaceForRichContent = width > 70 && height > 50; // Logo + Netuid + Value
        const hasSpaceForBasicContent = width > 45 && height > 35; // Logo + Netuid
        const hasSpaceForLogo = width > 25 && height > 25; // Just Logo
        const hasSpaceForText = width > 15 && height > 12; // Just Netuid text

        return (
            <g>
                <rect
                    x={x}
                    y={y}
                    width={width}
                    height={height}
                    fill={color || '#1c1c1c'}
                    stroke="#fff"
                    strokeWidth={1}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onCellClick(netuid)}
                />

                {/* Full content: Logo + Name + Netuid + Value */}
                {hasSpaceForFullContent && (
                    <foreignObject
                        x={x + 4}
                        y={y + 4}
                        width={width - 8}
                        height={height - 8}
                        className="pointer-events-none"
                    >
                        <div className="flex h-full flex-col items-center justify-center text-center text-white">
                            <div className="mb-2 flex items-center justify-center">
                                <SubnetLogo netuid={netuid} size="sm" className="flex-shrink-0" />
                            </div>
                            <div className="mb-1 w-full truncate text-center text-sm font-medium">
                                {name}
                            </div>
                            <div className="mb-1 text-xs opacity-80">SN{netuid}</div>
                            <div
                                className={cn(
                                    'text-xs',
                                    pct_change > 0
                                        ? 'text-green-300'
                                        : pct_change < 0
                                          ? 'text-red-300'
                                          : 'text-gray-300'
                                )}
                            >
                                {pct_change > 0 ? '+' : ''}
                                {pct_change?.toFixed(1)}%
                            </div>
                        </div>
                    </foreignObject>
                )}

                {/* Rich content: Logo + Netuid + Value */}
                {!hasSpaceForFullContent && hasSpaceForRichContent && (
                    <foreignObject
                        x={x + 3}
                        y={y + 3}
                        width={width - 6}
                        height={height - 6}
                        className="pointer-events-none"
                    >
                        <div className="flex h-full flex-col items-center justify-center text-center text-white">
                            <div className="mb-2 flex items-center justify-center">
                                <SubnetLogo netuid={netuid} size="sm" className="flex-shrink-0" />
                            </div>
                            <div className="mb-1 text-xs">{netuid}</div>
                            <div
                                className={cn(
                                    'text-xs',
                                    pct_change > 0
                                        ? 'text-green-300'
                                        : pct_change < 0
                                          ? 'text-red-300'
                                          : 'text-gray-300'
                                )}
                            >
                                {pct_change > 0 ? '+' : ''}
                                {pct_change?.toFixed(1)}%
                            </div>
                        </div>
                    </foreignObject>
                )}

                {/* Basic content: Logo + Netuid */}
                {!hasSpaceForRichContent && hasSpaceForBasicContent && (
                    <foreignObject
                        x={x + 2}
                        y={y + 2}
                        width={width - 4}
                        height={height - 4}
                        className="pointer-events-none"
                    >
                        <div className="text-foreground flex h-full flex-col items-center justify-center text-center">
                            <div className="mb-1 flex items-center justify-center">
                                <SubnetLogo netuid={netuid} size="sm" className="flex-shrink-0" />
                            </div>
                            <div className="text-xs">{netuid}</div>
                        </div>
                    </foreignObject>
                )}

                {/* Logo only */}
                {!hasSpaceForBasicContent && hasSpaceForLogo && (
                    <foreignObject
                        x={x + (width - 20) / 2}
                        y={y + (height - 20) / 2}
                        width={20}
                        height={20}
                        className="pointer-events-none"
                    >
                        <div className="flex h-full w-full items-center justify-center">
                            <SubnetLogo netuid={netuid} size="sm" className="flex-shrink-0" />
                        </div>
                    </foreignObject>
                )}

                {/* Minimal fallback: Just netuid text */}
                {!hasSpaceForLogo && hasSpaceForText && (
                    <text
                        x={x + width / 2}
                        y={y + height / 2}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="#fff"
                        fontSize={9}
                        pointerEvents="none"
                    >
                        {netuid}
                    </text>
                )}
            </g>
        );
    };
    return TreemapContent;
}

// Custom tooltip component
const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
        const data = payload[0].payload;
        return (
            <div className="min-w-[200px] rounded-lg border border-gray-600 bg-gray-800/95 p-3 shadow-lg backdrop-blur-sm">
                {/* Header with logo, netuid, and name on same row */}
                <div className="mb-2 flex items-center gap-2">
                    <SubnetLogo netuid={data.netuid} size="sm" className="flex-shrink-0" />
                    <span className="text-foreground font-bold">SN{data.netuid}</span>
                    <span className="truncate text-sm text-gray-300">{data.subnet_name}</span>
                </div>

                {/* Metrics in compact format */}
                <div className="space-y-1">
                    <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-xs">Emission:</span>
                        <span className="text-xs font-medium text-white">
                            {data.size.toFixed(4)}%
                        </span>
                    </div>
                    <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-xs">Change:</span>
                        <span
                            className={cn(
                                'text-xs font-bold',
                                data.pct_change > 0
                                    ? 'text-green-400'
                                    : data.pct_change < 0
                                      ? 'text-red-400'
                                      : 'text-gray-400'
                            )}
                        >
                            {data.pct_change > 0 ? '+' : ''}
                            {data.pct_change.toFixed(4)}%
                        </span>
                    </div>
                </div>
            </div>
        );
    }
    return null;
};

export function SubnetHeatmap({ data, open, onOpenChange }: SubnetHeatmapProps) {
    const router = useRouter();
    const [selectedPeriod, setSelectedPeriod] = useState<TimePeriod>('1d');

    const handleCellClick = useCallback(
        (netuid: number) => {
            router.push(`/subnets/${netuid}`);
        },
        [router]
    );

    // Memoize the content component so Recharts doesn't re-render the entire
    // treemap on every parent render (the factory returns a stable reference).
    const TreemapContent = useMemo(() => createTreemapContent(handleCellClick), [handleCellClick]);

    const treemapData = useMemo(() => {
        if (!data || data.length === 0) return [];

        const periodKey = `price_${selectedPeriod}_pct_change` as keyof SubnetScreenerItem;

        return data
            .filter(item => item.emission_pct > 0) // Only show subnets with emissions
            .map(item => {
                const priceChange = (item[periodKey] as number) || 0;
                return {
                    name: item.subnet_name,
                    netuid: item.netuid,
                    subnet_name: item.subnet_name,
                    size: item.emission_pct, // Use emission_pct directly (already in decimal format)
                    pct_change: priceChange,
                    color: getColorFromValue(priceChange),
                };
            })
            .sort((a, b) => b.size - a.size); // Sort by size for better layout
    }, [data, selectedPeriod]);

    const periodButtons = [
        { key: '1h' as TimePeriod, label: '1H' },
        { key: '1d' as TimePeriod, label: '1D' },
        { key: '7d' as TimePeriod, label: '7D' },
        { key: '1m' as TimePeriod, label: '1M' },
    ];

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="max-h-[95vh] w-[95vw] max-w-none overflow-hidden"
                style={{ width: '95vw', maxWidth: '95vw' }}
            >
                <DialogHeader>
                    <DialogTitle>Performance Heatmap</DialogTitle>
                    <DialogDescription className="sr-only">
                        Subnet heatmap details
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    {/* Time Period Buttons */}
                    <div className="flex gap-2">
                        {periodButtons.map(({ key, label }) => (
                            <Button
                                key={key}
                                variant={selectedPeriod === key ? 'default' : 'outline'}
                                size="sm"
                                onClick={() => setSelectedPeriod(key)}
                                className="h-8"
                            >
                                {label}
                            </Button>
                        ))}
                    </div>

                    {/* Legend */}
                    <div className="text-muted-foreground flex items-center gap-6 text-sm">
                        <span className="ml-4">
                            <strong>Size:</strong> Emission % | <strong>Color:</strong> Price Change
                        </span>
                    </div>

                    {/* Treemap */}
                    <div className="bg-background h-[70vh] w-full overflow-hidden rounded-lg">
                        {treemapData.length > 0 ? (
                            <ResponsiveContainer width="100%" height="100%">
                                <Treemap
                                    key={selectedPeriod}
                                    data={treemapData}
                                    dataKey="size"
                                    stroke="#fff"
                                    fill="#1c1c1c"
                                    animationDuration={400}
                                    content={<TreemapContent />}
                                >
                                    <Tooltip content={<CustomTooltip />} />
                                </Treemap>
                            </ResponsiveContainer>
                        ) : (
                            <div className="text-muted-foreground flex h-full items-center justify-center">
                                No subnet data available for heatmap
                            </div>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
