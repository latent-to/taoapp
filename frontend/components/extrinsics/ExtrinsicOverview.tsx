'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import {
    FiClock,
    FiActivity,
    FiCopy,
    FiCheck,
    FiToggleLeft,
    FiToggleRight,
    FiArrowLeft,
    FiLayers,
    FiPlus,
    FiMinus,
    FiUser,
    FiUserPlus,
    FiUserMinus,
    FiSettings,
    FiShield,
    FiDollarSign,
    FiArrowRight,
    FiRefreshCw,
    FiTrash2,
    FiX,
    FiLock,
    FiUnlock,
    FiKey,
    FiZap,
    FiGitBranch,
    FiLink,
    FiTrendingUp,
    FiTrendingDown,
    FiPlay,
    FiPause,
    FiEdit,
    FiEye,
    FiSliders,
    FiTarget,
    FiFlag,
    FiGift,
    FiCpu,
    FiServer,
    FiGlobe,
    FiShuffle,
    FiLogOut,
    FiLogIn,
    FiPenTool,
    FiCheckCircle,
    FiLoader,
    FiAlertTriangle,
} from 'react-icons/fi';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { format, formatDistanceToNow } from 'date-fns';
import { Extrinsic, ValidatorIdentity, BlockInfo } from '@/types';
import {
    fetchExtrinsicForBlock,
    fetchExtrinsicByHash,
    fetchValidatorIdentities,
    fetchBlockInfo,
    fetchSubtensorErrors,
} from '@/lib/tao-api-service';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { fetchEventsForBlock } from '@/lib/tao-api-service';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { Identicon } from '@polkadot/react-identicon';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
    subtensorErrorsArrayToLookup,
    type SubtensorErrorsLookup,
} from '@/lib/subtensor-extrinsic-errors';
import {
    getCurrentBlockNumber,
    getFinalizedBlockNumber,
    getBlockExtrinsics,
    getExtrinsicChainEvents,
    findExtrinsicInRecentBlocks,
} from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks';
import { ExtrinsicDetails } from './ExtrinsicDetails';

type Event = Record<string, Date | number | boolean | string | null>;

// Partition events so ExtrinsicSuccess/ExtrinsicFailed come first
function sortEventsByPriority(eventsResult: Event[]): Event[] {
    const isPriority = (event: Event) =>
        event.event_name === 'ExtrinsicSuccess' || event.event_name === 'ExtrinsicFailed';
    return [...eventsResult.filter(isPriority), ...eventsResult.filter(e => !isPriority(e))];
}

type ExtrinsicOverviewProps = {
    blockAndExtrinsic?: {
        blockNumber: number;
        extrinsicIndex: number;
    };
    extrinsicHash?: string;
};

