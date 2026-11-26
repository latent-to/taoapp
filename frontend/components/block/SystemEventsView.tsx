'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { FiCheck, FiLink, FiPackage } from 'react-icons/fi';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { fetchEventsForBlock } from '@/lib/tao-api-service';
import {
    getEventIcon,
    formatFieldName,
    formatEventValue,
} from '@/components/extrinsics/ExtrinsicDetails';
import { U16MAX } from '@/lib/constants';

type Event = Record<string, Date | number | boolean | string | null>;

// How many event cards render initially and per "Show more" click — blocks can
// carry hundreds of system events (one per emission payout), so render lazily.
const EVENTS_PAGE_SIZE = 48;

interface SystemEventsViewProps {
    blockNumber: number;
}

// A #event-{event_idx} URL hash requests scrolling to and highlighting that
// event once loaded. Cards can be paginated out of the DOM, so the browser's
// native anchor scrolling can't handle this — it's done in effects below.
function parseEventHash(): number | null {
    const match = /^#event-(\d+)$/.exec(window.location.hash);
    return match ? Number(match[1]) : null;
}

// Single source of the badge label so counting and filtering can't disagree
// on events with a missing/empty module_name
function getModuleName(event: Event): string {
    return (event.module_name as string) || 'Unknown';
}

