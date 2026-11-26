'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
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
    FiPackage,
} from 'react-icons/fi';
import Link from 'next/link';
import { format, formatDistanceToNow } from 'date-fns';
import { Extrinsic, ValidatorIdentity, BlockInfo } from '@/types';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { Identicon } from '@polkadot/react-identicon';
import { AddressDisplay } from '@/components/ui/address-display';
import { AddressNameTag } from '@/components/ui/address-name-tag';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import CallArgsDisplay from './CallArgsDisplay';
import {
    decodeErrorsWithLookup,
    decodeErrorsWithRegistry,
    extractErrorsFromEvents,
    runtimeErrorsToLookup,
    type SubtensorErrorsLookup,
} from '@/lib/subtensor-extrinsic-errors';
import { fetchRuntimeErrors } from '@/lib/tao-api-service';
import { parseUtc } from '@/lib/format-date';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useQuery } from '@tanstack/react-query';

type Event = Record<string, Date | number | boolean | string | null>;

interface ExtrinsicDetailsProps {
    blockInfo: BlockInfo;
    extrinsic: Extrinsic;
    events: Event[];
    validatorIdentitiesMap: Map<string, ValidatorIdentity>;
    subtensorErrorsMap: SubtensorErrorsLookup;
    /** The data on screen was read directly from the chain, not the indexer */
    livePreview?: boolean;
    /** The containing block has not been finalized yet */
    unfinalized?: boolean;
}

function OverviewRow({
    label,
    children,
    copyText,
    copyField,
    onCopy,
    copiedField,
    expandable,
}: {
    label: string;
    children: React.ReactNode;
    copyText?: string;
    copyField?: string;
    onCopy?: (text: string, field: string) => void;
    copiedField?: string | null;
    expandable?: boolean;
}) {
    const [expanded, setExpanded] = useState(false);

    return (
        <div className="border-border/40 flex min-h-[44px] border-b last:border-b-0">
            <div className="text-muted-foreground flex w-[140px] shrink-0 items-start px-4 py-3 text-sm font-medium md:w-[180px]">
                {label}
            </div>
            <div className="flex min-w-0 flex-1 items-start gap-2 px-4 py-3">
                {expandable ? (
                    <div className="min-w-0 flex-1">
                        <div
                            className={`font-mono text-sm break-all ${expanded ? '' : 'line-clamp-2'}`}
                        >
                            {children}
                        </div>
                        <button
                            onClick={() => setExpanded(!expanded)}
                            className="text-primary mt-1 text-xs hover:underline"
                        >
                            {expanded ? 'Show less' : 'Show more'}
                        </button>
                    </div>
                ) : (
                    <div className="min-w-0 flex-1 text-sm">{children}</div>
                )}
                {copyText && copyField && onCopy && (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onCopy(copyText, copyField)}
                        className="h-auto shrink-0 p-1"
                    >
                        {copiedField === copyField ? (
                            <FiCheck className="h-3.5 w-3.5 text-green-500" />
                        ) : (
                            <FiCopy className="text-muted-foreground h-3.5 w-3.5" />
                        )}
                    </Button>
                )}
            </div>
        </div>
    );
}

