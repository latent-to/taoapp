'use client';

import React, { useRef, useEffect, useState } from 'react';
import Link from 'next/link';
import {
    FiTrendingUp,
    FiTrendingDown,
    FiHexagon,
    FiBarChart2,
    FiRefreshCw,
    FiLayers,
    FiCode,
} from 'react-icons/fi';
import { TaoMetrics } from '@/types';
import { formatNumber } from '@/lib/data-utils';
import { cn } from '@/lib/utils';
import { runtimeTitle, type RuntimeVersionInfo } from '@/hooks/useRuntimeVersion';

interface TaoMetricsMarqueeProps {
    taoMetrics: TaoMetrics;
    runtime?: RuntimeVersionInfo | null;
    className?: string;
}

export function TaoMetricsMarquee({ taoMetrics, runtime, className }: TaoMetricsMarqueeProps) {
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const blockIconRef = useRef<HTMLDivElement>(null);
    const loadingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [isBlockLoading, setIsBlockLoading] = useState(false);
    const [autoScrollInterval, setAutoScrollInterval] = useState<NodeJS.Timeout | null>(null);

    // Handle block link click
    const handleBlockClick = () => {
        setIsBlockLoading(true);

        // Clear any existing timeout
        if (loadingTimeoutRef.current) {
            clearTimeout(loadingTimeoutRef.current);
        }

        // Reset loading state after 5 seconds
        loadingTimeoutRef.current = setTimeout(() => {
            setIsBlockLoading(false);
            loadingTimeoutRef.current = null;
        }, 5000);
    };

    // Create all metric items for the marquee
    const metricItems = [
        {
            id: 'price',
            content: (
                <div className="flex items-center space-x-1 whitespace-nowrap">
                    <span className="font-medium">TAO</span>
                    <span className="font-bold">${formatNumber(taoMetrics?.price || 0, 2)}</span>
                    <span
                        className={`text-xs ${taoMetrics.percent_change_24h > 0 ? 'text-green-500' : 'text-red-500'}`}
                    >
                        {taoMetrics.percent_change_24h > 0 ? (
                            <FiTrendingUp className="mr-0.5 inline" size={10} />
                        ) : (
                            <FiTrendingDown className="mr-0.5 inline" size={10} />
                        )}
                        {taoMetrics.percent_change_24h.toFixed(2)}%
                    </span>
                </div>
            ),
        },
        {
            id: 'volume',
            content: (
                <div className="flex items-center space-x-1 whitespace-nowrap">
                    <FiBarChart2 size={12} className="text-primary mr-0.5" />
                    <span className="font-medium">1D Vol</span>
                    <span className="font-bold">
                        ${formatNumber(taoMetrics?.volume_24h || 0, 2)}
                    </span>
                    <span
                        className={`text-xs ${taoMetrics.volume_change_24h > 0 ? 'text-green-500' : 'text-red-500'}`}
                    >
                        {taoMetrics.volume_change_24h > 0 ? (
                            <FiTrendingUp className="mr-0.5 inline" size={10} />
                        ) : (
                            <FiTrendingDown className="mr-0.5 inline" size={10} />
                        )}
                        {taoMetrics.volume_change_24h.toFixed(0)}%
                    </span>
                </div>
            ),
        },
        {
            id: 'market_cap',
            content: (
                <div className="flex items-center space-x-1 whitespace-nowrap">
                    <FiHexagon size={12} className="text-primary mr-0.5" />
                    <span className="font-medium">MC</span>
                    <span className="font-bold">
                        ${formatNumber(taoMetrics?.market_cap || 0, 2)}
                    </span>
                </div>
            ),
        },
        {
            id: 'fdv',
            content: (
                <div className="flex items-center space-x-1 whitespace-nowrap">
                    <FiHexagon size={12} className="text-primary mr-0.5" />
                    <span className="font-medium">FDV</span>
                    <span className="font-bold">${formatNumber(taoMetrics?.fdv || 0, 2)}</span>
                </div>
            ),
        },
        {
            id: 'supply',
            content: (
                <div className="flex items-center space-x-1 whitespace-nowrap">
                    <FiRefreshCw size={12} className="text-primary mr-0.5" />
                    <span className="font-medium">Circ. Supply</span>
                    <span className="font-bold">
                        {taoMetrics.circulating_supply
                            ? `${(taoMetrics.circulating_supply / 1_000_000).toFixed(2)}M`
                            : '0.00M'}
                    </span>
                </div>
            ),
        },
        {
            id: 'block',
            content: (
                <div className="flex items-center space-x-1 whitespace-nowrap">
                    <div ref={blockIconRef} className={isBlockLoading ? 'animate-spin' : ''}>
                        <FiLayers size={12} className="text-primary mr-0.5" />
                    </div>
                    {taoMetrics.max_block_number ? (
                        <Link
                            href={`/block/${taoMetrics.max_block_number}`}
                            onClick={handleBlockClick}
                            className="flex cursor-pointer items-center space-x-1 transition-opacity hover:opacity-70"
                        >
                            <span className="font-medium">Block</span>
                            <span className="font-bold">
                                {taoMetrics.max_block_number.toLocaleString()}
                            </span>
                        </Link>
                    ) : (
                        <>
                            <span className="font-medium opacity-50">Block</span>
                            <span className="font-bold opacity-50">0</span>
                        </>
                    )}
                </div>
            ),
        },
        {
            id: 'runtime',
            content: (
                <div className="flex items-center space-x-1 whitespace-nowrap">
                    <FiCode size={12} className="text-primary mr-0.5" />
                    {runtime != null ? (
                        <Link
                            href="/runtime"
                            aria-label={`Runtime ${runtime.specVersion}`}
                            className="flex cursor-pointer items-center space-x-1 transition-opacity hover:opacity-70"
                            title={runtimeTitle(runtime)}
                        >
                            <span className="font-medium">Runtime</span>
                            <span className="font-bold tabular-nums">{runtime.specVersion}</span>
                        </Link>
                    ) : (
                        <>
                            <span className="font-medium opacity-50">Runtime</span>
                            <span className="font-bold opacity-50">—</span>
                        </>
                    )}
                </div>
            ),
        },
    ];

    // Auto-scroll function
    const autoScroll = () => {
        if (!scrollContainerRef.current || isDragging) return;

        const container = scrollContainerRef.current;
        const maxScrollLeft = container.scrollWidth - container.clientWidth;

        // If we're at the end, scroll back to the beginning
        if (container.scrollLeft >= maxScrollLeft - 10) {
            container.scrollTo({ left: 0, behavior: 'smooth' });
        } else {
            // Scroll to the next item (approximately 1/3 of container width)
            const scrollAmount = container.clientWidth / 3;
            container.scrollBy({ left: scrollAmount, behavior: 'smooth' });
        }
    };

    // Set up auto-scroll interval
    useEffect(() => {
        const interval = setInterval(autoScroll, 7500); // 7.5 seconds
        setAutoScrollInterval(interval);

        return () => {
            if (interval) clearInterval(interval);

            // Clean up loading timeout
            if (loadingTimeoutRef.current) {
                clearTimeout(loadingTimeoutRef.current);
            }
        };
    }, [isDragging]);

    // Handle touch/mouse events to detect manual scrolling
    const handleTouchStart = () => {
        setIsDragging(true);
        if (autoScrollInterval) {
            clearInterval(autoScrollInterval);
        }
    };

    const handleTouchEnd = () => {
        setIsDragging(false);
        // Restart auto-scroll after 3 seconds of inactivity
        setTimeout(() => {
            if (!isDragging) {
                const interval = setInterval(autoScroll, 7500);
                setAutoScrollInterval(interval);
            }
        }, 5000);
    };

    return (
        <div
            className={cn(
                'border-border bg-background/95 border-b text-xs text-white backdrop-blur-sm',
                className
            )}
        >
            <div
                ref={scrollContainerRef}
                className="scrollbar-hide flex h-8 items-center gap-6 overflow-x-auto px-2 py-0"
                style={{
                    scrollbarWidth: 'none',
                    msOverflowStyle: 'none',
                }}
                onTouchStart={handleTouchStart}
                onTouchEnd={handleTouchEnd}
                onMouseDown={handleTouchStart}
                onMouseUp={handleTouchEnd}
            >
                {metricItems.map(item => (
                    <div key={item.id} className="flex-shrink-0">
                        {item.content}
                    </div>
                ))}
            </div>
        </div>
    );
}