// A block's system events: events emitted by the chain during block
// initialization/finalization (emission payouts, scheduled tasks) rather than
// by an extrinsic. They are indexed under the sentinel extrinsic index U16MAX.
// Rendered in the block page's "System Events" tab (/blocks/{number}/events).
export function SystemEventsView({ blockNumber }: SystemEventsViewProps) {
    const [events, setEvents] = useState<Event[]>([]);
    // Which block the loaded state belongs to — on soft navigation the prop
    // updates a paint before the load effect runs, so render gates on this to
    // avoid flashing the new block's header with the old block's data
    const [loadedBlock, setLoadedBlock] = useState<number | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    // Tagged with the block it belongs to so a failure from a previous block
    // never renders under a newly navigated-to block number
    const [error, setError] = useState<{ block: number; message: string } | null>(null);
    const [visibleCount, setVisibleCount] = useState(EVENTS_PAGE_SIZE);
    const [moduleFilter, setModuleFilter] = useState<string | null>(null);
    const [highlightEventIdx, setHighlightEventIdx] = useState<number | null>(null);
    const [highlightActive, setHighlightActive] = useState(false);
    const [copiedEventIdx, setCopiedEventIdx] = useState<number | null>(null);

    useEffect(() => {
        let cancelled = false;

        // Soft navigation between blocks reuses this component — drop the
        // previous block's filter and pagination state
        setModuleFilter(null);
        setVisibleCount(EVENTS_PAGE_SIZE);
        setHighlightActive(false);
        setHighlightEventIdx(parseEventHash());

        // A near-tip block reaches the indexer before its events do, so an
        // empty (or failed) load retries on a block-time cadence until events
        // arrive. Bounded so a nonexistent block number doesn't poll forever —
        // the cap comfortably covers realistic indexer lag behind the tip.
        const RETRY_INTERVAL_MS = 12_000;
        const MAX_RETRIES = 25;
        let attempts = 0;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        // Whether any attempt for this block has succeeded (even with zero
        // events) — a failed background retry after that keeps the current
        // view instead of replacing it with the error state
        let loadedOnce = false;

        const scheduleRetry = () => {
            if (attempts >= MAX_RETRIES) return;
            attempts += 1;
            retryTimer = setTimeout(() => load(true), RETRY_INTERVAL_MS);
        };

        const load = async (isRetry: boolean) => {
            try {
                if (!isRetry) {
                    setIsLoading(true);
                    setError(null);
                }

                const eventsResult = await fetchEventsForBlock(blockNumber, U16MAX);
                if (cancelled) return;

                loadedOnce = true;
                setEvents(eventsResult);
                setLoadedBlock(blockNumber);
                setError(null);
                if (eventsResult.length === 0) {
                    scheduleRetry();
                }
            } catch (err) {
                if (!cancelled) {
                    console.error('Failed to load system events:', err);
                    if (!loadedOnce) {
                        setError({
                            block: blockNumber,
                            message: 'Failed to load system events for this block',
                        });
                    }
                    scheduleRetry();
                }
            } finally {
                if (!cancelled && !isRetry) {
                    setIsLoading(false);
                }
            }
        };

        load(false);
        return () => {
            cancelled = true;
            if (retryTimer !== undefined) {
                clearTimeout(retryTimer);
            }
        };
    }, [blockNumber]);

    // Same-document navigations that only change the #event-{idx} hash (e.g.
    // pasting a deep link while already on the page) re-target the highlight
    useEffect(() => {
        const onHashChange = () => {
            setHighlightActive(false);
            setHighlightEventIdx(parseEventHash());
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, []);

    // Once the block's events are loaded, make the requested event visible:
    // clear any filter that could hide it and extend pagination to reach it
    const highlightReady =
        loadedBlock === blockNumber && highlightEventIdx !== null && events.length > 0;
    useEffect(() => {
        if (!highlightReady) return;
        const index = events.findIndex(event => event.event_idx === highlightEventIdx);
        if (index < 0) return;
        setModuleFilter(null);
        setVisibleCount(previous =>
            Math.max(previous, Math.ceil((index + 1) / EVENTS_PAGE_SIZE) * EVENTS_PAGE_SIZE)
        );
        setHighlightActive(true);
    }, [highlightReady, highlightEventIdx, events]);

    // Runs after the commit that rendered the target card
    useEffect(() => {
        if (!highlightActive) return;
        // Instant, not smooth — smooth scrolling is silently dropped inside
        // this layout's nested scroll containers (html/body are overflow:hidden)
        const element = document.getElementById(`event-${highlightEventIdx}`);
        element?.scrollIntoView({ block: 'center' });
        const timeout = setTimeout(() => setHighlightActive(false), 5000);
        return () => clearTimeout(timeout);
    }, [highlightActive, highlightEventIdx]);

    // Event counts per module, for the filter badges
    const moduleCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const event of events) {
            const moduleName = getModuleName(event);
            counts.set(moduleName, (counts.get(moduleName) ?? 0) + 1);
        }
        return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    }, [events]);

    const filteredEvents = useMemo(
        () =>
            moduleFilter ? events.filter(event => getModuleName(event) === moduleFilter) : events,
        [events, moduleFilter]
    );

    const visibleEvents = filteredEvents.slice(0, visibleCount);

    // Copy a shareable deep link to one event
    const copyEventLink = async (eventIdx: number) => {
        try {
            await navigator.clipboard.writeText(
                `${window.location.origin}/blocks/${blockNumber}/events#event-${eventIdx}`
            );
            setCopiedEventIdx(eventIdx);
            setTimeout(() => setCopiedEventIdx(null), 2000);
        } catch (err) {
            console.error('Failed to copy event link:', err);
        }
    };

    const currentError = error && error.block === blockNumber ? error : null;

    if (isLoading || (loadedBlock !== blockNumber && !currentError)) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading system events..." size="lg" />
            </div>
        );
    }

    if (currentError) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4 py-8">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <FiPackage className="text-muted-foreground mx-auto h-12 w-12" />
                        <h3 className="mt-2 text-sm font-semibold">System events unavailable</h3>
                        <p className="text-muted-foreground mt-1 text-sm">{currentError.message}</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="flex h-full flex-col">
            {/* Events grid */}
            <div className="flex-1">
                <div className="bg-card rounded-lg border border-gray-800">
                    <div className="border-border/40 flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3">
                        <div className="flex items-center gap-2">
                            <FiPackage className="h-4 w-4" />
                            <h3 className="text-sm font-semibold">
                                Events ({filteredEvents.length}
                                {moduleFilter ? ` of ${events.length}` : ''})
                            </h3>
                            <ClickableInfoTooltip
                                content="These events were emitted by the chain itself while executing this block (emission payouts, scheduled tasks, automatic balance changes) — not by an extrinsic."
                                iconSize={14}
                                side="right"
                            />
                        </div>
                        {moduleCounts.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge
                                    variant={moduleFilter === null ? 'default' : 'secondary'}
                                    className="cursor-pointer"
                                    onClick={() => {
                                        setModuleFilter(null);
                                        setVisibleCount(EVENTS_PAGE_SIZE);
                                    }}
                                >
                                    All ({events.length})
                                </Badge>
                                {moduleCounts.map(([moduleName, count]) => (
                                    <Badge
                                        key={moduleName}
                                        variant={
                                            moduleFilter === moduleName ? 'default' : 'secondary'
                                        }
                                        className="cursor-pointer"
                                        onClick={() => {
                                            setModuleFilter(
                                                moduleFilter === moduleName ? null : moduleName
                                            );
                                            setVisibleCount(EVENTS_PAGE_SIZE);
                                        }}
                                    >
                                        {moduleName} ({count})
                                    </Badge>
                                ))}
                            </div>
                        )}
                    </div>

                    {filteredEvents.length === 0 ? (
                        <div className="py-8 text-center">
                            <FiPackage className="text-muted-foreground mx-auto mb-2 h-8 w-8" />
                            <div className="text-muted-foreground text-sm">
                                No system events found for this block
                                {moduleFilter ? ' and module' : ''}
                            </div>
                            {!moduleFilter && (
                                <div className="text-muted-foreground mt-1 text-xs">
                                    If this block was produced recently, its events may not be
                                    indexed yet — this page keeps checking for a few minutes.
                                </div>
                            )}
                        </div>
                    ) : (
                        <>
                            <div
                                className="grid gap-4 p-4"
                                style={{
                                    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, 380px), 1fr))`,
                                }}
                            >
                                {visibleEvents.map((event, index) => (
                                    <Card
                                        key={`${event.event_idx}-${index}`}
                                        id={`event-${event.event_idx}`}
                                        className={
                                            highlightActive && event.event_idx === highlightEventIdx
                                                ? 'border-blue-500/60 ring-2 ring-blue-500/60'
                                                : 'border-border/50'
                                        }
                                    >
                                        <CardHeader className="px-3 py-2 pb-2">
                                            <div className="flex items-center justify-between">
                                                <CardTitle className="flex items-center gap-2 text-sm">
                                                    {(() => {
                                                        const IconComponent = getEventIcon(
                                                            event.event_name as string
                                                        );
                                                        return (
                                                            <IconComponent className="h-4 w-4 text-blue-500" />
                                                        );
                                                    })()}
                                                    <span className="px-1.5 py-0.5 text-sm font-medium">
                                                        {event.event_name as string}
                                                    </span>
                                                </CardTitle>
                                                <button
                                                    className="text-muted-foreground hover:text-primary flex items-center gap-1 font-mono text-xs transition-colors"
                                                    onClick={() =>
                                                        copyEventLink(event.event_idx as number)
                                                    }
                                                    title="Copy link to this event"
                                                >
                                                    {copiedEventIdx === event.event_idx ? (
                                                        <FiCheck className="h-3 w-3 text-green-500" />
                                                    ) : (
                                                        <FiLink className="h-3 w-3" />
                                                    )}
                                                    #{event.event_idx as number}
                                                </button>
                                            </div>
                                        </CardHeader>

                                        <CardContent className="px-3 pt-0 pb-3">
                                            <div className="space-y-2">
                                                {Object.entries(event)
                                                    .filter(
                                                        ([key, value]) =>
                                                            ![
                                                                'block',
                                                                'event_idx',
                                                                'event_name',
                                                                'timestamp',
                                                                'extrinsic_idx',
                                                            ].includes(key) &&
                                                            value !== null &&
                                                            value !== undefined
                                                    )
                                                    .map(([key, value]) => (
                                                        <div
                                                            key={`${event.event_idx}-${key}`}
                                                            className="flex flex-col gap-1"
                                                        >
                                                            <div className="text-muted-foreground text-xs font-medium">
                                                                {formatFieldName(key)}:
                                                            </div>
                                                            <div className="min-w-0 text-xs break-words">
                                                                {formatEventValue(key, value)}
                                                            </div>
                                                        </div>
                                                    ))}
                                            </div>
                                        </CardContent>
                                    </Card>
                                ))}
                            </div>
                            {filteredEvents.length > visibleCount && (
                                <div className="border-border/40 border-t p-4 text-center">
                                    <Button
                                        variant="outline"
                                        onClick={() =>
                                            setVisibleCount(count => count + EVENTS_PAGE_SIZE)
                                        }
                                    >
                                        Show more (
                                        {Math.min(
                                            EVENTS_PAGE_SIZE,
                                            filteredEvents.length - visibleCount
                                        )}{' '}
                                        of {filteredEvents.length - visibleCount} remaining)
                                    </Button>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
