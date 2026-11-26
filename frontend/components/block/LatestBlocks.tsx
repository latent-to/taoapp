'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { formatTimestamp, parseUtc, timeDisplayModeTitle } from '@/lib/format-date';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { Button } from '@/components/ui/button';
import {
    FiCopy,
    FiCheck,
    FiActivity,
    FiLoader,
    FiArrowRight,
    FiRadio,
    FiGlobe,
    FiClock,
} from 'react-icons/fi';
import { MdSchedule, MdCalendarToday } from 'react-icons/md';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { BlockDetailedInfo } from '@/types';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import {
    getBlockDetailedInfo,
    getCurrentBlockNumber,
    getFinalizedBlockNumber,
} from '@/lib/subtensor-utils';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { TooltipProvider, TooltipTrigger, TooltipContent, Tooltip } from '@/components/ui/tooltip';
import { DragScrollWrapper } from '../explorer/ui/DragScrollWrapper';

const BLOCK_LIST_SIZE = 20;
// Give the chain connection two block times to produce data before showing an error
const CHAIN_LOAD_TIMEOUT_MS = 30_000;

export function LatestBlocks() {
    const router = useRouter();
    const { api, isConnected } = useSubtensorApi();
    const [blocks, setBlocks] = useState<BlockDetailedInfo[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [copiedField, setCopiedField] = useState<string | null>(null);
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();
    const [navigatingToBlock, setNavigatingToBlock] = useState<number | null>(null);
    const [newBlockIds, setNewBlockIds] = useState<Set<number>>(new Set());
    const [timestampTrigger, setTimestampTrigger] = useState(0);
    const [finalizedHead, setFinalizedHead] = useState<number | null>(null);

    // Seeds the subscription effect's local list on (re)subscribe without
    // adding `blocks` to its deps
    const blocksRef = useRef<BlockDetailedInfo[]>([]);
    blocksRef.current = blocks;

    // Don't spin forever if the chain never delivers data. Re-armed when the
    // connection state changes, so a slow connect gets a fresh window instead
    // of racing a timer started at mount.
    useEffect(() => {
        if (!isLoading) return;

        const timeout = setTimeout(() => {
            setIsLoading(false);
            setError(
                api && isConnected
                    ? 'Failed to load blocks data'
                    : 'Unable to connect to the chain. Please try again later.'
            );
        }, CHAIN_LOAD_TIMEOUT_MS);

        return () => clearTimeout(timeout);
    }, [isLoading, api, isConnected]);

    // Subscribe to new heads and build block details directly from the chain
    useEffect(() => {
        if (!api || !isConnected) return;

        let cancelled = false;
        let unsub: (() => void) | undefined;
        let fetching = false;
        let latestHead = 0;
        let fallbackInterval: ReturnType<typeof setInterval> | undefined;
        // Authoritative list for this subscription's lifetime. State updates
        // only reach blocksRef on render, so reading it back between passes
        // races the renderer and can refetch/duplicate blocks.
        let currentBlocks = blocksRef.current;

        // Fetch and apply the window of blocks ending at headNumber
        const loadWindow = async (headNumber: number) => {
            try {
                // Drop blocks ahead of this tip — e.g. seeded from a previous
                // subscription against a faster node — so they can't mask the
                // real window
                if (currentBlocks.some(b => b.block_number > headNumber)) {
                    currentBlocks = currentBlocks.filter(b => b.block_number <= headNumber);
                    setBlocks(currentBlocks);
                }

                const known = new Set(currentBlocks.map(b => b.block_number));
                const missing: number[] = [];
                for (let n = headNumber; n > headNumber - BLOCK_LIST_SIZE && n > 0; n--) {
                    if (!known.has(n)) missing.push(n);
                }
                if (!missing.length) return;

                const settled = await Promise.allSettled(
                    missing.map(n => getBlockDetailedInfo(api, n))
                );
                if (cancelled) return;

                // Keep whatever succeeded; failed blocks stay missing and are
                // retried on the next head
                const fetched = settled
                    .filter(
                        (r): r is PromiseFulfilledResult<BlockDetailedInfo> =>
                            r.status === 'fulfilled'
                    )
                    .map(r => r.value);
                const failed = settled.filter(r => r.status === 'rejected');
                if (failed.length) {
                    console.error(
                        `Failed to load ${failed.length} block(s) from chain:`,
                        (failed[0] as PromiseRejectedResult).reason
                    );
                }
                if (!fetched.length) {
                    if (!currentBlocks.length) {
                        setError('Failed to load blocks data');
                        setIsLoading(false);
                    }
                    return;
                }

                const isRefresh = currentBlocks.length > 0;
                const merged = [...fetched, ...currentBlocks]
                    .sort((a, b) => b.block_number - a.block_number)
                    .slice(0, BLOCK_LIST_SIZE);

                if (isRefresh) {
                    setNewBlockIds(new Set(fetched.map(b => b.block_number)));
                    setTimeout(() => {
                        setNewBlockIds(new Set());
                    }, 3000);
                }

                currentBlocks = merged;
                setBlocks(merged);
                setError(null);
                setIsLoading(false);
            } catch (err) {
                console.error('Failed to load block details from chain:', err);
                if (!cancelled && !currentBlocks.length) {
                    setError('Failed to load blocks data');
                    setIsLoading(false);
                }
            }
        };

        // Process the newest seen head, re-checking after each pass so heads
        // that arrived while a fetch was in flight aren't left stale
        const drainHeads = async () => {
            if (fetching) return;
            fetching = true;
            try {
                let head: number;
                do {
                    head = latestHead;
                    await loadWindow(head);
                } while (!cancelled && latestHead !== head);
            } finally {
                fetching = false;
            }
        };

        const pollTip = async () => {
            try {
                const head = await getCurrentBlockNumber(api);
                if (cancelled) return;
                latestHead = Math.max(latestHead, head);
                drainHeads();
            } catch (err) {
                console.error('Failed to poll chain tip:', err);
            }
        };

        api.rpc.chain
            .subscribeNewHeads(header => {
                if (cancelled) return;
                latestHead = Math.max(latestHead, header.number.toNumber());
                drainHeads();
            })
            .then(u => {
                if (cancelled) {
                    u();
                } else {
                    unsub = u;
                }
            })
            .catch(err => {
                // Subscription failed — fall back to polling the tip so the
                // page still loads and updates
                console.error('Failed to subscribe to new heads:', err);
                if (cancelled) return;
                pollTip();
                fallbackInterval = setInterval(pollTip, 12_000);
            });

        // Seed the current tip right away rather than waiting up to a block
        // time for the first head notification
        pollTip();

        return () => {
            cancelled = true;
            unsub?.();
            if (fallbackInterval) {
                clearInterval(fallbackInterval);
            }
        };
    }, [api, isConnected]);

    // Track the finalized head so unfinalized blocks can be flagged in the table
    useEffect(() => {
        if (!api || !isConnected) return;

        let cancelled = false;
        let unsub: (() => void) | undefined;
        let fallbackInterval: ReturnType<typeof setInterval> | undefined;

        // Finality never regresses — ignore lower values from a lagged node
        const applyFinalized = (headNumber: number) => {
            setFinalizedHead(prev => (prev !== null && prev > headNumber ? prev : headNumber));
        };

        const pollFinalized = async () => {
            try {
                const head = await getFinalizedBlockNumber(api);
                if (!cancelled) applyFinalized(head);
            } catch (err) {
                console.error('Failed to poll finalized head:', err);
            }
        };

        api.rpc.chain
            .subscribeFinalizedHeads(header => {
                if (cancelled) return;
                applyFinalized(header.number.toNumber());
            })
            .then(u => {
                if (cancelled) {
                    u();
                } else {
                    unsub = u;
                }
            })
            .catch(err => {
                // Subscription failed — fall back to polling so finalization
                // status still updates
                console.error('Failed to subscribe to finalized heads:', err);
                if (cancelled) return;
                fallbackInterval = setInterval(pollFinalized, 12_000);
            });

        // Seed right away rather than waiting for the first notification
        pollFinalized();

        return () => {
            cancelled = true;
            unsub?.();
            if (fallbackInterval) {
                clearInterval(fallbackInterval);
            }
        };
    }, [api, isConnected]);

    // Live timestamp updates for recent blocks only
    useEffect(() => {
        if (timeMode !== 'relative' || !blocks.length) return;

        // Check if we have any blocks that are actually less than 1 minute old
        const now = new Date();
        const hasRecentBlocks = blocks.some(block => {
            const blockDate = parseUtc(block.timestamp);
            const ageMs = now.getTime() - blockDate.getTime();
            return ageMs < 60000; // Less than 1 minute
        });

        if (!hasRecentBlocks) return;

        // Update every second only when we have recent blocks
        const interval = setInterval(() => {
            setTimestampTrigger(prev => prev + 1);
        }, 1000);

        return () => clearInterval(interval);
    }, [timeMode, blocks, timestampTrigger]);

    // Copy to clipboard functionality
    const copyToClipboard = async (text: string, field: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 2000);
        } catch (err) {
            console.error('Failed to copy text: ', err);
        }
    };

    const navigateToBlock = (blockNumber: number) => {
        setNavigatingToBlock(blockNumber);
        router.push(`/block/${blockNumber}`);
    };

    // Loading state
    if (isLoading) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading latest blocks..." size="lg" />
            </div>
        );
    }

    // Error state
    if (error || !blocks.length) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                        <h3 className="mt-2 text-sm font-semibold">No blocks found</h3>
                        <p className="text-muted-foreground mt-1 text-sm">
                            {error || 'No blocks data could be loaded.'}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    const CopyButton = ({ text, field, label }: { text: string; field: string; label: string }) => (
        <Button
            variant="ghost"
            size="sm"
            onClick={e => {
                e.stopPropagation();
                copyToClipboard(text, field);
            }}
            className="h-auto p-1 text-xs"
        >
            {copiedField === field ? (
                <FiCheck className="h-3 w-3 text-green-500" />
            ) : (
                <FiCopy className="h-3 w-3" />
            )}
            <span className="sr-only">Copy {label}</span>
        </Button>
    );

    return (
        <div className="flex h-full flex-col">
            {/* Header */}
            <div className="pb-4">
                <div className="flex items-center justify-between">
                    <div>
                        <div className="flex items-center gap-3">
                            <h2 className="text-2xl font-bold">Latest Blocks</h2>
                            <div className="flex items-center gap-1 rounded-full border border-green-500/30 bg-green-500/20 px-2 py-1 text-xs font-medium text-green-400">
                                <FiRadio className="h-3 w-3 animate-pulse" />
                                <span>LIVE</span>
                            </div>
                        </div>
                        <div className="mt-1 flex items-center gap-4">
                            <p className="text-muted-foreground text-sm">
                                Hover over a column for more information
                            </p>
                        </div>
                    </div>
                </div>
            </div>

            {/* Blocks Table */}

            <DragScrollWrapper>
                <Table noScrollWrapper>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-32 text-left font-bold">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Block Number</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    Sequential identifier for each block in the
                                                    Bittensor blockchain.
                                                </div>
                                                <div className="text-xs text-blue-400">
                                                    💡 <strong>Tip:</strong> Click to view detailed
                                                    block information
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-80 text-left font-bold">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Block Hash</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    Unique cryptographic identifier (SHA-256) of the
                                                    block.
                                                </div>
                                                <div className="text-xs text-green-400">
                                                    🔗 Used to link blocks together in the
                                                    blockchain
                                                </div>
                                                <div className="text-xs text-blue-400">
                                                    💡 <strong>Tip:</strong> Click copy button to
                                                    copy full hash
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-24 text-center font-bold">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Extrinsics</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    Number of on-chain transactions (extrinsics) in
                                                    this block. Each extrinsic is a user-submitted
                                                    function call (such as staking, registering, or
                                                    setting weights) that could change network
                                                    state.
                                                </div>
                                                <div className="text-xs text-yellow-400">
                                                    🧩 A group of extrinsics makes up a block.
                                                </div>
                                                <div className="text-xs text-gray-400">
                                                    📊 Higher count = more network activity
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-20 text-center font-bold">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Events</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    Think of events as the on-chain receipts for
                                                    every action. When an extrinsic is submitted,
                                                    (e.g. staking, registering, or transferring
                                                    TAO), the chain executes the request and emits
                                                    events that record exactly what happened, such
                                                    as balances changing or registrations
                                                    succeeding.
                                                </div>
                                                <div className="text-xs text-yellow-400">
                                                    🧩 A group of events makes up an extrinsic.
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>

                            <TableHead className="w-28 text-center font-bold">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Status</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="center">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    Whether the block has been finalized by the
                                                    network. Finalized blocks are permanent;
                                                    unfinalized blocks are provisional and their
                                                    contents may still change.
                                                </div>
                                                <div className="text-xs text-yellow-400">
                                                    ⏳ Detailed data for unfinalized blocks is not
                                                    yet indexed
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-40 pr-2 text-right font-bold">
                                <Button
                                    variant="ghost"
                                    className="flex w-full items-center justify-end gap-1 px-2 py-1.5"
                                    onClick={e => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        toggleTimeDisplayMode();
                                    }}
                                >
                                    <span className="flex items-center">
                                        {timeMode === 'utc' ? 'UTC' : 'Local'}
                                        <span
                                            role="button"
                                            tabIndex={0}
                                            onClick={e => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                toggleTimeDisplayMode();
                                            }}
                                            className="hover:bg-muted ml-1 flex h-5 w-5 items-center justify-center rounded-sm border border-gray-700 bg-transparent p-0 transition-colors"
                                            title={timeDisplayModeTitle(timeMode)}
                                        >
                                            {timeMode === 'relative' ? (
                                                <MdSchedule className="h-3 w-3" />
                                            ) : timeMode === 'utc' ? (
                                                <FiGlobe className="h-3 w-3" />
                                            ) : (
                                                <MdCalendarToday className="h-3 w-3" />
                                            )}
                                        </span>
                                    </span>
                                </Button>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {blocks.map((block, index) => {
                            const isNewBlock = newBlockIds.has(block.block_number);
                            return (
                                <TableRow
                                    key={`${block.block_number}-${index}`}
                                    className={`${
                                        isNewBlock
                                            ? 'animate-in fade-in-0 bg-green-500/10 duration-1000'
                                            : ''
                                    }`}
                                >
                                    <TableCell className="overflow-hidden text-left">
                                        <button
                                            disabled={
                                                block.extrinsics_count === 0 ||
                                                block.events_count === 0
                                            }
                                            onClick={() => navigateToBlock(block.block_number)}
                                            className={`flex items-center gap-1 transition-colors ${
                                                block.extrinsics_count === 0 ||
                                                block.events_count === 0
                                                    ? 'text-muted-foreground cursor-default'
                                                    : 'hover:text-blue-500'
                                            }`}
                                        >
                                            {navigatingToBlock === block.block_number ? (
                                                <FiLoader className="h-3 w-3 animate-spin text-blue-500" />
                                            ) : (
                                                <FiArrowRight className="h-3 w-3" />
                                            )}
                                            <span className="font-mono text-xs">
                                                {block.block_number.toLocaleString()}
                                            </span>
                                        </button>
                                    </TableCell>
                                    <TableCell className="overflow-hidden text-left">
                                        <div className="flex items-center gap-1">
                                            <code className="bg-muted/60 rounded px-1 py-0.5 font-mono text-xs break-all">
                                                <span className="hidden sm:inline">
                                                    {block.block_hash}
                                                </span>
                                                <span className="inline sm:hidden">
                                                    {block.block_hash.substring(0, 8)}...
                                                    {block.block_hash.substring(
                                                        block.block_hash.length - 8
                                                    )}
                                                </span>
                                            </code>
                                            <CopyButton
                                                text={block.block_hash}
                                                field={`block-hash-${block.block_number}`}
                                                label="block hash"
                                            />
                                        </div>
                                    </TableCell>
                                    <TableCell className="overflow-hidden text-center">
                                        {block.extrinsics_count === 0 &&
                                        block.events_count === 0 ? (
                                            <span className="mx-auto flex h-3 w-3">
                                                <span className="absolute inline-flex h-3 w-3 animate-ping rounded-full bg-gray-400/60 opacity-60"></span>
                                                <span className="relative inline-flex h-3 w-3 rounded-full bg-gray-400/60 opacity-60"></span>
                                            </span>
                                        ) : (
                                            <span className="font-mono text-xs">
                                                {block.extrinsics_count.toLocaleString()}
                                            </span>
                                        )}
                                    </TableCell>
                                    <TableCell className="overflow-hidden text-center">
                                        {block.extrinsics_count === 0 &&
                                        block.events_count === 0 ? (
                                            <span className="mx-auto flex h-3 w-3">
                                                <span className="absolute inline-flex h-3 w-3 animate-ping rounded-full bg-gray-400/60 opacity-60"></span>
                                                <span className="relative inline-flex h-3 w-3 rounded-full bg-gray-400/60 opacity-60"></span>
                                            </span>
                                        ) : (
                                            <span className="font-mono text-xs">
                                                {block.events_count.toLocaleString()}
                                            </span>
                                        )}
                                    </TableCell>
                                    <TableCell className="overflow-hidden text-center">
                                        {finalizedHead === null ? (
                                            <span className="text-muted-foreground text-xs">—</span>
                                        ) : block.block_number <= finalizedHead ? (
                                            <span className="inline-flex items-center gap-1 rounded-full border border-green-500/30 bg-green-500/10 px-2 py-0.5 text-[10px] font-medium text-green-400">
                                                <FiCheck className="h-3 w-3" />
                                                Finalized
                                            </span>
                                        ) : (
                                            <span className="inline-flex items-center gap-1 rounded-full border border-yellow-500/30 bg-yellow-500/10 px-2 py-0.5 text-[10px] font-medium text-yellow-400">
                                                <FiClock className="h-3 w-3 animate-pulse" />
                                                Unfinalized
                                            </span>
                                        )}
                                    </TableCell>
                                    <TableCell className="overflow-hidden text-right">
                                        <span className="font-mono text-xs">
                                            {formatTimestamp(block.timestamp, {
                                                mode: timeMode,
                                                showSeconds: true,
                                                granularity: 'seconds',
                                            })}
                                        </span>
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            </DragScrollWrapper>
        </div>
    );
}