export function ExtrinsicDetails({
    blockInfo,
    extrinsic,
    events,
    validatorIdentitiesMap,
    subtensorErrorsMap,
    livePreview = false,
    unfinalized = false,
}: ExtrinsicDetailsProps) {
    const [copiedField, setCopiedField] = useState<string | null>(null);
    const [showUTC, setShowUTC] = useState(false);
    const [isMobile, setIsMobile] = useState(false);
    // #event-{event_idx} hash: which event to scroll to, and whether its
    // highlight ring is currently showing
    const [highlightTarget, setHighlightTarget] = useState<number | null>(null);
    const [highlightVisible, setHighlightVisible] = useState(false);
    const [copiedEventIdx, setCopiedEventIdx] = useState<number | null>(null);

    useEffect(() => {
        setIsMobile(window.innerWidth < 768);
        const handleResize = () => setIsMobile(window.innerWidth < 768);
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    // Read the #event-{idx} hash on mount, and again on same-document hash
    // changes (e.g. pasting a deep link while already on the page)
    useEffect(() => {
        const readHash = () => {
            const match = /^#event-(\d+)$/.exec(window.location.hash);
            setHighlightTarget(match ? Number(match[1]) : null);
            setHighlightVisible(false);
        };
        readHash();
        window.addEventListener('hashchange', readHash);
        return () => window.removeEventListener('hashchange', readHash);
    }, []);

    // Chain-preview events carry no event_idx, so the target card may only
    // appear once indexed data replaces them — retry whenever events change
    useEffect(() => {
        if (highlightTarget === null || highlightVisible) return;
        const element = document.getElementById(`event-${highlightTarget}`);
        if (!element) return;
        // Instant, not smooth — smooth scrolling is silently dropped inside
        // this layout's nested scroll containers (html/body are overflow:hidden)
        element.scrollIntoView({ block: 'center' });
        setHighlightVisible(true);
    }, [highlightTarget, highlightVisible, events]);

    useEffect(() => {
        if (!highlightVisible) return;
        const timeout = setTimeout(() => {
            setHighlightVisible(false);
            setHighlightTarget(null);
        }, 5000);
        return () => clearTimeout(timeout);
    }, [highlightVisible]);

    // Copy a shareable deep link to one event of this extrinsic
    const copyEventLink = async (eventIdx: number) => {
        try {
            await navigator.clipboard.writeText(
                `${window.location.origin}/blocks/${extrinsic.block_number}/extrinsics/${extrinsic.extrinsic_index}#event-${eventIdx}`
            );
            setCopiedEventIdx(eventIdx);
            setTimeout(() => setCopiedEventIdx(null), 2000);
        } catch (err) {
            console.error('Failed to copy event link:', err);
        }
    };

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

    const extrinsicDate = useMemo(() => {
        if (!extrinsic) return null;
        return parseUtc(extrinsic.timestamp);
    }, [extrinsic]);

    const timeAgo = useMemo(() => {
        if (!extrinsicDate) return '';
        return formatDistanceToNow(extrinsicDate, { addSuffix: true });
    }, [extrinsicDate]);

    // Extract errors from events. Pallet and error indices move between
    // runtimes, so the block's own runtime (from the API) names them; the
    // connected chain's current metadata is the fallback, and the curated
    // registry only refines SubtensorModule descriptions
    const { api } = useSubtensorApi();
    const hasFailure = useMemo(
        () =>
            events.some(e =>
                ['ExtrinsicFailed', 'BatchInterrupted', 'ItemFailed'].includes(String(e.event_name))
            ),
        [events]
    );
    // isLoading covers the retries too; once they are exhausted the card
    // settles on "unknown" instead of waiting for data that will not come
    const { data: runtimeErrors, isLoading: isDecoding } = useQuery({
        queryKey: ['runtime-errors', blockInfo.block_number],
        queryFn: () => fetchRuntimeErrors(blockInfo.block_number),
        enabled: hasFailure,
        staleTime: Infinity,
        retry: 2,
        retryDelay: attempt => Math.min(1000 * 2 ** attempt, 5_000),
    });
    const parsedErrors = useMemo(() => {
        let errors = extractErrorsFromEvents(events, subtensorErrorsMap);
        if (runtimeErrors)
            errors = decodeErrorsWithLookup(
                errors,
                runtimeErrorsToLookup(runtimeErrors.errors),
                subtensorErrorsMap
            );
        if (api) errors = decodeErrorsWithRegistry(errors, api.registry, subtensorErrorsMap);
        return errors;
    }, [events, subtensorErrorsMap, runtimeErrors, api]);

    const CopyButton = ({ text, field, label }: { text: string; field: string; label: string }) => (
        <Button
            variant="ghost"
            size="sm"
            onClick={() => copyToClipboard(text, field)}
            className="h-auto shrink-0 p-1 text-xs"
        >
            {copiedField === field ? (
                <FiCheck className="h-3 w-3 text-green-500" />
            ) : (
                <FiCopy className="h-3 w-3" />
            )}
            <span className="sr-only">Copy {label}</span>
        </Button>
    );

    const isSuccess = events.some(e => e.event_name === 'ExtrinsicSuccess');
    const isFailed = events.some(e => e.event_name === 'ExtrinsicFailed');

    return (
        <div className="mx-auto flex h-full max-w-6xl flex-col">
            {/* Header */}
            <div className="flex items-center gap-3 pb-4">
                <h2 className="text-xl font-bold md:text-2xl">
                    Extrinsic {blockInfo.block_number.toLocaleString()}-{extrinsic.extrinsic_index}
                </h2>
                {isSuccess && (
                    <Badge className="border-green-500/30 bg-green-500/10 text-green-400">
                        <FiCheckCircle className="mr-1 h-3 w-3" />
                        Success
                    </Badge>
                )}
                {isFailed && (
                    <Badge className="border-red-500/30 bg-red-500/10 text-red-400">
                        <FiX className="mr-1 h-3 w-3" />
                        Failed
                    </Badge>
                )}
                {unfinalized && (
                    <Badge className="border-yellow-500/30 bg-yellow-500/10 text-yellow-400">
                        <FiClock className="mr-1 h-3 w-3" />
                        Unfinalized
                    </Badge>
                )}
            </div>

            {/* Overview Section */}
            <div className="bg-card mb-6 overflow-hidden rounded-lg border border-gray-800">
                <OverviewRow label="Block">
                    {livePreview ? (
                        // The extrinsics listing is indexer-backed; don't link
                        // to it while showing the live chain preview
                        <span
                            className="font-mono"
                            title="The extrinsics listing is available once the block has been indexed"
                        >
                            {blockInfo.block_number.toLocaleString()}
                        </span>
                    ) : (
                        <Link
                            href={`/block/${blockInfo.block_number}`}
                            className="text-primary font-mono hover:underline"
                        >
                            {blockInfo.block_number.toLocaleString()}
                        </Link>
                    )}
                </OverviewRow>
                <OverviewRow label="Timestamp">
                    <div className="flex items-center gap-3">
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
                        <span>
                            {showUTC
                                ? format(
                                      new Date(
                                          extrinsicDate!.getTime() +
                                              extrinsicDate!.getTimezoneOffset() * 60000
                                      ),
                                      isMobile ? 'MMM d, HH:mm' : 'PPpp'
                                  ) + ' UTC'
                                : format(extrinsicDate!, isMobile ? 'MMM d, HH:mm' : 'PPpp')}
                        </span>
                        <span className="text-muted-foreground text-xs">({timeAgo})</span>
                    </div>
                </OverviewRow>
                <OverviewRow label="Module">
                    <span className="font-mono">{extrinsic.call_module}</span>
                </OverviewRow>
                <OverviewRow label="Function">
                    <span className="font-mono">{extrinsic.call_function}</span>
                </OverviewRow>
                <OverviewRow
                    label="Extrinsic Hash"
                    copyText={extrinsic.extrinsic_hash}
                    copyField="extrinsic_hash"
                    onCopy={copyToClipboard}
                    copiedField={copiedField}
                >
                    <code className="font-mono text-sm break-all">{extrinsic.extrinsic_hash}</code>
                </OverviewRow>
                {extrinsic.address && (
                    <OverviewRow
                        label="Sender"
                        copyText={extrinsic.address}
                        copyField="address"
                        onCopy={copyToClipboard}
                        copiedField={copiedField}
                    >
                        <Link
                            href={`/portfolio/${extrinsic.address}`}
                            className="text-primary inline-flex items-center gap-2 hover:underline"
                        >
                            <Identicon value={extrinsic.address} size={18} />
                            <AddressNameTag address={extrinsic.address} />
                            <code className="font-mono text-sm break-all">{extrinsic.address}</code>
                        </Link>
                    </OverviewRow>
                )}
                {blockInfo.block_hash && (
                    <OverviewRow
                        label="Block Hash"
                        copyText={blockInfo.block_hash}
                        copyField="block_hash"
                        onCopy={copyToClipboard}
                        copiedField={copiedField}
                    >
                        <code className="text-muted-foreground font-mono text-sm break-all">
                            {blockInfo.block_hash}
                        </code>
                    </OverviewRow>
                )}
                {extrinsic.raw_signature && extrinsic.raw_signature !== 'null' && (
                    <OverviewRow
                        label="Signature"
                        copyText={extrinsic.raw_signature}
                        copyField="signature"
                        onCopy={copyToClipboard}
                        copiedField={copiedField}
                        expandable
                    >
                        {extrinsic.raw_signature}
                    </OverviewRow>
                )}
                {extrinsic.call_raw && (
                    <OverviewRow
                        label="Call Data"
                        copyText={extrinsic.call_raw}
                        copyField="call_data"
                        onCopy={copyToClipboard}
                        copiedField={copiedField}
                        expandable
                    >
                        {extrinsic.call_raw}
                    </OverviewRow>
                )}
            </div>

            {/* Call Args Section */}
            <div className="bg-card mb-6 overflow-hidden rounded-lg border border-gray-800">
                <div className="border-border/40 flex items-center gap-2 border-b px-4 py-3">
                    <FiLayers className="h-4 w-4" />
                    <h3 className="text-sm font-semibold">Call Args</h3>
                </div>

                {extrinsic.call_args.length > 0 ? (
                    <CallArgsDisplay callArgs={extrinsic.call_args} />
                ) : (
                    <div className="text-muted-foreground py-6 text-center text-sm">
                        No call args found
                    </div>
                )}
            </div>

            {/* Events Section */}
            <div className="flex-1">
                <div className="bg-card rounded-lg border border-gray-800">
                    <div className="border-border/40 flex items-center gap-2 border-b px-4 py-3">
                        <FiPackage className="h-4 w-4" />
                        <h3 className="text-sm font-semibold">Events ({events.length})</h3>
                        <ClickableInfoTooltip
                            content="Extrinsics are executed synchronously and sequentially. Events are generated as on-chain receipts to document the outcomes."
                            iconSize={14}
                            side="right"
                        />
                    </div>

                    {events.length === 0 ? (
                        <div className="py-8 text-center">
                            <FiPackage className="text-muted-foreground mx-auto mb-2 h-8 w-8" />
                            <div className="text-muted-foreground text-sm">
                                No events found for this extrinsic
                            </div>
                        </div>
                    ) : (
                        <div
                            className="grid gap-4 p-4"
                            style={{
                                gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, 380px), 1fr))`,
                            }}
                        >
                            {events.map((event, index) => (
                                <Card
                                    key={`${event.event_index}-${index}`}
                                    id={
                                        typeof event.event_idx === 'number'
                                            ? `event-${event.event_idx}`
                                            : undefined
                                    }
                                    className={
                                        highlightVisible && event.event_idx === highlightTarget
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
                                            {/* Chain-preview events have no index yet */}
                                            {typeof event.event_idx === 'number' && (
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
                                                    #{event.event_idx}
                                                </button>
                                            )}
                                        </div>
                                    </CardHeader>

                                    <CardContent className="px-3 pt-0 pb-3">
                                        <div className="space-y-2">
                                            {Object.entries(event)
                                                .filter(
                                                    ([key, _]) =>
                                                        ![
                                                            'block',
                                                            'event_idx',
                                                            'event_name',
                                                            'timestamp',
                                                            'extrinsic_idx',
                                                        ].includes(key)
                                                )
                                                .map(([key, value]) => {
                                                    const displayValue = formatEventValue(
                                                        key,
                                                        value
                                                    );
                                                    const originalValue = value?.toString() || '';

                                                    return (
                                                        <div
                                                            key={`${event.event_index}-${key}-${index}`}
                                                            className="flex flex-col gap-1"
                                                        >
                                                            <div className="text-muted-foreground text-xs font-medium">
                                                                {formatFieldName(key)}:
                                                            </div>
                                                            <div className="flex items-start justify-between gap-2">
                                                                <div className="min-w-0 flex-1 text-xs break-words">
                                                                    {typeof displayValue ===
                                                                        'string' &&
                                                                    (displayValue
                                                                        .trim()
                                                                        .startsWith('{') ||
                                                                        displayValue
                                                                            .trim()
                                                                            .startsWith('['))
                                                                        ? (() => {
                                                                              try {
                                                                                  const parsed =
                                                                                      JSON.parse(
                                                                                          displayValue
                                                                                      );
                                                                                  return (
                                                                                      <pre className="break-words whitespace-pre-wrap">
                                                                                          {JSON.stringify(
                                                                                              parsed,
                                                                                              null,
                                                                                              2
                                                                                          )}
                                                                                      </pre>
                                                                                  );
                                                                              } catch {
                                                                                  return displayValue;
                                                                              }
                                                                          })()
                                                                        : displayValue}
                                                                </div>
                                                                {originalValue && (
                                                                    <CopyButton
                                                                        text={
                                                                            typeof displayValue ===
                                                                            'string'
                                                                                ? displayValue
                                                                                : originalValue
                                                                        }
                                                                        field={`${key}-${event.event_index}-${index}`}
                                                                        label={key}
                                                                    />
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                        </div>
                                    </CardContent>
                                </Card>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Error Section - Only show if there are parsed errors */}
            {parsedErrors.length > 0 && (
                <div className="mt-6">
                    <div className="bg-card overflow-hidden rounded-lg border border-red-800">
                        <div className="border-border/40 flex items-center gap-2 border-b border-red-800/50 px-4 py-3">
                            <FiX className="h-4 w-4 text-red-400" />
                            <h3 className="text-sm font-semibold text-red-400">
                                Errors ({parsedErrors.length})
                            </h3>
                        </div>

                        <div className="grid gap-4 p-4 md:grid-cols-2 lg:grid-cols-3">
                            {parsedErrors.map((error, index) => {
                                return (
                                    <Card
                                        key={index}
                                        className="border-red-200/20 bg-gradient-to-br from-red-950/30 to-red-900/20 backdrop-blur-sm"
                                    >
                                        <CardHeader className="px-4 py-3 pb-2">
                                            <div className="flex items-start gap-3">
                                                <div className="min-w-0 flex-1">
                                                    <div className="mb-1 flex items-center gap-2">
                                                        <Badge
                                                            variant="outline"
                                                            className="border-red-400/30 bg-red-500/10 px-2 py-0.5 text-xs font-medium text-red-300"
                                                        >
                                                            {error.eventName}
                                                        </Badge>
                                                        {error.pallet && (
                                                            <Badge
                                                                variant="outline"
                                                                className="border-red-400/30 px-2 py-0.5 text-xs font-medium text-red-300/80"
                                                            >
                                                                {error.pallet}
                                                            </Badge>
                                                        )}
                                                    </div>
                                                    <CardTitle className="text-sm leading-tight font-semibold text-red-200">
                                                        {error.errorInfo?.error ||
                                                            `Pallet ${error.palletIndex} error ${error.errorCode}`}
                                                    </CardTitle>
                                                </div>
                                            </div>
                                        </CardHeader>
                                        <CardContent className="px-4 pt-0 pb-3">
                                            <p className="text-xs leading-relaxed text-red-300/80">
                                                {error.errorInfo
                                                    ? error.errorInfo.description ||
                                                      'No description available'
                                                    : isDecoding
                                                      ? 'Decoding this error…'
                                                      : 'Unknown error - could not be decoded'}
                                            </p>
                                        </CardContent>
                                    </Card>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

// Event name to icon mapping based on semantic meaning
const EVENT_ICON_MAP: Record<string, React.ComponentType<any>> = {
    // Account/Identity Events
    PureCreated: FiPlus,
    NewAccount: FiUserPlus,
    IdentitySet: FiUser,
    ChainIdentitySet: FiLink,
    SubnetIdentitySet: FiGlobe,
    EvmKeyAssociated: FiKey,
    KeyChanged: FiKey,

    // Registration Events
    NeuronRegistered: FiUserPlus,
    RegistrationAllowed: FiUnlock,
    PowRegistrationAllowed: FiCpu,
    RegistrationPerIntervalSet: FiClock,
    RAORecycledForRegistrationSet: FiRefreshCw,
    MaxRegistrationsPerBlockSet: FiSliders,

    // Staking Events
    StakeAdded: FiLogIn,
    StakeRemoved: FiLogOut,
    StakeTransferred: FiShuffle,
    StakeMoved: FiShuffle,
    StakeSwapped: FiShuffle,
    StakeThresholdSet: FiTarget,

    // Beta Basket Events (Root Reborn, spec 441)
    RootClaimed: FiGift,
    RootWeightsSet: FiSliders,
    BasketDeposited: FiTrendingUp,
    BasketStakedIn: FiLogIn,
    BasketClaimed: FiGift,
    BasketHoldingConverted: FiRefreshCw,

    // Validator/Mining Events
    ValidatorEpochLengthSet: FiClock,
    ValidatorExcludeQuantileSet: FiSliders,
    ValidatorBatchSizeSet: FiSettings,
    WeightsSet: FiSliders,
    WeightsCommitted: FiCheck,
    WeightsRevealed: FiEye,
    WeightsMinStake: FiShield,
    WeightsSetRateLimitSet: FiClock,
    WeightsVersionKeySet: FiKey,
    CRV3WeightsRevealed: FiEye,
    CRV3WeightsCommitted: FiCheck,

    // Network Configuration
    NetworkAdded: FiPlus,
    NetworkRemoved: FiMinus,
    NetworkRateLimitSet: FiClock,
    NetworkMinLockCostSet: FiLock,
    NetworkLockCostReductionIntervalSet: FiUnlock,
    DissolveNetworkScheduled: FiTrash2,
    SubnetLimitSet: FiSliders,
    SubnetOwnerHotkeySet: FiKey,

    // Emission/Economics
    EmissionValuesSet: FiDollarSign,
    AlphaBurned: FiZap,
    Burned: FiZap,
    FirstEmissionBlockNumberSet: FiFlag,
    AdjustmentAlphaSet: FiSliders,
    AdjustmentIntervalSet: FiClock,
    TempoSet: FiClock,
    KappaSet: FiSliders,

    // Financial/Transfer Events
    Transfer: FiArrowRight,
    Endowed: FiGift,
    Reserved: FiLock,
    Unreserved: FiUnlock,
    Deposit: FiTrendingUp,
    Withdraw: FiTrendingDown,
    TransactionFeePaid: FiDollarSign,
    FeeRateSet: FiDollarSign,
    DustLost: FiMinus,

    // Hotkey/Coldkey Events
    HotkeySwapped: FiRefreshCw,
    HotkeySwappedOnSubnet: FiRefreshCw,
    ColdkeySwapped: FiRefreshCw,
    ColdkeySwapScheduled: FiClock,
    ColdkeySwapScheduleDurationSet: FiClock,

    // Member/Group Events
    MemberAdded: FiUserPlus,
    MemberRemoved: FiUserMinus,
    MembersSwapped: FiRefreshCw,
    DelegateAdded: FiUserPlus,

    // Difficulty/Mining
    DifficultySet: FiSliders,
    MinDifficultySet: FiSliders,
    MaxDifficultySet: FiSliders,
    MinBurnSet: FiSliders,
    MaxBurnSet: FiSliders,
    BurnSet: FiZap,

    // Rate Limiting
    TxRateLimitSet: FiClock,
    ServingRateLimitSet: FiClock,
    ActivityCutoffSet: FiPause,

    // Weight/Allowance Settings
    MaxWeightLimitSet: FiSliders,
    MinAllowedWeightSet: FiSliders,
    MaxAllowedValidatorsSet: FiSliders,
    MaxAllowedUidsSet: FiSliders,
    ChildKeyTakeSet: FiKey,

    // Immunity/Protection
    ImmunityPeriodSet: FiShield,
    BondsResetOnSet: FiRefreshCw,
    BondsResetToggled: FiToggleLeft,
    BondsMovingAverageSet: FiTrendingUp,
    BondsPenaltySet: FiMinus,

    // Commit/Reveal
    Commitment: FiLock,
    CommitmentRevealed: FiEye,
    TimelockCommitment: FiClock,
    CommitRevealPeriodsSet: FiClock,
    CommitRevealEnabled: FiToggleLeft,
    TimelockedWeightsCommitted: FiLock,
    TimelockedWeightsRevealed: FiEye,

    // Take Events
    TakeDecreased: FiTrendingDown,
    TakeIncreased: FiTrendingUp,

    // Proxy Events
    ProxyAdded: FiUserPlus,
    ProxyRemoved: FiUserMinus,
    ProxyExecuted: FiPlay,

    // Multisig Events
    MultisigApproval: FiCheck,
    MultisigCancelled: FiX,
    MultisigExecuted: FiPlay,
    NewMultisig: FiUserPlus,

    // Execution/Transaction Events
    ExtrinsicSuccess: (props: any) => (
        <FiCheck {...props} className={`text-green-500 ${props.className || ''}`} />
    ),
    ExtrinsicFailed: (props: any) => (
        <FiX {...props} className={`text-red-500 ${props.className || ''}`} />
    ),
    ItemCompleted: FiCheckCircle,
    ItemFailed: FiX,
    BatchCompleted: FiCheckCircle,
    BatchCompletedWithErrors: FiX,
    BatchInterrupted: FiPause,
    Executed: FiPlay,
    Dispatched: FiArrowRight,
    Sudid: FiShield,

    // Governance/Voting
    Proposed: FiFlag,
    Voted: FiCheck,
    Approved: FiCheck,
    Canceled: FiX,
    SenateRequiredStakePercentSet: FiSliders,
    SenateAdjusted: FiSliders,

    // Service/Network
    PrometheusServed: FiServer,
    AxonServed: FiServer,
    Announced: FiFlag,

    // Liquidity Events
    LiquidityAdded: FiTrendingUp,
    LiquidityRemoved: FiTrendingDown,
    LiquidityModified: FiEdit,
    UserLiquidityToggled: FiToggleLeft,

    // Schedule/Time Events
    Scheduled: FiClock,
    SetChildren: FiGitBranch,
    SetChildrenScheduled: FiClock,

    // System Events
    KilledAccount: FiTrash2,
    Closed: FiX,
    Upgraded: FiTrendingUp,
    CodeUpdated: FiEdit,
    Log: FiPenTool,
    Remarked: FiEdit,

    // Toggle Events
    Yuma3EnableToggled: FiToggleLeft,
    TransferToggle: FiToggleLeft,

    // Entry/Exit Events
    Entered: FiArrowRight,
    Exited: FiArrowLeft,

    // Authority Events
    NewAuthorities: FiShield,
    NewPulse: FiActivity,
};

// Helper function to get icon for event name
export function getEventIcon(eventName: string): React.ComponentType<any> {
    return EVENT_ICON_MAP[eventName] || FiActivity; // Default to FiActivity if no mapping found
}

// Helper function to format field names for display
export function formatFieldName(key: string): string {
    // Convert snake_case to Title Case
    return key
        .split('_')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(' ')
        .trim();
}

// Helper function to format event values for display (WITHOUT truncation)
export function formatEventValue(key: string, value: any): string | React.ReactNode {
    if (value === null || value === undefined) {
        return 'N/A';
    }

    const stringValue = value.toString();

    if (typeof value === 'string' && /^5[a-zA-Z0-9]{47}$/.test(value)) {
        // head + tail cover the whole address, so the full value stays visible beside the tag.
        return (
            <AddressDisplay
                address={value}
                variant={key.toLowerCase().includes('hotkey') ? 'hotkey' : 'coldkey'}
                head={48}
                tail={0}
                avatar={14}
                tag="inline"
                textClassName="break-all"
            />
        );
    }

    // Handle JSON strings and long strings
    if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
        // Try to parse as JSON
        try {
            const parsed = JSON.parse(value);
            const pretty = JSON.stringify(parsed, null, 2);
            return pretty;
        } catch {
            // If not valid JSON, fall through to normal string handling
        }
    }

    // Handle boolean values
    if (typeof value === 'boolean') {
        return value ? 'Yes' : 'No';
    }

    if (key.toLowerCase().includes('netuid')) {
        return (
            <Link
                href={`/subnets/${value}`}
                className="text-primary inline-flex items-center gap-1 hover:underline"
            >
                <SubnetLogo netuid={value} className="inline-block h-4 w-4" />
                {value}
            </Link>
        );
    }

    if (
        key.toLowerCase() === 'actual_fee' ||
        key.toLowerCase() === 'free_balance' ||
        key.toLowerCase() === 'fee' ||
        key.toLowerCase().includes('tao') ||
        key.toLowerCase().includes('alpha') ||
        key.toLowerCase() === 'tip' ||
        key.toLowerCase() === 'amount'
    ) {
        if (value == 0) return '0';
        const num = parseFloat(value) / 10 ** 9;
        if (num > 999) {
            return num.toLocaleString();
        }
        // Show up to 9 decimals, but trim trailing zeros (and trailing dot if any)
        return num.toFixed(9).replace(/\.?0+$/, '');
    }

    // Handle large numbers (add commas)
    if (typeof value === 'number' || /^\d+$/.test(stringValue)) {
        const num = typeof value === 'number' ? value : parseInt(stringValue);
        if (num > 999) {
            return num.toLocaleString();
        }
    }

    // Return the full string value (no truncation)
    return stringValue;
}