export function ExtrinsicOverview({
    blockAndExtrinsic,
    extrinsicHash: extrinsicHashQueryParam,
}: ExtrinsicOverviewProps) {
    const blockNumberQueryParam = blockAndExtrinsic?.blockNumber;
    const extrinsicIndexQueryParam = blockAndExtrinsic?.extrinsicIndex;

    const [blockNumber, setBlockNumber] = useState<number | null>(null);
    const [extrinsicIndex, setExtrinsicIndex] = useState<number | null>(null);
    const [extrinsicHash, setExtrinsicHash] = useState<string | null>(null);

    const router = useRouter();
    const [extrinsic, setExtrinsic] = useState<Extrinsic | null>(null);
    const [blockInfo, setBlockInfo] = useState<BlockInfo | null>(null);
    const [validatorIdentitiesMap, setValidatorIdentitiesMap] = useState<
        Map<string, ValidatorIdentity>
    >(new Map());
    const [events, setEvents] = useState<Event[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [isNavigatingToBlock, setIsNavigatingToBlock] = useState(false); // for back button loading
    const [isWaitingForBlock, setIsWaitingForBlock] = useState(false);
    const [currentBlockNumber, setCurrentBlockNumber] = useState<number | null>(null);
    const [subtensorErrorsMap, setSubtensorErrorsMap] = useState<SubtensorErrorsLookup>({});
    // The extrinsic on screen was read directly from the chain because the
    // indexer does not have it yet
    const [isChainFallback, setIsChainFallback] = useState(false);
    const [finalizedBlockNumber, setFinalizedBlockNumber] = useState<number | null>(null);

    // Which chain block the live-preview data on screen came from (null when
    // showing indexed data)
    const chainSourceRef = useRef<{ blockNumber: number; blockHash: string } | null>(null);
    // Prevents overlapping loads while a slow one is still in flight
    const inFlightRef = useRef(false);
    const pollingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
    // Latest loader for the polling interval to call
    const loadRef = useRef<(shouldSetLoading?: boolean) => Promise<void>>(async () => {});
    // Bumped on every direct (non-poll) load so a stale in-flight load can't
    // write its result over the current target's state
    const loadGenRef = useRef(0);
    // Target key whose indexed data is on screen — lets the load effect skip
    // a redundant reload (and spinner flash) when it re-runs only because
    // the chain API connected
    const loadedTargetRef = useRef<string | null>(null);
    // A reorganization notice is on screen — don't downgrade it to a generic
    // not-found message on subsequent polls
    const reorgNoticeRef = useRef(false);

    const { api } = useSubtensorApi();

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const rows = await fetchSubtensorErrors();
                if (!cancelled) {
                    setSubtensorErrorsMap(subtensorErrorsArrayToLookup(rows));
                }
            } catch {
                if (!cancelled) {
                    setSubtensorErrorsMap({});
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        setBlockNumber(blockNumberQueryParam ?? null);
        setExtrinsicIndex(extrinsicIndexQueryParam ?? null);
        setExtrinsicHash(extrinsicHashQueryParam ?? null);
    }, [blockNumberQueryParam, extrinsicIndexQueryParam, extrinsicHashQueryParam]);

    const stopPolling = useCallback(() => {
        if (pollingIntervalRef.current) {
            clearInterval(pollingIntervalRef.current);
            pollingIntervalRef.current = null;
        }
    }, []);

    const startPolling = useCallback(() => {
        if (pollingIntervalRef.current) return;
        pollingIntervalRef.current = setInterval(() => {
            loadRef.current(false).catch(pollErr => {
                // Continue polling even if individual attempts fail
                console.log('Polling attempt failed, will retry...', pollErr);
            });
        }, 12000);
    }, []);

    // Cleanup polling interval on unmount
    useEffect(() => {
        return () => {
            stopPolling();
        };
    }, [stopPolling]);

    // Helper function to check if block is close to current block
    const isBlockCloseToCurrentBlock = (requestedBlock: number, currentBlock: number): boolean => {
        return Math.abs(requestedBlock - currentBlock) <= 12;
    };

    // Look for the extrinsic directly on the chain so it can be shown (with a
    // warning) before the indexer has it. Returns 'shown' when chain data is
    // now on screen, 'absent' when the chain scan completed without finding
    // the extrinsic, and 'failed' when the chain could not be queried.
    const tryChainFallback = useCallback(
        async (gen: number): Promise<'shown' | 'absent' | 'failed'> => {
            if (!api || !api.isConnected) return 'failed';
            try {
                const refreshFinalized = async () => {
                    const finalized = await getFinalizedBlockNumber(api).catch(() => null);
                    if (finalized !== null) {
                        // Finality never regresses — ignore lower values from a lagged node
                        setFinalizedBlockNumber(prev =>
                            prev !== null && prev > finalized ? prev : finalized
                        );
                    }
                };

                // A preview is already on screen — first check whether its
                // pinned block is still canonical. If it is, keep it (a fresh
                // scan could miss it once it ages out of the recent-blocks
                // window); if not, fall through to a fresh lookup to find
                // where — if anywhere — the extrinsic was re-included.
                const pinned = chainSourceRef.current;
                if (pinned) {
                    const pinnedHashCodec = await api.rpc.chain.getBlockHash(pinned.blockNumber);
                    if (
                        !pinnedHashCodec.isEmpty &&
                        pinnedHashCodec.toHex().toLowerCase() === pinned.blockHash.toLowerCase()
                    ) {
                        await refreshFinalized();
                        return 'shown';
                    }
                }

                let found: {
                    extrinsic: Extrinsic;
                    blockNumber: number;
                    blockHash: string;
                } | null = null;
                if (blockNumberQueryParam != null && extrinsicIndexQueryParam != null) {
                    // Block+index route: read that block from the chain. Only
                    // near-tip blocks are previewed — older blocks the indexer is
                    // missing keep their "not found" semantics.
                    const head = await getCurrentBlockNumber(api);
                    setCurrentBlockNumber(head);
                    if (
                        blockNumberQueryParam <= head &&
                        isBlockCloseToCurrentBlock(blockNumberQueryParam, head)
                    ) {
                        const hashCodec = await api.rpc.chain.getBlockHash(blockNumberQueryParam);
                        if (!hashCodec.isEmpty) {
                            const foundBlockHash = hashCodec.toHex();
                            const chainExtrinsics = await getBlockExtrinsics(
                                api,
                                blockNumberQueryParam,
                                foundBlockHash
                            );
                            const match = chainExtrinsics.find(
                                e => e.extrinsic_index === extrinsicIndexQueryParam
                            );
                            if (match) {
                                found = {
                                    extrinsic: match,
                                    blockNumber: blockNumberQueryParam,
                                    blockHash: foundBlockHash,
                                };
                            }
                        }
                    }
                } else if (extrinsicHashQueryParam) {
                    // Hash route: the extrinsic can only be in a very recent
                    // block if the indexer does not have it — scan the three
                    // most recent blocks
                    found = await findExtrinsicInRecentBlocks(api, extrinsicHashQueryParam);
                }
                if (!found) return 'absent';

                await refreshFinalized();

                const [eventsResult, identitiesResult] = await Promise.allSettled([
                    getExtrinsicChainEvents(api, found.blockHash, found.extrinsic.extrinsic_index),
                    fetchValidatorIdentities(),
                ]);

                // The target changed while we were fetching — don't write
                // this (now stale) result over the new target's state
                if (gen !== loadGenRef.current) return 'failed';

                chainSourceRef.current = {
                    blockNumber: found.blockNumber,
                    blockHash: found.blockHash,
                };
                setExtrinsic(found.extrinsic);
                setBlockInfo({
                    block_number: found.blockNumber,
                    block_hash: found.blockHash,
                    timestamp: found.extrinsic.timestamp,
                });
                setBlockNumber(found.blockNumber);
                setExtrinsicIndex(found.extrinsic.extrinsic_index);
                setExtrinsicHash(found.extrinsic.extrinsic_hash);
                setEvents(
                    eventsResult.status === 'fulfilled'
                        ? sortEventsByPriority(eventsResult.value)
                        : []
                );
                if (identitiesResult.status === 'fulfilled') {
                    setValidatorIdentitiesMap(
                        new Map(identitiesResult.value.map(identity => [identity.hotkey, identity]))
                    );
                }
                setIsChainFallback(true);
                setIsWaitingForBlock(false);
                setError(null);
                return 'shown';
            } catch (err) {
                console.error('Chain fallback lookup failed:', err);
                return 'failed';
            }
        },
        [api, blockNumberQueryParam, extrinsicIndexQueryParam, extrinsicHashQueryParam]
    );

    // Helper function to load extrinsic data
    const loadExtrinsicData = useCallback(
        async (shouldSetLoading = true) => {
            if (shouldSetLoading) {
                // A direct load supersedes whatever is in flight
                loadGenRef.current += 1;
                loadedTargetRef.current = null;
            } else if (inFlightRef.current) {
                // Skip overlapping polls
                return;
            }
            const gen = loadGenRef.current;
            inFlightRef.current = true;
            try {
                if (shouldSetLoading) {
                    setIsLoading(true);
                    setError(null);
                }

                let extrinsicResult: Extrinsic | null = null;
                let validatorIdentitiesResult: ValidatorIdentity[] = [];
                let blockInfoResult: BlockInfo | null = null;
                let eventsResult: Event[] = [];

                if (blockNumberQueryParam != null && extrinsicIndexQueryParam != null) {
                    [extrinsicResult, validatorIdentitiesResult, blockInfoResult, eventsResult] =
                        await Promise.all([
                            fetchExtrinsicForBlock(blockNumberQueryParam, extrinsicIndexQueryParam),
                            fetchValidatorIdentities(),
                            fetchBlockInfo(blockNumberQueryParam),
                            fetchEventsForBlock(blockNumberQueryParam, extrinsicIndexQueryParam),
                        ]);

                    if (!extrinsicResult) {
                        throw new Error(
                            `Extrinsic ${extrinsicIndexQueryParam} not found in block ${blockNumberQueryParam}`
                        );
                    }

                    if (gen !== loadGenRef.current) return;
                    setExtrinsicHash(extrinsicResult.extrinsic_hash);
                } else if (extrinsicHashQueryParam) {
                    extrinsicResult = await fetchExtrinsicByHash(extrinsicHashQueryParam);
                    if (!extrinsicResult) {
                        throw new Error(`Extrinsic with hash ${extrinsicHashQueryParam} not found`);
                    }

                    [validatorIdentitiesResult, blockInfoResult, eventsResult] = await Promise.all([
                        fetchValidatorIdentities(),
                        fetchBlockInfo(extrinsicResult.block_number),
                        fetchEventsForBlock(
                            extrinsicResult.block_number,
                            extrinsicResult.extrinsic_index
                        ),
                    ]);

                    if (gen !== loadGenRef.current) return;
                    setBlockNumber(extrinsicResult.block_number);
                    setExtrinsicIndex(extrinsicResult.extrinsic_index);
                } else {
                    return; // No valid extrinsic data to load
                }

                if (gen !== loadGenRef.current) return;

                // Indexed data is now on screen — stop polling and drop any
                // chain-preview state
                stopPolling();
                chainSourceRef.current = null;
                reorgNoticeRef.current = false;
                setIsChainFallback(false);
                loadedTargetRef.current = `${blockNumberQueryParam}:${extrinsicIndexQueryParam}:${extrinsicHashQueryParam}`;

                setExtrinsic(extrinsicResult);
                setBlockInfo(blockInfoResult);
                setIsWaitingForBlock(false);
                setError(null);
                setEvents(sortEventsByPriority(eventsResult));
                setValidatorIdentitiesMap(
                    new Map(validatorIdentitiesResult.map(identity => [identity.hotkey, identity]))
                );
            } catch (err) {
                if (gen !== loadGenRef.current) return;

                // The extrinsic is not in the database (or the API failed) —
                // it may still be on chain in a recent block that has not
                // been indexed yet, so look there before reporting anything
                const fallback = await tryChainFallback(gen);
                if (gen !== loadGenRef.current) return;
                if (fallback === 'shown') {
                    reorgNoticeRef.current = false;
                    // Keep retrying the database so the page switches to
                    // indexed data (with full details) once it is available
                    startPolling();
                    return;
                }

                const wasShowingChainPreview = chainSourceRef.current !== null;
                if (fallback === 'absent' && wasShowingChainPreview) {
                    // The block containing the previewed extrinsic was
                    // reorged out and the extrinsic has not been re-included
                    // — stop presenting the stale data as confirmed. Keep
                    // polling: it is usually re-included within a few blocks.
                    chainSourceRef.current = null;
                    reorgNoticeRef.current = true;
                    setIsChainFallback(false);
                    setExtrinsic(null);
                    setBlockInfo(null);
                    setEvents([]);
                    setIsWaitingForBlock(false);
                    setError(
                        'This extrinsic is no longer part of the chain. The block that contained it may have been removed in a chain reorganization.'
                    );
                    return;
                }

                if (fallback === 'failed' && wasShowingChainPreview) {
                    // Transient chain/API failure — keep the preview on
                    // screen and let the poll retry
                    return;
                }

                if (fallback === 'failed' && (!api || !api.isConnected)) {
                    // The chain API is not connected, so the fallback could
                    // not run — hold a waiting state instead of an error and
                    // poll; loading also re-runs when the API first connects
                    setIsWaitingForBlock(true);
                    setError(null);
                    startPolling();
                    return;
                }

                if (reorgNoticeRef.current) {
                    // Keep the reorganization notice on screen instead of
                    // downgrading it to a generic not-found message; polling
                    // continues in case the extrinsic is re-included
                    return;
                }

                if (err instanceof Error) {
                    if (err.message.includes('404') || err.message.includes('not found')) {
                        if (blockNumberQueryParam != null && api) {
                            // Block+index route: the block may simply not be
                            // produced/indexed yet — wait when it is near the tip
                            try {
                                const currentBlock = await getCurrentBlockNumber(api);
                                if (gen !== loadGenRef.current) return;
                                setCurrentBlockNumber(currentBlock);

                                if (
                                    isBlockCloseToCurrentBlock(blockNumberQueryParam, currentBlock)
                                ) {
                                    // Block is close to current, start waiting/polling
                                    setIsWaitingForBlock(true);
                                    setError(null);
                                    startPolling();
                                    return;
                                }
                            } catch {
                                // Fall through to the plain error below
                            }
                        }
                        setError(
                            blockNumberQueryParam != null
                                ? `Block ${blockNumberQueryParam} or extrinsic ${extrinsicIndexQueryParam} not found`
                                : `Extrinsic with hash ${extrinsicHashQueryParam} not found`
                        );
                        setIsWaitingForBlock(false);
                    } else if (
                        err.message.includes('500') ||
                        err.message.includes('Internal Server Error')
                    ) {
                        setError('Unable to load extrinsic data. Please try again later.');
                        setIsWaitingForBlock(false);
                    } else {
                        setError('Failed to load extrinsic data');
                        setIsWaitingForBlock(false);
                    }
                } else {
                    setError('Failed to load extrinsic data');
                    setIsWaitingForBlock(false);
                }
            } finally {
                inFlightRef.current = false;
                if (shouldSetLoading && gen === loadGenRef.current) {
                    setIsLoading(false);
                }
            }
        },
        [
            api,
            tryChainFallback,
            startPolling,
            stopPolling,
            blockNumberQueryParam,
            extrinsicIndexQueryParam,
            extrinsicHashQueryParam,
        ]
    );

    // Keep the polling interval calling the latest loader
    useEffect(() => {
        loadRef.current = loadExtrinsicData;
    }, [loadExtrinsicData]);

    // Fetch extrinsic data on component mount, when the target extrinsic
    // changes, and again once the chain API connects (the chain fallback and
    // the near-tip waiting check both need it)
    useEffect(() => {
        // The effect also re-runs when the chain API connects — if this
        // target's indexed data is already on screen, don't reload it (that
        // would flash the loading spinner over good data)
        if (
            loadedTargetRef.current ===
            `${blockNumberQueryParam}:${extrinsicIndexQueryParam}:${extrinsicHashQueryParam}`
        ) {
            return;
        }
        // Restart cleanly for the (possibly new) target; the load below
        // re-establishes polling/preview state as needed
        stopPolling();
        chainSourceRef.current = null;
        reorgNoticeRef.current = false;
        setIsChainFallback(false);
        loadExtrinsicData();
    }, [
        stopPolling,
        blockNumberQueryParam,
        extrinsicIndexQueryParam,
        extrinsicHashQueryParam,
        loadExtrinsicData,
    ]);

    const handleBackToBlock = (blockNumber: number) => {
        setIsNavigatingToBlock(true);
        try {
            router.push(`/blocks/${blockNumber}`);
        } catch (error) {
            console.error('Navigation failed:', error);
            setIsNavigatingToBlock(false);
        }
    };

    // Loading state
    if (isLoading) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading extrinsic data..." size="lg" />
            </div>
        );
    }

    // Waiting for block state
    if (isWaitingForBlock && blockNumberQueryParam) {
        const isBlockFinalized = currentBlockNumber && blockNumberQueryParam <= currentBlockNumber;

        // Calculate estimated time for blocks that aren't finalized yet
        const getEstimatedTime = () => {
            if (!currentBlockNumber || isBlockFinalized) return null;

            const blockDifference = blockNumberQueryParam - currentBlockNumber;
            const estimatedSeconds = blockDifference * 12; // 12 seconds per block

            if (estimatedSeconds < 30) {
                return '<30 sec';
            } else if (estimatedSeconds < 60) {
                return '<1 min';
            } else if (estimatedSeconds < 120) {
                return '~1 min';
            } else if (estimatedSeconds < 180) {
                return '~2 mins';
            } else {
                const minutes = Math.round(estimatedSeconds / 60);
                return `~${minutes} mins`;
            }
        };

        const estimatedTime = getEstimatedTime();

        return (
            <div className="flex h-full items-center justify-center py-8">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <LoadingSpinner
                            message={
                                isBlockFinalized
                                    ? 'Collecting extrinsic data...'
                                    : 'Waiting for extrinsic data...'
                            }
                            size="lg"
                        />
                        <p className="text-muted-foreground mt-2 text-sm">
                            {isBlockFinalized ? (
                                <>
                                    Block #{blockNumberQueryParam.toLocaleString()} has been
                                    finalized! We are preparing the extrinsic data.
                                </>
                            ) : (
                                <>
                                    Block #{blockNumberQueryParam.toLocaleString()} is being
                                    finalized.
                                    {currentBlockNumber && (
                                        <span className="mt-1 block">
                                            Current block: #{currentBlockNumber.toLocaleString()}
                                        </span>
                                    )}
                                    {estimatedTime && (
                                        <span className="mt-1 block text-blue-400">
                                            Estimated time: {estimatedTime}
                                        </span>
                                    )}
                                </>
                            )}
                        </p>
                        <p className="text-muted-foreground mt-2 text-xs">
                            {isBlockFinalized
                                ? 'Please hold on a moment while we collect the data...'
                                : 'Checking every 12 seconds...'}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    // Hash route: the database lookup failed and the chain has not been
    // checked yet (its API is still connecting) — show a waiting state
    // instead of a premature "not found"
    if (isWaitingForBlock && !blockNumberQueryParam) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <LoadingSpinner message="Searching for extrinsic..." size="lg" />
                        <p className="text-muted-foreground mt-2 text-sm">
                            This extrinsic is not indexed yet. Checking recent blocks on the chain
                            for it.
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    // Error state
    if (error || !extrinsic) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                        <h3 className="mt-2 text-sm font-semibold">Extrinsic not found</h3>
                        <p className="text-muted-foreground mt-1 text-sm">
                            {error ||
                                (blockNumberQueryParam &&
                                    extrinsicIndexQueryParam &&
                                    `Extrinsic ${blockNumberQueryParam}-${extrinsicIndexQueryParam} could not be loaded.`) ||
                                (extrinsicHashQueryParam &&
                                    `Extrinsic with hash ${extrinsicHashQueryParam} not found`)}
                        </p>
                        {blockNumber && (
                            <Button
                                variant="outline"
                                onClick={
                                    isNavigatingToBlock
                                        ? undefined
                                        : () => handleBackToBlock(blockNumber)
                                }
                                className={`mt-4 ${isNavigatingToBlock ? 'cursor-wait' : ''}`}
                                disabled={isNavigatingToBlock}
                            >
                                {isNavigatingToBlock ? (
                                    <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                ) : (
                                    <FiArrowLeft className="mr-2 h-4 w-4" />
                                )}
                                {isNavigatingToBlock
                                    ? 'Navigating'
                                    : `Back to Block ${blockNumber}`}
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    const isContainingBlockFinalized =
        finalizedBlockNumber !== null &&
        blockNumber !== null &&
        blockNumber <= finalizedBlockNumber;

    return (
        <div className="flex h-full flex-col">
            {isChainFallback && (
                <div className="mb-4 flex items-start gap-2 rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-400">
                    <FiAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                        {isContainingBlockFinalized
                            ? 'This extrinsic is in a finalized block that is not yet fully indexed. Showing live data read directly from the chain — the page will switch to indexed data automatically.'
                            : 'This extrinsic is included in an unfinalized block. The block may still be replaced or removed if the chain reorganizes.'}
                    </span>
                </div>
            )}
            {/* Header with back button and extrinsic info */}
            <div className="pb-4">
                {blockNumber && (
                    <div className="mb-4">
                        <Button
                            variant="outline"
                            onClick={
                                isNavigatingToBlock
                                    ? undefined
                                    : () => handleBackToBlock(blockNumber)
                            }
                            className={`mb-4 ${isNavigatingToBlock ? 'cursor-wait' : ''}`}
                            disabled={isNavigatingToBlock}
                        >
                            {isNavigatingToBlock ? (
                                <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                            ) : (
                                <FiArrowLeft className="mr-2 h-4 w-4" />
                            )}
                            {isNavigatingToBlock
                                ? 'Navigating'
                                : `Back to Block ${blockNumber.toLocaleString()}`}
                        </Button>
                    </div>
                )}

                {blockInfo && extrinsic && events && validatorIdentitiesMap && (
                    <ExtrinsicDetails
                        blockInfo={blockInfo}
                        extrinsic={extrinsic}
                        events={events}
                        validatorIdentitiesMap={validatorIdentitiesMap}
                        subtensorErrorsMap={subtensorErrorsMap}
                        livePreview={isChainFallback}
                        unfinalized={isChainFallback && !isContainingBlockFinalized}
                    />
                )}
            </div>
        </div>
    );
}
