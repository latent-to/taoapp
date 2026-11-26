'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { cn } from '@/lib/utils';
import {
    ConnectionStatusStore,
    DatafeedConnectionStatus,
    INITIAL_CONNECTION_STATUS,
    isDataStale,
} from '@/datafeed/connection';

type StatusTone = 'warning' | 'error';

interface StatusDescription {
    label: string;
    tone: StatusTone;
}

/** Returns null when nothing should be shown: idle, healthy, or the initial connect. */
export function describeConnection(
    status: DatafeedConnectionStatus,
    now: number
): StatusDescription | null {
    if (status.state === 'idle' || status.state === 'connecting') {
        return null;
    }

    if (status.state === 'reconnecting') {
        return { label: 'Reconnecting', tone: 'warning' };
    }

    if (status.state === 'disconnected') {
        return { label: 'Disconnected', tone: 'error' };
    }

    if (isDataStale(status, now)) {
        return { label: 'Stale', tone: 'warning' };
    }

    return null;
}

const TONE_CLASSES: Record<StatusTone, { dot: string; pill: string }> = {
    warning: { dot: 'bg-amber-400', pill: 'border-amber-400/30 text-amber-300' },
    error: { dot: 'bg-red-500', pill: 'border-red-500/30 text-red-400' },
};

function useNow(isActive: boolean): number {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (!isActive) return;

        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1_000);
        return () => clearInterval(timer);
    }, [isActive]);

    return now;
}

interface ChartConnectionStatusProps {
    connectionStatus: ConnectionStatusStore;
    className?: string;
}

/**
 * Warns, over the top-right of the chart, that the stream stopped feeding candles. A healthy
 * stream renders nothing, so the chart keeps its full height and stays free of chrome.
 */
export function ChartConnectionStatus({ connectionStatus, className }: ChartConnectionStatusProps) {
    const status = useSyncExternalStore(
        connectionStatus.subscribe,
        connectionStatus.getSnapshot,
        () => INITIAL_CONNECTION_STATUS
    );
    const now = useNow(status.state !== 'idle');

    const description = describeConnection(status, now);
    if (!description) return null;

    const { label, tone } = description;
    const toneClasses = TONE_CLASSES[tone];

    return (
        <div
            role="status"
            aria-live="polite"
            title={status.lastError ?? undefined}
            className={cn(
                'bg-background/90 absolute top-11 right-20 z-10 flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm',
                toneClasses.pill,
                className
            )}
        >
            <span className={cn('h-1.5 w-1.5 rounded-full', toneClasses.dot)} />
            {label}
        </div>
    );
}
