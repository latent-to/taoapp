'use client';

import { useEffect } from 'react';
import { FiTrendingDown, FiTrendingUp } from 'react-icons/fi';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { dataErrorMessage, logDataError } from '@/lib/data-error';
import { cn } from '@/lib/utils';
import type { TaoMetrics } from '@/types';

/** A price rendered by the server stays fresh for 30s, so the client does not refetch it immediately. */
const FRESH_FOR_MS = 30_000;

interface LiteTaoPriceProps {
    initialMetrics?: TaoMetrics;
    fetchedAt?: number;
}

function formatUsdPrice(value: number): string {
    return value.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
}

export function LiteTaoPrice({ initialMetrics, fetchedAt }: LiteTaoPriceProps) {
    const {
        data: taoMetrics,
        isLoading,
        error,
        dataUpdatedAt,
    } = useTaoMetricsQuery(
        initialMetrics
            ? {
                  initialData: initialMetrics,
                  initialDataUpdatedAt: fetchedAt,
                  staleTime: FRESH_FOR_MS,
              }
            : undefined
    );

    useEffect(() => {
        if (error) logDataError(error, 'TAO metrics');
    }, [error]);

    if (isLoading || (!taoMetrics && !error)) return null;

    if (!taoMetrics) {
        return (
            <p className="font-inter text-sm text-neutral-400" data-testid="lite-tao-price">
                {dataErrorMessage(error, 'TAO metrics')}
            </p>
        );
    }

    const change = taoMetrics.percent_change_24h;
    const roundedChange = Number(change.toFixed(2));
    const changeClass =
        roundedChange === 0
            ? 'text-neutral-500'
            : change > 0
              ? 'text-emerald-400'
              : 'text-rose-400';
    const priceLabel = formatUsdPrice(taoMetrics.price);
    const lastUpdatedLabel = dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : null;
    const metricsUserMessage = error ? dataErrorMessage(error, 'TAO metrics') : null;

    return (
        <div
            className="font-inter flex h-9 items-center gap-2 text-sm"
            data-testid="lite-tao-price"
            aria-label={`TAO price $${priceLabel}, ${roundedChange.toFixed(2)} percent over 24 hours`}
        >
            <span className="text-xs tracking-widest text-neutral-400 uppercase">TAO</span>
            <span className="font-semibold text-white tabular-nums">${priceLabel}</span>
            <span className={cn('inline-flex items-center gap-0.5 tabular-nums', changeClass)}>
                {roundedChange > 0 ? (
                    <FiTrendingUp className="size-3" aria-hidden />
                ) : roundedChange < 0 ? (
                    <FiTrendingDown className="size-3" aria-hidden />
                ) : null}
                {roundedChange.toFixed(2)}%
            </span>
            {metricsUserMessage ? (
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
            ) : null}
        </div>
    );
}
