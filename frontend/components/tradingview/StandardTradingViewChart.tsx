'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ResolutionString } from '@/lib/advanced-chart-types';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';

export interface StandardTradingViewChartProps {
    standardSymbol: string;
}

export default function StandardTradingViewChart({
    standardSymbol,
}: StandardTradingViewChartProps) {
    const pairs = [
        { value: 'MEXC:TAOUSDT', label: 'TAO/USDT' },
        { value: 'BINANCE:TAOBTC', label: 'TAO/BTC' },
        { value: 'COINBASE:TAOUSD', label: 'TAO/USD' },
        { value: 'BITVAVO:TAOEUR', label: 'TAO/EUR' },
        { value: 'UPBIT:TAOKRW', label: 'TAO/KRW' },
        { value: 'BITKUB:TAOTHB', label: 'TAO/THB' },
        { value: 'BINANCE:TAOJPY', label: 'TAO/JPY' },
        { value: 'BINANCE:TAOIDR', label: 'TAO/IDR' },
        { value: 'BINANCE:TAOTRY', label: 'TAO/TRY' },
        { value: 'UNISWAP3ETH:WTAOWETH_433A00', label: 'TAO/WETH' },
        { value: 'CRYPTOCAP:TAOB', label: 'TAO Market Cap' },
        { value: 'CRYPTOCAP:TAOB.D', label: 'TAO % Dominance' },
    ];

    const [currentSymbol, setCurrentSymbol] = useState(standardSymbol);
    const [isLoaded, setIsLoaded] = useState(false);
    const tvWidget = useRef<any>(null);
    const chartContainerRef = useRef<HTMLDivElement>(null);
    const scriptRef = useRef<HTMLScriptElement | null>(null);

    // Load external TradingView script
    useEffect(() => {
        // Check if script already exists
        const existingScript = document.querySelector(
            'script[src="https://s3.tradingview.com/tv.js"]'
        );
        if (existingScript) {
            setIsLoaded(true);
            return;
        }

        const script = document.createElement('script');
        script.src = 'https://s3.tradingview.com/tv.js';
        script.async = true;
        script.onload = () => setIsLoaded(true);
        script.onerror = () => console.error('Failed to load TradingView widget');
        document.head.appendChild(script);
        scriptRef.current = script;

        return () => {
            // Clean up script when component unmounts
            if (scriptRef.current && scriptRef.current.parentNode) {
                scriptRef.current.parentNode.removeChild(scriptRef.current);
            }
            // Also clean up the global TradingView object
            if (typeof window !== 'undefined' && (window as any).TradingView) {
                delete (window as any).TradingView;
            }
        };
    }, []);

    // Create/update widget when symbol changes
    useEffect(() => {
        if (!isLoaded || !chartContainerRef.current) return;

        // Clean up previous widget
        if (tvWidget.current) {
            try {
                tvWidget.current.remove();
            } catch (error) {
                console.warn('Failed to remove previous TradingView widget:', error);
            }
            tvWidget.current = null;
        }

        // Ensure container is empty
        if (chartContainerRef.current) {
            chartContainerRef.current.innerHTML = '';
        }

        // Create new widget
        let cancelled = false;
        const timers: ReturnType<typeof setTimeout>[] = [];
        try {
            const container = chartContainerRef.current;
            const widget = new (window as any).TradingView.widget({
                autosize: true,
                container: chartContainerRef.current,
                interval: '1H' as ResolutionString,
                locale: 'en',
                symbol: currentSymbol,
                theme: 'dark',
                enable_publishing: false,
                allow_symbol_change: false,
                hide_top_toolbar: false,
                withdateranges: true,
                hide_side_toolbar: false,
                save_image: true,
                details: true,
                calendar: true,
                hide_legend: false,
                disabled_features: [
                    'header_compare',
                    'study_templates',
                    'display_market_status',
                    'header_symbol_search',
                ],
                overrides: {
                    'paneProperties.background': '#1c1c1c',
                    'paneProperties.backgroundType': 'solid',
                    'scalesProperties.textColor': '#e0e0e0',
                    'scalesProperties.backgroundColor': '#1c1c1c',
                    'paneProperties.vertGridProperties.color': '#2a2e39',
                    'paneProperties.horzGridProperties.color': '#2a2e39',
                    'symbolWatermarkProperties.transparency': 90,
                },
                container_id: chartContainerRef.current.id,
            } as any);
            tvWidget.current = widget;
            // The embedded chart lays itself out from the iframe size it sees
            // while loading and only relayouts on an iframe resize event, so a
            // layout shift mid-load (the Select closing) leaves the panes at a
            // stale width. Nudge the iframe size to force a resize event. The
            // ready message arrives on iframe load, before the chart itself is
            // mounted, so nudge again once quotes flow and on timed fallbacks.
            const nudge = () => {
                if (cancelled) return;
                const iframe = container.querySelector('iframe');
                if (!iframe) return;
                iframe.style.width = 'calc(100% - 1px)';
                iframe.style.height = 'calc(100% - 1px)';
                // Restore two frames later: the shrunk size must survive a
                // full rendering step, or the browser only sees a no-op and
                // the iframe never gets a resize event.
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        if (cancelled) return;
                        iframe.style.width = '100%';
                        iframe.style.height = '100%';
                    });
                });
            };
            if (typeof widget.ready === 'function') {
                widget.ready(() => {
                    if (cancelled) return;
                    nudge();
                    timers.push(setTimeout(nudge, 1000), setTimeout(nudge, 3000));
                    if (typeof widget.subscribeToQuote === 'function') {
                        let quoted = false;
                        widget.subscribeToQuote(() => {
                            if (quoted) return;
                            quoted = true;
                            nudge();
                        });
                    }
                });
            }
        } catch (error) {
            console.error('Failed to create TradingView widget:', error);
        }

        return () => {
            cancelled = true;
            timers.forEach(clearTimeout);
            if (tvWidget.current) {
                try {
                    tvWidget.current.remove();
                } catch (error) {
                    console.warn('Widget cleanup error (likely due to navigation):', error);
                }
                tvWidget.current = null;
            }
        };
    }, [currentSymbol, isLoaded]);

    return (
        <div className="flex h-full w-full flex-col">
            <div className="flex shrink-0 items-center py-2 pr-2 pl-0">
                <Select value={currentSymbol} onValueChange={setCurrentSymbol}>
                    <SelectTrigger className="w-[180px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {pairs.map(pair => (
                            <SelectItem key={pair.value} value={pair.value}>
                                {pair.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            <div
                ref={chartContainerRef}
                id={`tv_standard_${currentSymbol.replace(':', '_')}`}
                className="min-h-0 w-full flex-1"
            />
        </div>
    );
}
