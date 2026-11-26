import React, { useMemo } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Label } from 'recharts';
import { FiPieChart } from 'react-icons/fi';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { SubnetScreenerItem } from '@/types';
import { SubnetLogo } from '../ui/subnet-logo';

interface EmissionPctPieChartProps {
    data: SubnetScreenerItem[];
    loading?: boolean;
    error?: Error | null;
    title?: string;
    className?: string;
}

// Same color palette as ColdkeyPieChart
const COLORS = [
    '#8884d8',
    '#82ca9d',
    '#ffc658',
    '#ff8042',
    '#8dd1e1',
    '#a4de6c',
    '#d0ed57',
    '#ffc658',
    '#ff6b6b',
    '#36a2eb',
    '#ffce56',
    '#4bc0c0',
    '#9966ff',
    '#ff9f40',
    '#c9cbcf',
    '#7158e2',
    '#3ae374',
    '#ff3838',
    '#7d5fff',
    '#ffb8b8',
    '#3d3d3d',
    '#67e6dc',
    '#f368e0',
    '#ff9f43',
    '#10ac84',
];

interface ProcessedDataPoint {
    name: string;
    netuid: number | string;
    value: number;
    displayName: string;
    count?: number; // For "Other" group
}

const CustomTooltip = ({
    active,
    payload,
    totalEmission,
}: {
    active?: boolean;
    payload?: any[];
    totalEmission: number;
}) => {
    if (!active || !payload?.length) return null;
    const data = payload[0].payload as ProcessedDataPoint;
    return (
        <div className="bg-background border-border rounded-md border p-2 text-xs shadow-lg">
            <div className="mb-1 flex items-center gap-2">
                <SubnetLogo netuid={data.netuid as number} />
                <span className="font-semibold">{data.name}</span>
                <span className="text-muted-foreground">
                    {data.count ? '' : `SN${data.netuid}`}
                </span>
                {data.count ? (
                    <span className="text-muted-foreground">({data.count} subnets)</span>
                ) : null}
            </div>
            <p>Emission: {data.value.toFixed(2)}%</p>
        </div>
    );
};

const renderTopSlicesLabel = (props: any, topSliceNames: string[]) => {
    const { cx, cy, midAngle, outerRadius, percent, name, value } = props;

    // Only render if this slice is in the top 5 and percent > 0.02
    if (!topSliceNames.includes(name) || percent < 0.02) {
        return null;
    }

    const radius = outerRadius * 1.25;
    const x = cx + radius * Math.cos((-midAngle * Math.PI) / 180);
    const y = cy + radius * Math.sin((-midAngle * Math.PI) / 180);

    const formattedValue = `${value.toFixed(2)}%`;

    return (
        <text
            x={x}
            y={y}
            fill="var(--foreground)"
            textAnchor={x > cx ? 'start' : 'end'}
            dominantBaseline="central"
            fontSize="11"
            className="pointer-events-none transition-opacity duration-300"
        >
            {`${name}: ${formattedValue}`}
        </text>
    );
};

export function EmissionPctPieChart({
    data,
    loading = false,
    error = null,
    title = 'Emission % Distribution',
    className,
}: EmissionPctPieChartProps) {
    const processedData = useMemo(() => {
        if (!data || data.length === 0) return [];

        // Filter active subnets with emission percentage > 0
        const activeSubnets = data
            .filter(subnet => subnet.emission_pct > 0 && subnet.netuid !== 0)
            .map(subnet => ({
                name: subnet.subnet_name || `SN${subnet.netuid}`,
                netuid: subnet.netuid,
                value: subnet.emission_pct,
                displayName:
                    subnet.subnet_name && subnet.subnet_name.length > 15
                        ? `${subnet.subnet_name.slice(0, 15)}...`
                        : subnet.subnet_name || `SN${subnet.netuid}`,
            }))
            .sort((a, b) => b.value - a.value); // Sort by emission percentage descending

        // Take top 15 and group the rest as "Other"
        const top15 = activeSubnets.slice(0, 15);
        const remaining = activeSubnets.slice(15);

        const result: ProcessedDataPoint[] = [...top15];

        // Add "Other" group if there are remaining subnets
        if (remaining.length > 0) {
            const otherValue = remaining.reduce((sum, subnet) => sum + subnet.value, 0);
            result.push({
                name: 'Other',
                netuid: 'other',
                value: otherValue,
                displayName: 'Other',
                count: remaining.length,
            });
        }

        return result;
    }, [data]);

    const totalEmission = useMemo(() => {
        return processedData.reduce((sum, item) => sum + item.value, 0);
    }, [processedData]);

    // Determine the names of the top 5 largest slices for the label renderer
    const topSliceNames = processedData.slice(0, 13).map(d => d.name);

    // Center label showing total emission
    const centerLabel = processedData.length > 0 ? `${totalEmission.toFixed(2)}%` : '?';

    return (
        <div className="bg-card border-border flex h-full flex-col rounded-lg border p-3">
            <div className="mb-3 flex items-center justify-between">
                <h3 className="flex items-center text-sm font-semibold">
                    <FiPieChart className="mr-1" size={14} /> {title}
                </h3>
            </div>

            <div className="relative flex flex-1 items-center justify-center">
                {loading && (
                    <div className="bg-card/70 absolute inset-0 z-10 backdrop-blur-[1px]">
                        <LoadingSpinner message="Loading data..." size="lg" />
                    </div>
                )}

                {!loading && error && (
                    <div className="text-muted-foreground flex flex-1 items-center justify-center">
                        Error loading data: {error.message}
                    </div>
                )}

                {!loading && !error && processedData.length === 0 && (
                    <div className="text-muted-foreground flex flex-1 items-center justify-center">
                        No emission data available.
                    </div>
                )}

                {/* Render chart only if not loading, no error, and data is available */}
                {!loading && !error && processedData.length > 0 && (
                    <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                            <Tooltip
                                content={tooltipProps => (
                                    <CustomTooltip
                                        {...tooltipProps}
                                        totalEmission={totalEmission}
                                    />
                                )}
                            />
                            <Pie
                                data={processedData}
                                cx="50%"
                                cy="50%"
                                innerRadius={60}
                                outerRadius={85}
                                fill="#8884d8"
                                paddingAngle={processedData.length > 1 ? 2 : 0}
                                dataKey="value"
                                labelLine={false}
                                label={props => renderTopSlicesLabel(props, topSliceNames)}
                                animationDuration={400}
                                isAnimationActive={true}
                            >
                                {processedData.map((entry, index) => (
                                    <Cell
                                        key={`cell-${entry.name}-${index}`}
                                        fill={COLORS[index % COLORS.length]}
                                    />
                                ))}
                                <Label
                                    value={'1 TAO'}
                                    position="center"
                                    fill="var(--foreground)"
                                    style={{ fontSize: '18px', fontWeight: 'bold' }}
                                />
                            </Pie>
                        </PieChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    );
}
