'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
    FiTrendingUp,
    FiTrendingDown,
    FiHexagon,
    FiBarChart2,
    FiRefreshCw,
    FiLayers,
    FiCode,
    FiArrowDownLeft,
} from 'react-icons/fi';
import { MdOutlineRefresh } from 'react-icons/md';
import { gsap } from 'gsap';
import { TextPlugin } from 'gsap/TextPlugin';
import { TaoMetricsMarquee } from './TaoMetricsMarquee';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { runtimeTitle, useRuntimeVersion } from '@/hooks/useRuntimeVersion';
import { formatNumber } from '@/lib/data-utils';
import { Button } from './ui/button';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { isStaleServerActionError } from '@/lib/stale-server-action';
import { dataErrorMessage, logDataError } from '@/lib/data-error';

// Register GSAP plugin
gsap.registerPlugin(TextPlugin);

export function TaoMetricsClient() {
    const {
        data: taoMetrics,
        isLoading,
        error,
        isRefetching,
        refetch,
        dataUpdatedAt,
    } = useTaoMetricsQuery();
    const { api, isConnected, reconnect } = useSubtensorApi();
    const runtime = useRuntimeVersion();
    const [blockNumber, setBlockNumber] = useState<number | null>(null);
    const [isMobile, setIsMobile] = useState(false);
    const [isScrolled, setIsScrolled] = useState(false);
    const [isBlockLoading, setIsBlockLoading] = useState(false);
    const [lingerRefetchSpin, setLingerRefetchSpin] = useState(false);
    const isRefetchingRef = useRef(false);
    isRefetchingRef.current = isRefetching;

    // Refs for GSAP animations
    const blockNumberRef = useRef<HTMLSpanElement>(null);
    const blockIconRef = useRef<HTMLDivElement>(null);
    const loadingAnimationRef = useRef<gsap.core.Tween | null>(null);
    const loadingTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    // Function to handle block link click
    const handleBlockClick = () => {
        if (!blockIconRef.current || isBlockLoading) return;

        setIsBlockLoading(true);

        // Kill any existing loading animation
        if (loadingAnimationRef.current) {
            loadingAnimationRef.current.kill();
        }

        // Clear any existing timeout
        if (loadingTimeoutRef.current) {
            clearTimeout(loadingTimeoutRef.current);
        }

        // Start continuous spinning animation
        loadingAnimationRef.current = gsap.to(blockIconRef.current, {
            rotation: '+=360',
            duration: 1,
            ease: 'linear',
            repeat: -1,
        });

        // Reset loading state after 5 seconds and clean up animation
        loadingTimeoutRef.current = setTimeout(() => {
            if (loadingAnimationRef.current) {
                loadingAnimationRef.current.kill();
            }
            // Reset rotation to 0
            if (blockIconRef.current) {
                gsap.set(blockIconRef.current, { rotation: 0 });
            }
            setIsBlockLoading(false);
            loadingTimeoutRef.current = null;
        }, 5000);
    };

    // Function to animate block number update
    const animateBlockNumber = React.useCallback(
        (newBlockNumber: number) => {
            if (!blockNumberRef.current || !blockIconRef.current) return;

            const formattedNumber = newBlockNumber.toLocaleString('en-US');

            // Create timeline for coordinated animations
            const tl = gsap.timeline();

            // Only spin the icon if not in loading state
            if (!isBlockLoading) {
                // Spin the icon
                tl.to(
                    blockIconRef.current,
                    {
                        rotation: 360,
                        duration: 0.6,
                        ease: 'power2.out',
                    },
                    0
                );
            }

            // Create scramble effect by rapidly changing between random numbers
            const scrambleDuration = 0.5;
            const scrambleSteps = 8;

            // Get the digit count of the target number to maintain consistent width
            const targetDigitCount = newBlockNumber.toString().length;

            for (let i = 0; i < scrambleSteps; i++) {
                // Generate random number with same digit count
                const minValue = Math.pow(10, targetDigitCount - 1);
                const maxValue = Math.pow(10, targetDigitCount) - 1;
                const randomNumber = Math.floor(
                    Math.random() * (maxValue - minValue + 1) + minValue
                );

                tl.to(
                    blockNumberRef.current,
                    {
                        duration: scrambleDuration / scrambleSteps,
                        text: randomNumber.toLocaleString('en-US'),
                        ease: 'none',
                    },
                    i * (scrambleDuration / scrambleSteps)
                );
            }

            // Final number reveal
            tl.to(
                blockNumberRef.current,
                {
                    duration: 0.2,
                    text: formattedNumber,
                    ease: 'power2.out',
                },
                scrambleDuration
            );

            // Add a subtle scale pulse
            tl.fromTo(
                blockNumberRef.current,
                { scale: 1 },
                {
                    scale: 1.08,
                    duration: 0.15,
                    ease: 'power2.out',
                    yoyo: true,
                    repeat: 1,
                },
                scrambleDuration + 0.1
            );

            // Add a glow effect
            tl.fromTo(
                blockNumberRef.current,
                { textShadow: '0 0 0px rgba(59, 130, 246, 0)' },
                {
                    textShadow: '0 0 8px rgba(59, 130, 246, 0.6)',
                    duration: 0.3,
                    ease: 'power2.out',
                    yoyo: true,
                    repeat: 1,
                },
                scrambleDuration
            );
        },
        [isBlockLoading]
    );

    useEffect(() => {
        // Mobile detection and resize listener
        setIsMobile(window.innerWidth < 768);
        const handleResize = () => setIsMobile(window.innerWidth < 768);

        // Scroll listener
        const handleScroll = () => setIsScrolled(window.scrollY > 0);

        window.addEventListener('resize', handleResize);
        window.addEventListener('scroll', handleScroll);

        return () => {
            window.removeEventListener('resize', handleResize);
            window.removeEventListener('scroll', handleScroll);

            // Clean up loading timeout
            if (loadingTimeoutRef.current) {
                clearTimeout(loadingTimeoutRef.current);
            }

            // Clean up loading animation
            if (loadingAnimationRef.current) {
                loadingAnimationRef.current.kill();
            }
        };
    }, []);

    // Refs to avoid recreating the subscription on every block
    const blockNumberRef2 = useRef(blockNumber);
    blockNumberRef2.current = blockNumber;
    const animateBlockNumberRef = useRef(animateBlockNumber);
    animateBlockNumberRef.current = animateBlockNumber;

    useEffect(() => {
        if (!api || !isConnected) return;

        let unsub: () => void;

        const subscribeNewHeads = async () => {
            try {
                unsub = await api.rpc.chain.subscribeNewHeads((header: any) => {
                    const newBlockNumber = header.number.toNumber();
                    setBlockNumber(newBlockNumber);

                    // Trigger animation only if we have a previous block number
                    if (blockNumberRef2.current !== null) {
                        animateBlockNumberRef.current(newBlockNumber);
                    }
                });
            } catch (error) {
                console.error('Failed to subscribe to new heads:', error);
            }
        };

        subscribeNewHeads();
        return () => unsub && unsub();
    }, [api, isConnected]);

    useEffect(() => {
        if (isRefetching) {
            setLingerRefetchSpin(true);
        }
    }, [isRefetching]);

    useEffect(() => {
        if (error) logDataError(error, 'TAO metrics');
    }, [error]);

    const handleRefetchIconSpinIteration = () => {
        if (!isRefetchingRef.current) {
            setLingerRefetchSpin(false);
        }
    };

    const showRefetchSpin = isRefetching || lingerRefetchSpin;
    const metricsFailed = Boolean(error);
    const metricsUserMessage = metricsFailed ? dataErrorMessage(error, 'TAO metrics') : null;

    const isStaleDeploy = error != null && isStaleServerActionError(error);

    // This bar owns TAO metrics. A failed load stays in this component — never
    // a fabricated price, never a site-wide dump of unrelated errors.
    if (error && !isStaleDeploy && !taoMetrics) {
        return (
            <div className="text-muted-foreground border-border border-b px-2 py-0.5 text-xs">
                <p>{metricsUserMessage}</p>
            </div>
        );
    }

    if (isLoading || !taoMetrics) {
        return (
            <div className="border-border bg-muted/20 flex h-8 items-center justify-between border-b px-2">
                {[...Array(6)].map((_, index) => (
                    <div key={index} className="bg-card h-3 w-1/6 animate-pulse rounded-sm"></div>
                ))}
            </div>
        );
    }

    // A refetch failure leaves the previous metrics on screen; mark them so the
    // numbers are not read as current.
    const lastUpdatedLabel = dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : null;

    const staleMarker = metricsFailed ? (
        <Tooltip>
            <TooltipTrigger asChild>
                <span className="text-muted-foreground border-border shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase">
                    Stale
                </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-xs">
                {metricsUserMessage}
                {lastUpdatedLabel ? ` Last updated ${lastUpdatedLabel}.` : ''}
            </TooltipContent>
        </Tooltip>
    ) : null;

    const switchToLiteButton = (
        <Button asChild variant="walletAction" size="walletAction" className="group font-inter">
            <Link href="/">
                Switch to Lite
                <FiArrowDownLeft className="size-3.5 opacity-70 transition-transform group-hover:-translate-x-0.5 group-hover:translate-y-0.5 sm:size-4" />
            </Link>
        </Button>
    );

    const runtimeChip = (
        <div className="flex shrink-0 items-center">
            <FiCode size={12} className="text-primary mr-0.5" />
            <span className="mr-0.5 font-medium">Runtime</span>
            {runtime != null ? (
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Link
                            href="/runtime"
                            aria-label={`Runtime ${runtime.specVersion}`}
                            className="inline-block w-7 cursor-pointer text-right font-bold tabular-nums transition-opacity hover:opacity-70"
                        >
                            {runtime.specVersion}
                        </Link>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{runtimeTitle(runtime)}</TooltipContent>
                </Tooltip>
            ) : (
                <div className="inline-block h-4 w-7 animate-pulse rounded bg-gray-700"></div>
            )}
        </div>
    );

    const blockChip = (
        <div className="flex shrink-0 items-center justify-end">
            <div ref={blockIconRef}>
                <FiLayers size={12} className="text-primary mr-0.5" />
            </div>
            <span className="mr-0.5 font-medium">Block</span>
            {blockNumber ? (
                <Link
                    href={`/block/${blockNumber}`}
                    onClick={handleBlockClick}
                    className="inline-block w-[72px] cursor-pointer text-right font-bold tabular-nums transition-opacity hover:opacity-70"
                >
                    <span ref={blockNumberRef}>{blockNumber.toLocaleString('en-US')}</span>
                </Link>
            ) : (
                <div className="inline-block h-4 w-[72px] animate-pulse rounded bg-gray-700"></div>
            )}
        </div>
    );

    // Use marquee for mobile — metrics scroll in the space left of the pinned button
    if (isMobile) {
        return (
            <div
                className={`sticky top-0 z-50 -mx-2 transition-shadow duration-200 ${isScrolled ? 'shadow-md' : ''}`}
            >
                <div className="border-border bg-background/95 flex items-center border-b backdrop-blur-sm">
                    <div className="min-w-0 flex-1 overflow-hidden pl-2">
                        <TaoMetricsMarquee
                            taoMetrics={taoMetrics}
                            runtime={runtime}
                            className="border-b-0 bg-transparent"
                        />
                    </div>
                    {/* Shell already provides pt-2 (8px); skip extra top padding so it matches Lite landing. */}
                    <div className="flex shrink-0 items-center gap-2 pr-2 pb-1 pl-2">
                        {staleMarker}
                        {switchToLiteButton}
                    </div>
                </div>
                {metricsFailed && (
                    <div className="text-muted-foreground border-border bg-background/95 border-b px-2 py-0.5 text-[11px]">
                        {metricsUserMessage}
                    </div>
                )}
            </div>
        );
    }

    // Desktop layout — metrics scroll between the left edge and the pinned Lite button
    return (
        <div
            className={`sticky top-0 z-50 -mx-2 transition-shadow duration-200 ${isScrolled ? 'shadow-md' : ''}`}
        >
            {/* pt-2: 8px above Switch to Lite (shell uses md:pt-0 on desktop) to match landing */}
            <div className="border-border bg-background/95 flex items-center gap-2 border-b pt-2 pr-2 pb-1 pl-2 text-xs text-white backdrop-blur-sm">
                <div className="scrollbar-hide flex min-w-0 flex-1 items-center justify-between gap-6 overflow-x-auto">
                    {/* TAO */}
                    <div className="flex shrink-0 items-center space-x-1">
                        <div className="flex items-center">
                            <span className="font-medium">TAO</span>
                        </div>
                        <div className="flex items-center">
                            <span className="font-bold">
                                ${formatNumber(taoMetrics?.price || 0, 2)}
                            </span>
                            <span
                                className={`ml-1 text-xs ${taoMetrics.percent_change_24h > 0 ? 'text-green-500' : 'text-red-500'}`}
                            >
                                {taoMetrics.percent_change_24h > 0 ? (
                                    <FiTrendingUp className="mr-0.5 inline" size={10} />
                                ) : (
                                    <FiTrendingDown className="mr-0.5 inline" size={10} />
                                )}
                                {taoMetrics.percent_change_24h.toFixed(2)}%
                            </span>
                        </div>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant={'ghost'}
                                    size={'icon'}
                                    onClick={() => refetch()}
                                    className="size-5"
                                    disabled={showRefetchSpin}
                                >
                                    <MdOutlineRefresh
                                        className={cn('text-primary size-4', {
                                            'animate-spin duration-700': showRefetchSpin,
                                        })}
                                        onAnimationIteration={handleRefetchIconSpinIteration}
                                    />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom" className="max-w-xs">
                                Refresh TAO metrics (Automatically refreshes every 5 minutes)
                            </TooltipContent>
                        </Tooltip>
                        {staleMarker}
                    </div>

                    {/* 1D Volume */}
                    <div className="flex shrink-0 items-center space-x-1">
                        <div className="flex items-center">
                            <FiBarChart2 size={12} className="text-primary mr-0.5" />
                            <span className="font-medium">1D Vol</span>
                        </div>
                        <div className="flex items-center">
                            <span className="font-bold">
                                ${formatNumber(taoMetrics?.volume_24h || 0, 2)}
                            </span>
                            <span
                                className={`ml-1 text-xs ${taoMetrics.volume_change_24h > 0 ? 'text-green-500' : 'text-red-500'}`}
                            >
                                {taoMetrics.volume_change_24h > 0 ? (
                                    <FiTrendingUp className="mr-0.5 inline" size={10} />
                                ) : (
                                    <FiTrendingDown className="mr-0.5 inline" size={10} />
                                )}
                                {taoMetrics.volume_change_24h.toFixed(0)}%
                            </span>
                        </div>
                    </div>

                    {/* Market Cap */}
                    <div className="flex shrink-0 items-center">
                        <FiHexagon size={12} className="text-primary mr-0.5" />
                        <span className="mr-0.5 font-medium">MC</span>
                        <span className="font-bold">
                            ${formatNumber(taoMetrics?.market_cap || 0, 2)}
                        </span>
                    </div>

                    {/* FDV */}
                    <div className="flex shrink-0 items-center">
                        <FiHexagon size={12} className="text-primary mr-0.5" />
                        <span className="mr-0.5 font-medium">FDV</span>
                        <span className="font-bold">${formatNumber(taoMetrics?.fdv || 0, 2)}</span>
                    </div>

                    {/* Circ Supply - Only show on desktop and wider screens */}
                    <div className="hidden shrink-0 items-center space-x-1 xl:flex">
                        <FiRefreshCw size={12} className="text-primary" />
                        <span className="font-medium">Circ. Supply</span>
                        <span className="font-bold">
                            {taoMetrics.circulating_supply
                                ? `${(taoMetrics.circulating_supply / 1_000_000).toFixed(2)}M`
                                : '0.00M'}
                        </span>
                    </div>

                    {blockChip}
                    {runtimeChip}
                </div>

                {switchToLiteButton}
            </div>
            {metricsFailed && (
                <div className="text-muted-foreground border-border bg-background/95 border-b px-2 py-0.5 text-[11px]">
                    {metricsUserMessage}
                </div>
            )}
        </div>
    );
}
