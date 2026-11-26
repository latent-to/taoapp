'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { ParetoChart } from './ParetoChart';
import { EmissionPctPieChart } from '../charts/EmissionPctPieChart';
import { SubnetScreenerItem } from '@/types';
import { FaXTwitter as XLogo } from 'react-icons/fa6';
import { decimalFormatter } from '../charts/chart-utils';
import { useSubnetContext } from '@/context/subnet-context';

interface ParetoSectionProps {
    screenerData: SubnetScreenerItem[];
}

export function ParetoSection({ screenerData }: ParetoSectionProps) {
    const { loadError } = useSubnetContext();

    // Filter out inactive subnets (price = 0) for most charts
    const activeSubnets = useMemo(
        () => screenerData.filter(subnet => subnet.netuid !== 0 && subnet.alpha_in > 100),
        [screenerData]
    );

    const [sliceCount, setSliceCount] = useState<40 | 80 | 'all'>(40);
    const [isMobile, setIsMobile] = useState(false);

    useEffect(() => {
        const handleResize = () => {
            setIsMobile(window.innerWidth < 768);
        };
        window.addEventListener('resize', handleResize);
        handleResize();
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    function getSliced<T>(arr: T[]): T[] {
        if (sliceCount === 'all') return arr;
        return arr.slice(0, sliceCount);
    }

    // Prepare data for each chart
    const chartData = useMemo(() => {
        const prepareChartData = (
            field: keyof SubnetScreenerItem,
            data: SubnetScreenerItem[] = activeSubnets
        ) => {
            const filteredData = data
                .filter(subnet => typeof subnet[field] === 'number')
                .map(subnet => ({
                    name: subnet.subnet_name || `Subnet ${subnet.netuid}`,
                    value: subnet[field] as number,
                    netuid: subnet.netuid,
                }))
                .filter(item => !isNaN(item.value))
                .sort((a, b) => b.value - a.value); // Sort by value descending first

            return getSliced(filteredData);
        };

        return {
            emission: prepareChartData('emission_pct'),
            priceChange1d: prepareChartData('price_1d_pct_change'),
            priceChange7d: prepareChartData('price_7d_pct_change'),
            priceChange1m: prepareChartData('price_1m_pct_change'),
            realizedPnl: prepareChartData('realized_pnl_tao'),
            unrealizedPnl: prepareChartData('unrealized_pnl_tao').filter(
                item => item.netuid !== 97
            ),
            netVolume1h: prepareChartData('net_volume_tao_1h'),
            netVolume24h: prepareChartData('net_volume_tao_24h'),
            netVolume7d: prepareChartData('net_volume_tao_7d'),
            tao_liquidity: prepareChartData('tao_in'),
            hhi: prepareChartData('hhi'),
        };
    }, [activeSubnets, sliceCount, getSliced]);

    // Value formatters for different chart types
    const formatters = {
        emission: (val: number) => `${val.toFixed(2)}%`,
        priceChange: (val: number) => `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`,
        pnl: (val: number) => `${decimalFormatter(val, 2)} TAO`,
        volume: (val: number) => `${decimalFormatter(val, 2)} TAO`,
        tao_liquidity: (val: number) => `${decimalFormatter(val, 2)} TAO`,
        hhi: (val: number) => `${val.toFixed(4)}`,
    };

    const axisFormatters = {
        emission: (val: number) => val.toFixed(0) + '%',
        priceChange: (val: number) => val.toFixed(0) + '%',
        pnl: (val: number) => (val / 1000).toFixed(0) + 'k',
        volume: (val: number) => val.toFixed(0),
        tao_liquidity: (val: number) => (val / 1000).toFixed(0) + 'k',
        hhi: (val: number) => val.toFixed(2),
    };

    return (
        <div className="space-y-6">
            <div className="flex items-start justify-between space-y-2">
                <div>
                    <h2 className="hidden text-2xl font-bold md:block">Pareto</h2>
                    <h3 className="text-xl font-bold md:hidden">Pareto</h3>
                    <p className="text-muted-foreground text-sm">
                        <span>Pareto is a way of life </span>{' '}
                        {!isMobile && (
                            <a
                                href="https://x.com/const_reborn/status/1922019021379022996"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 hover:underline"
                            >
                                - @const_reborn
                                <XLogo size={14} />
                            </a>
                        )}
                        <br />
                        {!isMobile && (
                            <span className="mt-1 block text-xs italic">
                                In the pursuit of efficiency, we find that 80% of outcomes often
                                stem from 20% of causes. This principle transcends mere statistics.
                                It's a lens through which we can view the fundamental nature of
                                value creation, and it's rooted in Bittensor's design.
                            </span>
                        )}
                    </p>
                </div>
                <div className="flex gap-2">
                    {[40, 80, 'all'].map(option => (
                        <button
                            key={option}
                            className={
                                'rounded border px-3 py-1 text-xs font-medium ' +
                                (sliceCount === option
                                    ? 'bg-primary text-primary-foreground'
                                    : 'bg-background hover:bg-muted')
                            }
                            onClick={() => setSliceCount(option as 40 | 80 | 'all')}
                        >
                            {option === 'all' ? 'ALL' : option}
                        </button>
                    ))}
                </div>
            </div>

            {loadError && screenerData.length === 0 && (
                <p className="text-muted-foreground text-sm">{loadError}</p>
            )}

            {/* First Row: Emission Pie Chart and Emission % Bar Chart */}
            <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
                <div className="md:col-span-3">
                    <ParetoChart
                        data={chartData.emission}
                        title="Emission %"
                        axisFormatter={axisFormatters.emission}
                        valueFormatter={formatters.emission}
                        tooltipContent="Each block mints 1 TAO, which is then distributed across all subnets proportionally according to their emission percentages."
                    />
                </div>
                <div className="min-h-64 md:col-span-1">
                    <EmissionPctPieChart data={screenerData} title="Emission %" />
                </div>
            </div>

            {/* Second Row: Price Changes */}
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                <ParetoChart
                    data={chartData.priceChange1d}
                    title="24H Price Change"
                    axisFormatter={axisFormatters.priceChange}
                    valueFormatter={formatters.priceChange}
                />
                <ParetoChart
                    data={chartData.priceChange7d}
                    title="7D Price Change"
                    axisFormatter={axisFormatters.priceChange}
                    valueFormatter={formatters.priceChange}
                />
                <ParetoChart
                    data={chartData.priceChange1m}
                    title="1M Price Change"
                    axisFormatter={axisFormatters.priceChange}
                    valueFormatter={formatters.priceChange}
                />
            </div>

            {/* Third Row: PNL */}
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                <ParetoChart
                    data={chartData.realizedPnl}
                    title="Realized PNL"
                    axisFormatter={axisFormatters.pnl}
                    valueFormatter={formatters.pnl}
                />
                <ParetoChart
                    data={chartData.unrealizedPnl}
                    title="Unrealized PNL"
                    axisFormatter={axisFormatters.pnl}
                    valueFormatter={formatters.pnl}
                />
            </div>

            {/* Fourth Row: Net Volume */}
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                <ParetoChart
                    data={chartData.netVolume1h}
                    title="Net Volume 1H"
                    axisFormatter={axisFormatters.volume}
                    valueFormatter={formatters.volume}
                />
                <ParetoChart
                    data={chartData.netVolume24h}
                    title="Net Volume 24H"
                    axisFormatter={axisFormatters.volume}
                    valueFormatter={formatters.volume}
                />
                <ParetoChart
                    data={chartData.netVolume7d}
                    title="Net Volume 7D"
                    axisFormatter={axisFormatters.volume}
                    valueFormatter={formatters.volume}
                />
            </div>

            {/* Fourth Row */}
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                <ParetoChart
                    data={chartData.tao_liquidity}
                    title="TAO Liquidity"
                    axisFormatter={axisFormatters.tao_liquidity}
                    valueFormatter={formatters.tao_liquidity}
                />
                <ParetoChart
                    data={chartData.hhi}
                    title="HHI"
                    axisFormatter={axisFormatters.hhi}
                    valueFormatter={formatters.hhi}
                />
            </div>

            <div className="text-muted-foreground space-y-1 text-xs">
                <p>
                    <strong>Pareto Principle:</strong> we recommend you to read this{' '}
                    <a
                        href="https://timo37.substack.com/p/the-bittensor-standard"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-500 underline"
                    >
                        substack post
                    </a>
                    .
                </p>
                <p>
                    <strong>Net Volume:</strong> Difference between buy and sell volume (positive =
                    net buying pressure)
                </p>
                <p>
                    <strong>PNL:</strong> Profit and Loss - Realized (actual) vs Unrealized (paper)
                    gains/losses
                </p>
                <p>
                    <strong>HHI:</strong> Herfindahl-Hirschman Index - measures the concentration of
                    each subnet from 0 (perfectly competitive) to 1 (perfectly monopolistic).
                </p>
            </div>
        </div>
    );
}
