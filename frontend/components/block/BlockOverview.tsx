'use client';

import { AddressNameTag } from '@/components/ui/address-name-tag';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import {
    FiClock,
    FiActivity,
    FiCopy,
    FiCheck,
    FiToggleLeft,
    FiToggleRight,
    FiChevronDown,
    FiChevronRight,
    FiLayers,
    FiLoader,
    FiAlertTriangle,
} from 'react-icons/fi';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useRouter } from 'next/navigation';
import { format, formatDistanceToNow } from 'date-fns';
import { Extrinsic, BlockInfo } from '@/types';
import { fetchBlockExtrinsics, fetchBlockInfo, useValidatorIdentities } from '@/lib/block-api';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { EventsQuickView, type Event } from '@/components/block/EventsQuickView';
import { SystemEventsView } from '@/components/block/SystemEventsView';
import { ExtrinsicStatusIcon } from '@/components/block/ExtrinsicStatusIcon';
import { Identicon } from '@polkadot/react-identicon';
import {
    getCurrentBlockNumber,
    getFinalizedBlockNumber,
    getBlockDetailedInfo,
    getBlockExtrinsics,
} from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { DragScrollWrapper } from '../explorer/ui';
import { parseUtc } from '@/lib/format-date';

// After a near-tip block finalizes, how often and for how long to poll the
// indexer for it (the finalized-only ETL writes it seconds later)
const INDEXER_POLL_INTERVAL_MS = 3_000;
const INDEXER_POLL_WINDOW_MS = 45_000;

type BlockOverviewProps = (
    | { blockNumber: number; blockHash?: never }
    | { blockHash: string; blockNumber?: never }
) & {
    // Tab shown on load — the /blocks/{n}, /blocks/{n}/extrinsics, and
    // /blocks/{n}/events routes all render this component
    initialTab?: 'extrinsics' | 'events';
};

export function BlockOverview({
    blockNumber: blockNumberProp,
    blockHash,
    initialTab = 'extrinsics',
}: BlockOverviewProps) {
    const router = useRouter();
    const [resolvedBlockNumber, setResolvedBlockNumber] = useState<number | null>(
        blockNumberProp ?? null
    );
    const [isResolvingHash, setIsResolvingHash] = useState(!!blockHash);
    const blockNumber = resolvedBlockNumber ?? 0;

    const [activeTab, setActiveTab] = useState<'extrinsics' | 'events'>(initialTab);
    // The events tab content mounts on first activation and then stays
    // mounted (hidden) so switching tabs doesn't refetch hundreds of events
    const eventsTabLoaded = useRef(initialTab === 'events');
    eventsTabLoaded.current = eventsTabLoaded.current || activeTab === 'events';
    const [extrinsics, setExtrinsics] = useState<Extrinsic[]>([]);
    const [blockInfo, setBlockInfo] = useState<BlockInfo | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    // Block-level "does not exist": the chain tip confirms the requested
    // number is beyond the tip (and outside the near-tip waiting window), or
    // a hash route failed to resolve. Deliberately NOT derived from fetch
    // error messages — production builds sanitize server-action errors to
    // one generic message, so a transient failure is indistinguishable from
    // a 404 by message. Only this state (not a fetch failure) means the
    // block's events can't exist either.
    const [blockNotFound, setBlockNotFound] = useState(false);
    const [copiedField, setCopiedField] = useState<string | null>(null);
    const [showUTC, setShowUTC] = useState(false);
    const [isMobile, setIsMobile] = useState(false);
    const [expandedRows, setExpandedRows] = useState<Set<number>>(new Set());
    const [isNavigating, setIsNavigating] = useState<'prev' | 'next' | null>(null);
    const [isWaitingForBlock, setIsWaitingForBlock] = useState(false);
    // Hash route only: the requested hash exists on chain but is not part of
    // the canonical (indexed) chain — it was reorged out
    const [isReorgedOut, setIsReorgedOut] = useState(false);
    const [currentBlockNumber, setCurrentBlockNumber] = useState<number | null>(null);
    const [finalizedBlockNumber, setFinalizedBlockNumber] = useState<number | null>(null);
    const [pendingApiCheck, setPendingApiCheck] = useState(false);

    // Cache for events loaded by EventsQuickView — avoids refetch on collapse/expand toggle
    const eventsCacheRef = useRef(new Map<number, Event[]>());

    // Which block the displayed extrinsics were loaded for, per source. While
    // only the live chain preview has loaded (indexer still behind), the page
    // shows it with a warning instead of a spinner or an error.
    const liveDataBlockRef = useRef<number | null>(null);
    const liveBlockHashRef = useRef<string | null>(null);
    const apiDataBlockRef = useRef<number | null>(null);

    // Hash-route only: which blockHash has been resolved to a number, so a
    // later chain-API connect doesn't re-trigger resolution
    const resolvedHashRef = useRef<string | null>(null);

    // Bumped on every block change so an in-flight load for the previous
    // block can't write its result over the current block's state
    const loadGenRef = useRef(0);

    const { api } = useSubtensorApi();

    const { data: validatorIdentities } = useValidatorIdentities();
    const validatorIdentitiesMap = useMemo(
        () => new Map((validatorIdentities ?? []).map(identity => [identity.hotkey, identity])),
        [validatorIdentities]
    );

    useEffect(() => {
        setIsMobile(window.innerWidth < 768);
        const handleResize = () => setIsMobile(window.innerWidth < 768);
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    useEffect(() => {
        if (blockNumberProp !== undefined) {
            // A number route took over — the remembered hash resolution no
            // longer matches resolvedBlockNumber, so a later return to that
            // hash must re-resolve
            resolvedHashRef.current = null;
            setResolvedBlockNumber(blockNumberProp);
            setIsResolvingHash(false);
        }
    }, [blockNumberProp]);

    // Route-driven tab changes (soft navigation between /blocks/{n} and
    // /blocks/{n}/events) update the shown tab
    useEffect(() => {
        setActiveTab(initialTab);
    }, [initialTab]);

    // Clicking a tab keeps the URL in sync with what's shown. replaceState
    // (supported shallow routing in the App Router) avoids a re-render and
    // refetch that router.push would cause, and keeps Back pointed at the
    // previous page rather than walking through tab switches.
    const handleTabChange = (value: string) => {
        const tab = value === 'events' ? 'events' : 'extrinsics';
        setActiveTab(tab);
        if (resolvedBlockNumber !== null) {
            window.history.replaceState(
                null,
                '',
                tab === 'events'
                    ? `/blocks/${resolvedBlockNumber}/events`
                    : `/blocks/${resolvedBlockNumber}`
            );
        }
    };

    useEffect(() => {
        if (!blockHash) return;
        // Already resolved this hash — don't re-resolve when the chain API
        // connects later
        if (resolvedHashRef.current === blockHash) return;

        let cancelled = false;
        setIsResolvingHash(true);
        setIsLoading(true);
        setError(null);
        setBlockNotFound(false);

        const resolve = async () => {
            try {
                const info = await fetchBlockInfo(blockHash);
                if (cancelled) return;
                resolvedHashRef.current = blockHash;
                setResolvedBlockNumber(info.block_number);
                setIsResolvingHash(false);
                return;
            } catch {
                // Indexer doesn't know this hash (unfinalized or not yet
                // indexed) — fall back to resolving it on the chain, so the
                // number-based flow can show the live preview
            }
            if (cancelled) return;
            try {
                if (!api) {
                    // No chain connection yet — show the error for now; this
                    // effect re-runs and retries once the API connects
                    throw new Error('Chain API not connected');
                }
                const header = await api.rpc.chain.getHeader(blockHash);
                if (cancelled) return;
                resolvedHashRef.current = blockHash;
                setResolvedBlockNumber(header.number.toNumber());
                setIsResolvingHash(false);
            } catch {
                if (cancelled) return;
                setError(`Block ${blockHash} not found`);
                // Also blocks the events-standalone render — otherwise a
                // block number left over from a previous route would render
                // under this hash's URL instead of the not-found page
                setBlockNotFound(true);
                setIsLoading(false);
                setIsResolvingHash(false);
            }
        };
        resolve();

        return () => {
            cancelled = true;
        };
    }, [blockHash, api]);

    // Helper function to check if block is close to current block
    const isBlockCloseToCurrentBlock = (requestedBlock: number, currentBlock: number): boolean => {
        return Math.abs(requestedBlock - currentBlock) <= 12;
    };

    // The block is confirmed not to exist: beyond the chain tip (callers
    // handle the near-tip window separately, with isBlockCloseToCurrentBlock).
    // Shared so the cold-load and late-API paths can't drift apart.
    const isBeyondChainTip = (requestedBlock: number, currentBlock: number): boolean => {
        return requestedBlock > currentBlock;
    };

    // Helper function to load block data
    const loadBlockData = async (shouldSetLoading = true) => {
        const gen = loadGenRef.current;
        try {
            if (shouldSetLoading) {
                setIsLoading(true);
                setError(null);
                setBlockNotFound(false);
                setIsNavigating(null);
            }

            const [extrinsicsResult, blockInfoResult] = await Promise.allSettled([
                fetchBlockExtrinsics(blockNumber),
                fetchBlockInfo(blockNumber),
            ]);
            if (gen !== loadGenRef.current) return;

            // Only the extrinsics decide success — block info is enrichment,
            // and failing the whole load on it would trap a live preview in
            // the waiting state even after the block has been indexed
            if (extrinsicsResult.status === 'rejected') {
                throw extrinsicsResult.reason;
            }

            // Hash route: the indexed rows for this height describe one fork.
            // Verify they belong to the hash the URL asked for before
            // applying them — otherwise a reorged-out hash would silently
            // show the canonical fork's data. The chain is the authority on
            // which fork is canonical (the indexer can hold a best-head
            // block that later reorged), so ask it first and use the
            // indexer's hash only as a fallback.
            if (blockHash) {
                let canonicalHash: string | null = null;
                if (api) {
                    try {
                        const hashCodec = await api.rpc.chain.getBlockHash(blockNumber);
                        if (gen !== loadGenRef.current) return;
                        if (!hashCodec.isEmpty) {
                            canonicalHash = hashCodec.toHex();
                        }
                    } catch {
                        // Chain unavailable — fall back to the indexer's view
                    }
                }
                if (canonicalHash === null && blockInfoResult.status === 'fulfilled') {
                    canonicalHash = blockInfoResult.value.block_hash;
                }
                if (canonicalHash === null) {
                    // Can't tell which fork the indexed rows belong to —
                    // don't apply them; route through the normal failure
                    // handling (retry / preview / error)
                    throw blockInfoResult.status === 'rejected'
                        ? blockInfoResult.reason
                        : new Error('Unable to verify block hash');
                }
                if (canonicalHash.toLowerCase() !== blockHash.toLowerCase()) {
                    // The requested block was reorged out — keep showing the
                    // requested fork instead of the canonical block.
                    setIsWaitingForBlock(false);
                    setIsReorgedOut(true);
                    if (liveDataBlockRef.current === blockNumber) {
                        setError(null);
                        return;
                    }
                    // Direct link to a discarded fork with nothing on screen
                    // yet — load its contents from the chain so the reorg
                    // banner has something to describe
                    try {
                        if (!api) throw new Error('Chain API not connected');
                        const [info, chainExtrinsics] = await Promise.all([
                            getBlockDetailedInfo(api, blockNumber, blockHash),
                            getBlockExtrinsics(api, blockNumber, blockHash, { withStatus: true }),
                        ]);
                        if (gen !== loadGenRef.current) return;
                        liveDataBlockRef.current = blockNumber;
                        liveBlockHashRef.current = blockHash;
                        setBlockInfo(info);
                        setExtrinsics(chainExtrinsics);
                        setError(null);
                    } catch (previewErr) {
                        if (gen !== loadGenRef.current) return;
                        console.error('Failed to load reorged-out block from chain:', previewErr);
                        setError(`Block ${blockHash} is not part of the canonical chain`);
                    }
                    return;
                }
            }

            apiDataBlockRef.current = blockNumber;
            setExtrinsics(extrinsicsResult.value);
            // A background retry can succeed after a slower failure path
            // (e.g. checkBlockWithApi) already posted an error — loaded data
            // always wins over a stale verdict
            setError(null);
            setBlockNotFound(false);
            if (blockInfoResult.status === 'fulfilled') {
                // On a hash route the URL's hash was just verified canonical —
                // display it rather than the indexer's possibly-stale hash
                setBlockInfo(
                    blockHash
                        ? { ...blockInfoResult.value, block_hash: blockHash }
                        : blockInfoResult.value
                );
            } else {
                // Keep the existing block info (e.g. from the live preview)
                console.error('Failed to fetch block info:', blockInfoResult.reason);
            }
            setIsWaitingForBlock(false);
        } catch (err) {
            if (gen !== loadGenRef.current) return;
            // The live chain preview for this block is already on screen —
            // keep showing it and stay in the waiting state rather than
            // replacing it with an error; only the indexer is behind.
            if (liveDataBlockRef.current === blockNumber) {
                setIsWaitingForBlock(true);
                setError(null);
                return;
            }
            // Without a chain connection the failure can't be classified: a
            // missing block and a transient indexer error look alike, and the
            // user-facing copy is chosen only after the chain tip has had its
            // say ("not found" is reserved for chain-confirmed missing
            // blocks). Wait for the API; checkBlockWithApi re-evaluates.
            if (!api) {
                setIsWaitingForBlock(true);
                setError(null);
                setPendingApiCheck(true);
                return;
            }

            // Whatever the indexer failure (missing block, 500, network), a
            // near-tip block can still be served from the chain — enter the
            // waiting state so the live preview loads and the new-heads
            // subscription retries the indexer.
            //
            // Whether the block is confirmed missing comes from the chain
            // tip, never from the error: a transient indexer failure must not
            // take down the standalone events tab.
            let confirmedMissing = false;
            if (api) {
                try {
                    const currentBlock = await getCurrentBlockNumber(api);
                    if (gen !== loadGenRef.current) return;
                    setCurrentBlockNumber(currentBlock);

                    if (isBlockCloseToCurrentBlock(blockNumber, currentBlock)) {
                        setIsWaitingForBlock(true);
                        setError(null);
                        return;
                    }
                    // Past the near-tip window and beyond the chain tip —
                    // this block does not exist
                    confirmedMissing = isBeyondChainTip(blockNumber, currentBlock);
                } catch (chainErr) {
                    if (gen !== loadGenRef.current) return;
                    // Chain unreachable too — the block can't be confirmed
                    // missing OR near-tip, and concluding an error here would
                    // be terminal (nothing re-checks). Enter the waiting
                    // state instead: its subscription/interval machinery
                    // keeps retrying both the indexer and the chain until
                    // one answers, and classification happens then.
                    console.error('Failed to read chain tip:', chainErr);
                    setIsWaitingForBlock(true);
                    setError(null);
                    return;
                }
            }

            setError(
                confirmedMissing
                    ? `Block ${blockNumber} not found`
                    : 'Unable to load block data. Please try again later.'
            );
            setBlockNotFound(confirmedMissing);
            setIsWaitingForBlock(false);
        } finally {
            if (shouldSetLoading && gen === loadGenRef.current) {
                setIsLoading(false);
            }
        }
    };

    // Fetch extrinsics on component mount and when blockNumber changes
    useEffect(() => {
        if (isResolvingHash || resolvedBlockNumber === null) return;
        setIsWaitingForBlock(false);
        setIsReorgedOut(false);
        setBlockNotFound(false);
        setPendingApiCheck(false);
        setExpandedRows(new Set());
        eventsCacheRef.current = new Map();
        // Clear data from the previous block so a near-tip 404 can't fall
        // through to the main view with the old block's extrinsics
        loadGenRef.current += 1;
        liveDataBlockRef.current = null;
        liveBlockHashRef.current = null;
        apiDataBlockRef.current = null;
        setExtrinsics([]);
        setBlockInfo(null);
        loadBlockData();
    }, [blockNumber, isResolvingHash]);

    // Re-evaluate when API becomes available after a pending check
    useEffect(() => {
        if (!api || !pendingApiCheck) return;

        let isCancelled = false;

        const checkBlockWithApi = async () => {
            try {
                const currentBlock = await getCurrentBlockNumber(api);
                if (isCancelled) return; // Don't proceed if effect was cleaned up

                setCurrentBlockNumber(currentBlock);
                setPendingApiCheck(false);

                // A concurrent retry (the waiting effect's new-heads loop)
                // may have loaded the indexed data while the tip was being
                // read — never overwrite that success with a verdict from
                // this slower path
                if (apiDataBlockRef.current === blockNumber) {
                    setIsWaitingForBlock(false);
                    setError(null);
                    return;
                }

                if (
                    isBlockCloseToCurrentBlock(blockNumber, currentBlock) ||
                    liveDataBlockRef.current === blockNumber
                ) {
                    if (isCancelled) return;

                    // Block is close to current — keep waiting; the new-heads
                    // subscription drives the retries.
                    setIsWaitingForBlock(true);
                    setError(null);
                } else {
                    // Too far from the tip for a live preview. "Not found"
                    // copy only when the chain confirms the block is beyond
                    // the tip — a historical block the indexer failed on
                    // does exist, and keeps the standalone events tab alive.
                    const missing = isBeyondChainTip(blockNumber, currentBlock);
                    setIsWaitingForBlock(false);
                    setError(
                        missing
                            ? `Block ${blockNumber} not found`
                            : 'Unable to load block data. Please try again later.'
                    );
                    setBlockNotFound(missing);
                }
            } catch (err) {
                if (isCancelled) return;
                setPendingApiCheck(false);
                // Chain tip unreadable — the block can't be confirmed
                // missing, and an error posted here would be terminal
                // (nothing re-checks it). Keep or enter the waiting state:
                // its subscription/interval machinery retries until the
                // chain or the indexer answers, and any live preview
                // already on screen stays up.
                console.error('Failed to read chain tip:', err);
                setIsWaitingForBlock(true);
                setError(null);
            }
        };

        checkBlockWithApi();

        return () => {
            isCancelled = true;
        };
    }, [api, pendingApiCheck, blockNumber]);

    // While waiting for a near-tip block: subscribe to new heads and retry
    // the indexer once the block exists, show a live chain preview in the
    // meantime, and track the finalized head so the UI can say whether the
    // block is actually finalized
    useEffect(() => {
        if (!isWaitingForBlock || !api) return;

        let cancelled = false;
        let unsubNewHeads: (() => void) | undefined;
        let unsubFinalized: (() => void) | undefined;
        let retrying = false;
        let liveLoading = false;
        let fallbackInterval: ReturnType<typeof setInterval> | undefined;
        let finalizedFallbackInterval: ReturnType<typeof setInterval> | undefined;
        let finalizedSeen = 0;
        let indexerPoll: ReturnType<typeof setInterval> | undefined;
        let indexerPollTimeout: ReturnType<typeof setTimeout> | undefined;
        let indexerPollExpired = false;

        const retryLoad = async () => {
            if (retrying) return;
            retrying = true;
            try {
                await loadBlockData(false);
            } finally {
                retrying = false;
            }
        };

        // The indexer only ingests finalized blocks, so a retry before the
        // block is finalized can only miss. Once it is, poll briefly: the
        // write lands seconds after finality, and waiting for the next head
        // (~12 s) would add that much latency to every near-tip visit. If the
        // poll window passes without the block, per-head retries take over.
        const startIndexerPolling = () => {
            if (indexerPoll || indexerPollExpired) return;
            retryLoad();
            indexerPoll = setInterval(retryLoad, INDEXER_POLL_INTERVAL_MS);
            indexerPollTimeout = setTimeout(() => {
                indexerPollExpired = true;
                if (indexerPoll) clearInterval(indexerPoll);
                indexerPoll = undefined;
            }, INDEXER_POLL_WINDOW_MS);
        };

        // Read the block straight from the chain so it can be shown (with a
        // warning) before the indexer has it
        const loadLivePreview = async () => {
            if (liveLoading) return;
            liveLoading = true;
            try {
                // Resolve the hash once and pin both fetches to it, so the
                // header and extrinsics can't come from different forks
                // mid-reorg. This also detects when a shown preview was
                // reorged out (the hash at this height changed). A hash route
                // is pinned to the URL's hash — that exact block is what the
                // user asked for.
                let pinnedHash: string;
                if (blockHash) {
                    pinnedHash = blockHash;
                } else {
                    const hashCodec = await api.rpc.chain.getBlockHash(blockNumber);
                    if (cancelled || hashCodec.isEmpty) return;
                    pinnedHash = hashCodec.toHex();
                }
                if (
                    liveDataBlockRef.current === blockNumber &&
                    liveBlockHashRef.current === pinnedHash
                ) {
                    return;
                }
                const [info, chainExtrinsics] = await Promise.all([
                    getBlockDetailedInfo(api, blockNumber, pinnedHash),
                    getBlockExtrinsics(api, blockNumber, pinnedHash, { withStatus: true }),
                ]);
                // Indexed data may have landed while we were fetching — never
                // overwrite it with the chain preview
                if (cancelled || apiDataBlockRef.current === blockNumber) return;
                liveDataBlockRef.current = blockNumber;
                liveBlockHashRef.current = pinnedHash;
                setBlockInfo(info);
                setExtrinsics(chainExtrinsics);
            } catch (err) {
                console.error('Failed to load live block preview:', err);
            } finally {
                liveLoading = false;
            }
        };

        const checkTip = async () => {
            try {
                const head = await getCurrentBlockNumber(api);
                if (cancelled) return;
                setCurrentBlockNumber(head);
                // Only preview near-tip blocks — blocks further back that the
                // indexer is missing keep their "not found" semantics
                if (head >= blockNumber && isBlockCloseToCurrentBlock(blockNumber, head)) {
                    loadLivePreview();
                }
            } catch (err) {
                console.error('Failed to poll chain tip:', err);
            }
        };

        // Finality never regresses — ignore lower values from a lagged node
        const applyFinalized = (headNumber: number) => {
            setFinalizedBlockNumber(prev =>
                prev !== null && prev > headNumber ? prev : headNumber
            );
            finalizedSeen = Math.max(finalizedSeen, headNumber);
            if (finalizedSeen >= blockNumber) startIndexerPolling();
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
            .subscribeNewHeads(header => {
                if (cancelled) return;

                const headNumber = header.number.toNumber();
                setCurrentBlockNumber(headNumber);

                // Retry once per head, only after the chain has reached the
                // block — and only as the fallback once finality polling has
                // run out (see startIndexerPolling)
                if (headNumber >= blockNumber) {
                    // The finalized subscription can go quiet without
                    // rejecting (dropped after a ws reconnect) and the seed
                    // poll can fail — re-check finality each head until the
                    // block is finalized so indexer polling still starts
                    if (finalizedSeen < blockNumber) pollFinalized();
                    if (indexerPollExpired) retryLoad();
                    if (isBlockCloseToCurrentBlock(blockNumber, headNumber)) {
                        loadLivePreview();
                    }
                }
            })
            .then(u => {
                if (cancelled) {
                    u();
                } else {
                    unsubNewHeads = u;
                }
            })
            .catch(err => {
                // Subscription failed — fall back to timed retries so the
                // waiting state can't hang forever
                console.error('Failed to subscribe to new heads:', err);
                if (cancelled) return;
                fallbackInterval = setInterval(() => {
                    retryLoad();
                    checkTip();
                }, 12_000);
            });

        api.rpc.chain
            .subscribeFinalizedHeads(header => {
                if (cancelled) return;
                applyFinalized(header.number.toNumber());
            })
            .then(u => {
                if (cancelled) {
                    u();
                } else {
                    unsubFinalized = u;
                }
            })
            .catch(err => {
                // Subscription failed — fall back to polling so finalization
                // status still updates
                console.error('Failed to subscribe to finalized heads:', err);
                if (cancelled) return;
                finalizedFallbackInterval = setInterval(pollFinalized, 12_000);
            });

        // Seed right away rather than waiting for the first notifications
        checkTip();
        pollFinalized();

        return () => {
            cancelled = true;
            unsubNewHeads?.();
            unsubFinalized?.();
            if (indexerPoll) clearInterval(indexerPoll);
            if (indexerPollTimeout) clearTimeout(indexerPollTimeout);
            if (fallbackInterval) {
                clearInterval(fallbackInterval);
            }
            if (finalizedFallbackInterval) {
                clearInterval(finalizedFallbackInterval);
            }
        };
    }, [isWaitingForBlock, api, blockNumber, blockHash]);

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

    const sortedExtrinsics = useMemo(() => {
        // Filter extrinsics to handle duplicates with same extrinsic_index
        const filteredExtrinsics = extrinsics.reduce((acc, extrinsic) => {
            const existingIndex = acc.findIndex(
                e => e.extrinsic_index === extrinsic.extrinsic_index
            );

            if (existingIndex === -1) {
                // No duplicate, add normally
                acc.push(extrinsic);
            } else {
                // Duplicate found - check if current one is 'batch' or 'proxy'
                const currentFunction = extrinsic.call_function.toLowerCase();
                const existingFunction = acc[existingIndex].call_function.toLowerCase();

                if (currentFunction.includes('batch') || currentFunction.includes('proxy')) {
                    // Replace existing with batch/proxy version
                    acc[existingIndex] = extrinsic;
                }
                // If current is not batch/proxy, keep existing (don't add current)
            }

            return acc;
        }, [] as Extrinsic[]);

        return filteredExtrinsics.sort((a, b) => a.extrinsic_index - b.extrinsic_index);
    }, [extrinsics]);

    const toggleRowExpansion = (extrinsicIndex: number) => {
        setExpandedRows(prev => {
            const newSet = new Set(prev);
            if (newSet.has(extrinsicIndex)) {
                newSet.delete(extrinsicIndex);
            } else {
                newSet.add(extrinsicIndex);
            }
            return newSet;
        });
    };

    // Prev/Next keep the selected tab: viewing System Events and stepping to
    // another block should land on that block's System Events
    const blockPath = (targetBlock: number) =>
        activeTab === 'events' ? `/blocks/${targetBlock}/events` : `/blocks/${targetBlock}`;

    const handlePreviousBlock = () => {
        if (blockNumber <= 0) return;
        setIsNavigating('prev');
        router.push(blockPath(blockNumber - 1));
    };

    const handleNextBlock = () => {
        setIsNavigating('next');
        router.push(blockPath(blockNumber + 1));
    };

    const blockDate = useMemo(() => {
        if (extrinsics.length === 0) return null;
        return parseUtc(extrinsics[0].timestamp);
    }, [extrinsics]);

    const timeAgo = useMemo(() => {
        if (!blockDate) return '';
        return formatDistanceToNow(blockDate, { addSuffix: true });
    }, [blockDate]);

    const truncatedHash = useMemo(() => {
        if (!blockInfo?.block_hash) return null;
        return `${blockInfo.block_hash.slice(0, 10)}...${blockInfo.block_hash.slice(-8)}`;
    }, [blockInfo]);

    // The events tab loads from its own API, so once it has been activated
    // (or the route landed on it) the tabbed layout renders without waiting
    // on the extrinsics fetch, and a transient extrinsics failure shows
    // inside the Extrinsics tab instead of replacing the whole page — which
    // would take the working events view down with it. Block-level states do
    // still replace the page: a block that doesn't exist (blockNotFound) or
    // isn't produced/indexed yet (the waiting state below) has no events
    // either, so those show the full-page not-found/waiting UI — which also
    // unmounts the events view and stops its empty-result polling. Requires
    // a resolved block number (the events API is keyed by it) and a
    // canonical block (a reorged-out block's events tab is disabled; the
    // indexer would return the other fork's events).
    const eventsTabStandalone =
        eventsTabLoaded.current &&
        resolvedBlockNumber !== null &&
        !isResolvingHash &&
        !isReorgedOut &&
        !blockNotFound;

    // Loading state
    if (isLoading && !eventsTabStandalone) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading block data..." size="lg" />
            </div>
        );
    }

    // Waiting for block state — once the live chain preview has loaded,
    // fall through to the main view (with a warning banner) instead
    if (isWaitingForBlock && extrinsics.length === 0) {
        const isOnChain = currentBlockNumber !== null && blockNumber <= currentBlockNumber;
        const isFinalizedOnChain =
            finalizedBlockNumber !== null && blockNumber <= finalizedBlockNumber;

        // Calculate estimated time for blocks that haven't been produced yet
        const getEstimatedTime = () => {
            if (!currentBlockNumber || isOnChain) return null;

            const blockDifference = blockNumber - currentBlockNumber;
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
                                isFinalizedOnChain
                                    ? 'Collecting block data...'
                                    : isOnChain
                                      ? 'Loading block data...'
                                      : 'Waiting for block data...'
                            }
                            size="lg"
                        />
                        <p className="text-muted-foreground mt-2 text-sm">
                            {isFinalizedOnChain ? (
                                <>
                                    Block #{blockNumber.toLocaleString()} has been finalized. We are
                                    preparing the data.
                                </>
                            ) : isOnChain ? (
                                <>
                                    Block #{blockNumber.toLocaleString()} is on the chain. Loading
                                    live block data.
                                </>
                            ) : (
                                <>
                                    Waiting for block #{blockNumber.toLocaleString()} to be
                                    produced.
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
                            {isOnChain
                                ? 'Please hold on a moment while we collect the data...'
                                : 'Checking as new blocks arrive...'}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    // Error state
    if ((error || extrinsics.length === 0) && !eventsTabStandalone) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                        <h3 className="mt-2 text-sm font-semibold">Block not found</h3>
                        <p className="text-muted-foreground mt-1 text-sm">
                            {error ||
                                `Block ${blockHash ?? blockNumber} could not be loaded or has no extrinsics.`}
                        </p>
                        <Button asChild variant="outline" className="mt-4">
                            <Link href="/blocks">
                                <FiActivity className="mr-2 h-4 w-4" />
                                View latest blocks
                            </Link>
                        </Button>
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

    const isLivePreview = isWaitingForBlock || isReorgedOut;

    return (
        <div className="flex h-full flex-col">
            {isLivePreview && (
                <div className="mb-4 flex items-start gap-2 rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-400">
                    <FiAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                        {isReorgedOut
                            ? 'This block was not included in the canonical chain — it was reorged out. Showing its contents as read from the chain; it is not part of finalized history.'
                            : finalizedBlockNumber === null
                              ? 'This block is not yet fully indexed. Showing live data read directly from the chain — events and other details will appear once indexing completes.'
                              : blockNumber <= finalizedBlockNumber
                                ? 'This block is finalized but not yet fully indexed. Showing live data read directly from the chain — events and other details will appear once indexing completes.'
                                : 'This block has not been finalized yet. Showing live data read directly from the chain — its contents may still change until it is finalized.'}
                    </span>
                </div>
            )}
            {/* Combined Block and Extrinsics */}
            <div className="flex flex-1 flex-col">
                <div>
                    <div className="flex flex-col items-start gap-2 md:flex-row md:items-center md:gap-4">
                        <div className="flex flex-1 flex-col gap-2 md:flex-row md:items-center md:gap-4">
                            <h2 className="hidden text-2xl font-bold md:block">
                                Block #{blockNumber.toLocaleString()}
                            </h2>
                            <h3 className="text-xl font-bold md:hidden">
                                Block #{blockNumber.toLocaleString()}
                            </h3>
                            {truncatedHash && (
                                <div className="flex items-center gap-2">
                                    <span className="text-muted-foreground font-mono text-sm md:text-base">
                                        {truncatedHash}
                                    </span>
                                    <CopyButton
                                        text={blockInfo!.block_hash!}
                                        field="block_hash"
                                        label="block hash"
                                    />
                                </div>
                            )}
                        </div>

                        {/* Block Navigation Buttons */}
                        <div className="flex items-center gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={blockNumber <= 0 || isNavigating === 'prev'}
                                onClick={handlePreviousBlock}
                                className="h-8 px-2 text-xs md:h-9 md:px-3 md:text-sm"
                            >
                                {isNavigating === 'prev' ? (
                                    <>
                                        <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                        {isMobile ? '←' : '← Prev'}
                                    </>
                                ) : (
                                    <>{isMobile ? '←' : '← Prev'}</>
                                )}
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={isNavigating === 'next'}
                                onClick={handleNextBlock}
                                className="h-8 px-2 text-xs md:h-9 md:px-3 md:text-sm"
                            >
                                {isNavigating === 'next' ? (
                                    <>
                                        <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                        {isMobile ? '→' : 'Next →'}
                                    </>
                                ) : (
                                    <>{isMobile ? '→' : 'Next →'}</>
                                )}
                            </Button>
                        </div>
                    </div>

                    {/* No extrinsics loaded (events-standalone render) means no
                        block timestamp to show */}
                    {blockDate && (
                        <div className="mt-2 flex items-center gap-4">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setShowUTC(!showUTC)}
                                className="h-6 w-[86px] justify-start px-2 text-xs"
                            >
                                {showUTC ? (
                                    <>
                                        <FiToggleRight className="mr-1 h-3 w-3" />
                                        UTC
                                    </>
                                ) : (
                                    <>
                                        <FiToggleLeft className="mr-1 h-3 w-3" />
                                        Local
                                    </>
                                )}
                            </Button>
                            <div className="flex items-center gap-2">
                                <FiClock className="text-muted-foreground h-4 w-4" />
                                <span className="text-sm">
                                    {showUTC
                                        ? format(
                                              new Date(
                                                  blockDate.getTime() +
                                                      blockDate.getTimezoneOffset() * 60000
                                              ),
                                              isMobile ? 'MMM d, HH:mm' : 'PPpp'
                                          ) + ' UTC'
                                        : format(blockDate, isMobile ? 'MMM d, HH:mm' : 'PPpp')}
                                </span>
                                <span className="text-muted-foreground text-xs">({timeAgo})</span>
                            </div>
                        </div>
                    )}
                </div>

                <Tabs value={activeTab} onValueChange={handleTabChange} className="mt-4">
                    <TabsList>
                        <TabsTrigger value="extrinsics" className="flex items-center gap-2">
                            <FiActivity className="h-4 w-4" />
                            Extrinsics ({isLoading ? '…' : extrinsics.length})
                        </TabsTrigger>
                        {/* Kept enabled during the live preview even though system
                            events are indexer-only (no chain fallback): initialTab or
                            Prev/Next can land on this tab near the tip, and disabling
                            the trigger would then make it unselectable after switching
                            away. The view itself explains when the block isn't
                            indexed yet. Reorged-out blocks (hash route only, which
                            always starts on Extrinsics) do stay disabled — the indexer
                            would return the canonical block's events, not this one's. */}
                        <TabsTrigger
                            value="events"
                            className="flex items-center gap-2"
                            disabled={isReorgedOut}
                            title={
                                isReorgedOut
                                    ? 'This block is not part of the canonical chain'
                                    : undefined
                            }
                        >
                            <FiLayers className="h-4 w-4" />
                            System Events
                        </TabsTrigger>
                    </TabsList>
                    <TabsContent value="extrinsics">
                        {/* Reachable with extrinsics still loading / failed only in
                            the events-standalone render — otherwise the full-page
                            states above have already returned */}
                        {isLoading ? (
                            <div className="flex h-[70vh] items-center justify-center">
                                <LoadingSpinner message="Loading extrinsics..." size="lg" />
                            </div>
                        ) : error || extrinsics.length === 0 ? (
                            <div className="flex h-[70vh] items-center justify-center px-4">
                                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6 text-center">
                                    <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                                    <h3 className="mt-2 text-sm font-semibold">
                                        Extrinsics unavailable
                                    </h3>
                                    <p className="text-muted-foreground mt-1 text-sm">
                                        {error ||
                                            `Block ${blockNumber} could not be loaded or has no extrinsics.`}
                                    </p>
                                </div>
                            </div>
                        ) : (
                            <DragScrollWrapper className="h-[70vh] overflow-y-auto">
                                <Table noScrollWrapper>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead className="text-left font-bold">
                                                Extrinsic
                                            </TableHead>
                                            <TableHead className="text-center font-bold">
                                                Status
                                            </TableHead>
                                            <TableHead className="text-left font-bold">
                                                Module
                                            </TableHead>
                                            <TableHead className="text-left font-bold">
                                                Function
                                            </TableHead>
                                            <TableHead className="text-left font-bold">
                                                From
                                            </TableHead>
                                            <TableHead className="text-center font-bold">
                                                Signature
                                            </TableHead>
                                            <TableHead className="text-center font-bold">
                                                Events
                                            </TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {sortedExtrinsics.map(extrinsic => (
                                            <React.Fragment
                                                key={`${extrinsic.extrinsic_index}-${extrinsic.call_function}`}
                                            >
                                                <TableRow>
                                                    <TableCell className="overflow-hidden">
                                                        {isReorgedOut ? (
                                                            // The detail page resolves this identifier on the
                                                            // canonical chain, which would show the other
                                                            // fork's extrinsic — don't link from a reorged-out
                                                            // block
                                                            <span
                                                                className="font-mono"
                                                                title="This block is not part of the canonical chain, so its extrinsics have no detail page"
                                                            >
                                                                {`${blockNumber}-${extrinsic.extrinsic_index}`}
                                                            </span>
                                                        ) : (
                                                            // Fine to link during the live preview too — the
                                                            // detail page falls back to chain data for
                                                            // near-tip extrinsics the indexer doesn't have yet
                                                            <Link
                                                                href={`/blocks/${blockNumber}/extrinsics/${extrinsic.extrinsic_index}`}
                                                                className="font-mono text-blue-400 hover:underline"
                                                            >
                                                                {`${blockNumber}-${extrinsic.extrinsic_index}`}
                                                            </Link>
                                                        )}
                                                        <span className="text-muted-foreground ml-2 font-mono text-[11px]">
                                                            {extrinsic.extrinsic_hash.slice(0, 10)}
                                                            ...
                                                        </span>
                                                        <CopyButton
                                                            text={extrinsic.extrinsic_hash}
                                                            field={`hash-${extrinsic.extrinsic_index}`}
                                                            label="hash"
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        <ExtrinsicStatusIcon
                                                            success={extrinsic.success}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="overflow-hidden">
                                                        <Badge variant="secondary">
                                                            {extrinsic.call_module}
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell className="overflow-hidden">
                                                        <span className="text-muted-foreground text-xs">
                                                            {extrinsic.call_function}
                                                        </span>
                                                    </TableCell>
                                                    <TableCell className="overflow-hidden">
                                                        <div className="flex items-center gap-1">
                                                            <Identicon
                                                                value={extrinsic.address}
                                                                size={16}
                                                            />
                                                            {extrinsic.address ? (
                                                                <>
                                                                    <Link
                                                                        href={`/portfolio/${extrinsic.address}`}
                                                                        className="text-blue-400 hover:underline"
                                                                    >
                                                                        {validatorIdentitiesMap.get(
                                                                            extrinsic.address
                                                                        ) ? (
                                                                            <span className="text-xs">
                                                                                {
                                                                                    validatorIdentitiesMap.get(
                                                                                        extrinsic.address
                                                                                    )?.name
                                                                                }
                                                                            </span>
                                                                        ) : (
                                                                            <code className="text-xs">
                                                                                <AddressNameTag
                                                                                    address={
                                                                                        extrinsic.address
                                                                                    }
                                                                                />{' '}
                                                                                {`${extrinsic.address.slice(0, 8)}...${extrinsic.address.slice(-6)}`}
                                                                            </code>
                                                                        )}
                                                                    </Link>
                                                                    <CopyButton
                                                                        text={extrinsic.address}
                                                                        field={`address-${extrinsic.extrinsic_index}`}
                                                                        label="address"
                                                                    />
                                                                </>
                                                            ) : (
                                                                <span className="text-muted-foreground text-xs">
                                                                    —
                                                                </span>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        {extrinsic.raw_signature && (
                                                            <ClickableInfoTooltip
                                                                content={
                                                                    <div className="space-y-2">
                                                                        <div className="text-sm font-medium">
                                                                            Raw Signature:
                                                                        </div>
                                                                        <pre
                                                                            className={`bg-muted overflow-x-auto rounded p-2 text-xs break-all whitespace-pre-wrap ${isMobile ? 'max-w-[80vw]' : 'max-w-xs'}`}
                                                                        >
                                                                            {(() => {
                                                                                try {
                                                                                    return JSON.stringify(
                                                                                        JSON.parse(
                                                                                            extrinsic.raw_signature
                                                                                        ),
                                                                                        null,
                                                                                        2
                                                                                    );
                                                                                } catch {
                                                                                    return extrinsic.raw_signature;
                                                                                }
                                                                            })()}
                                                                        </pre>
                                                                        {extrinsic.raw_signature !==
                                                                            'null' && (
                                                                            <div className="flex justify-end">
                                                                                <CopyButton
                                                                                    text={
                                                                                        extrinsic.raw_signature
                                                                                    }
                                                                                    field={`signature-${extrinsic.extrinsic_index}`}
                                                                                    label="signature"
                                                                                />
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                }
                                                                iconSize={14}
                                                                side="left"
                                                                ariaLabel="View raw signature"
                                                            />
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        {isLivePreview ? (
                                                            <span
                                                                className="text-muted-foreground text-xs"
                                                                title="Events are available once the block has been indexed"
                                                            >
                                                                —
                                                            </span>
                                                        ) : (
                                                            <Button
                                                                variant="ghost"
                                                                size="sm"
                                                                className="h-6 px-2 text-xs"
                                                                onClick={() =>
                                                                    toggleRowExpansion(
                                                                        extrinsic.extrinsic_index
                                                                    )
                                                                }
                                                            >
                                                                {expandedRows.has(
                                                                    extrinsic.extrinsic_index
                                                                ) ? (
                                                                    <FiChevronDown className="mr-1 h-3 w-3" />
                                                                ) : (
                                                                    <FiChevronRight className="mr-1 h-3 w-3" />
                                                                )}
                                                                {expandedRows.has(
                                                                    extrinsic.extrinsic_index
                                                                )
                                                                    ? 'Hide'
                                                                    : 'View'}
                                                            </Button>
                                                        )}
                                                    </TableCell>
                                                </TableRow>
                                                {expandedRows.has(extrinsic.extrinsic_index) && (
                                                    <TableRow>
                                                        <TableCell colSpan={7} className="p-0">
                                                            <EventsQuickView
                                                                blockNumber={blockNumber}
                                                                extrinsicIndex={
                                                                    extrinsic.extrinsic_index
                                                                }
                                                                cacheRef={eventsCacheRef}
                                                            />
                                                        </TableCell>
                                                    </TableRow>
                                                )}
                                            </React.Fragment>
                                        ))}
                                    </TableBody>
                                </Table>
                            </DragScrollWrapper>
                        )}
                    </TabsContent>
                    <TabsContent value="events" forceMount className="data-[state=inactive]:hidden">
                        {eventsTabLoaded.current && (
                            <div className="h-[70vh] overflow-y-auto">
                                <SystemEventsView blockNumber={blockNumber} />
                            </div>
                        )}
                    </TabsContent>
                </Tabs>
            </div>

            {/* Navigation */}
            <div className="bg-background mt-4 flex items-center justify-between border-t p-4">
                <Button
                    variant="outline"
                    disabled={blockNumber <= 0 || isNavigating === 'prev'}
                    onClick={handlePreviousBlock}
                >
                    {isNavigating === 'prev' ? (
                        <>
                            <FiLoader className="mr-2 h-4 w-4 animate-spin" />←{' '}
                            {isMobile ? 'Prev' : 'Previous Block'}
                        </>
                    ) : (
                        <>← {isMobile ? 'Prev' : 'Previous Block'}</>
                    )}
                </Button>
                <Badge variant="secondary">Block #{blockNumber.toLocaleString()}</Badge>
                <Button
                    variant="outline"
                    disabled={isNavigating === 'next'}
                    onClick={handleNextBlock}
                >
                    {isNavigating === 'next' ? (
                        <>
                            <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                            {isMobile ? 'Next' : 'Next Block'} →
                        </>
                    ) : (
                        <>{isMobile ? 'Next' : 'Next Block'} →</>
                    )}
                </Button>
            </div>
        </div>
    );
}
