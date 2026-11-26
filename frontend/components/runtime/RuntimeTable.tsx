'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { formatTimestamp, timeDisplayModeTitle } from '@/lib/format-date';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { Button } from '@/components/ui/button';
import {
    FiCopy,
    FiCheck,
    FiActivity,
    FiExternalLink,
    FiArrowRight,
    FiLoader,
    FiGlobe,
} from 'react-icons/fi';
import { MdSchedule, MdCalendarToday } from 'react-icons/md';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { RuntimeVersion } from '@/types';
import { fetchRuntimeVersions } from '@/lib/tao-api-service';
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

// Hardcoded colors for frequent contributors
const CONTRIBUTOR_COLORS: Record<string, string> = {
    '0xcacti': 'bg-emerald-900/40 text-emerald-300',
    'ales-otf': 'bg-sky-900/40 text-sky-300',
    camfairchild: 'bg-amber-900/40 text-amber-300',
    gztensor: 'bg-violet-900/40 text-violet-300',
    JohnReedV: 'bg-rose-900/40 text-rose-300',
    juniuszhou: 'bg-cyan-900/40 text-cyan-300',
    l0r1s: 'bg-fuchsia-900/40 text-fuchsia-300',
    liamaharon: 'bg-lime-900/40 text-lime-300',
    'open-junius': 'bg-orange-900/40 text-orange-300',
    sam0x17: 'bg-indigo-900/40 text-indigo-300',
    'shamil-gadelshin': 'bg-teal-900/40 text-teal-300',
    basfroman: 'bg-pink-900/40 text-pink-300',
    'ibraheem-abe': 'bg-blue-900/40 text-blue-300',
    thewhaleking: 'bg-purple-900/40 text-purple-300',
    xavierlyu: 'bg-red-900/40 text-red-300',
    unconst: 'bg-yellow-900/40 text-yellow-300',
};

const DEFAULT_CONTRIBUTOR_COLOR = 'bg-gray-700/50 text-gray-400';

function getContributorColor(username: string): string {
    return CONTRIBUTOR_COLORS[username] || DEFAULT_CONTRIBUTOR_COLOR;
}

export function RuntimeTable() {
    const router = useRouter();
    const [versions, setVersions] = useState<RuntimeVersion[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [copiedField, setCopiedField] = useState<string | null>(null);
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();
    const [navigatingToBlock, setNavigatingToBlock] = useState<number | null>(null);

    const loadVersions = async () => {
        try {
            setIsLoading(true);
            setError(null);

            const result = await fetchRuntimeVersions({
                include_release: true,
            });

            setVersions(result);
        } catch (err) {
            if (err instanceof Error) {
                if (err.message.includes('404') || err.message.includes('not found')) {
                    setError('Runtime versions data not found');
                } else if (
                    err.message.includes('500') ||
                    err.message.includes('Internal Server Error')
                ) {
                    setError('Unable to load runtime versions. Please try again later.');
                } else {
                    setError('Failed to load runtime versions');
                }
            } else {
                setError('Failed to load runtime versions');
            }
        } finally {
            setIsLoading(false);
        }
    };

    // Fetch versions on mount
    useEffect(() => {
        loadVersions();
    }, []);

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
                <LoadingSpinner message="Loading runtime versions..." size="lg" />
            </div>
        );
    }

    // Error state
    if (error || !versions.length) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                        <h3 className="mt-2 text-sm font-semibold">No runtime versions found</h3>
                        <p className="text-muted-foreground mt-1 text-sm">
                            {error || 'No runtime version data could be loaded.'}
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
                            <h2 className="text-2xl font-bold">Runtime Versions</h2>
                        </div>
                        <div className="mt-1 flex items-center gap-4">
                            <p className="text-muted-foreground text-sm">
                                Chain runtime upgrade history
                            </p>
                        </div>
                    </div>
                </div>
            </div>

            {/* Runtime Versions Table */}
            <DragScrollWrapper>
                <Table noScrollWrapper>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-32">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Block</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    The block number where this runtime version was
                                                    activated.
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-24 text-center">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Spec Version</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    The runtime specification version number. Higher
                                                    numbers indicate newer runtime upgrades.
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-40 text-left">
                                <span className="font-bold">Block Hash</span>
                            </TableHead>
                            <TableHead className="w-32 text-left">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Release</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    Link to the GitHub release for this runtime
                                                    version.
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-96 text-left">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="cursor-help">Contributors</span>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom" align="start">
                                            <div className="space-y-2">
                                                <div className="leading-relaxed">
                                                    Number of contributors to this release.
                                                </div>
                                            </div>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </TableHead>
                            <TableHead className="w-40 pr-2 text-right">
                                <Button
                                    variant="ghost"
                                    className="flex h-auto w-full items-center justify-end gap-1 px-2 hover:bg-zinc-800 hover:text-white"
                                    onClick={e => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        toggleTimeDisplayMode();
                                    }}
                                >
                                    <span className="flex items-center gap-1">
                                        <span>Timestamp</span>
                                        <span
                                            role="button"
                                            tabIndex={0}
                                            onClick={e => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                toggleTimeDisplayMode();
                                            }}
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
                        {versions.map((version, index) => (
                            <TableRow key={`${version.block}-${index}`}>
                                <TableCell className="overflow-hidden">
                                    <button
                                        onClick={() => navigateToBlock(version.block)}
                                        className="flex items-center gap-1 transition-colors hover:text-blue-500"
                                    >
                                        {navigatingToBlock === version.block ? (
                                            <FiLoader className="h-3 w-3 animate-spin text-blue-500" />
                                        ) : (
                                            <FiArrowRight className="h-3 w-3" />
                                        )}
                                        <span className="font-mono">
                                            {version.block.toLocaleString()}
                                        </span>
                                    </button>
                                </TableCell>
                                <TableCell className="overflow-hidden text-center">
                                    <span className="rounded bg-blue-500/20 px-2 py-0.5 font-mono text-blue-400">
                                        {version.specVersion}
                                    </span>
                                </TableCell>
                                <TableCell className="overflow-hidden">
                                    <div className="flex items-center gap-1">
                                        <code className="bg-muted/60 rounded px-1 py-0.5 font-mono">
                                            <span className="hidden sm:inline">
                                                {version.block_hash.substring(0, 8)}...
                                                {version.block_hash.substring(
                                                    version.block_hash.length - 6
                                                )}
                                            </span>
                                            <span className="inline sm:hidden">
                                                {version.block_hash.substring(0, 4)}...
                                                {version.block_hash.substring(
                                                    version.block_hash.length - 4
                                                )}
                                            </span>
                                        </code>
                                        <CopyButton
                                            text={version.block_hash}
                                            field={`block-hash-${version.block}`}
                                            label="block hash"
                                        />
                                    </div>
                                </TableCell>
                                <TableCell className="overflow-hidden">
                                    {version.release_url ? (
                                        <a
                                            href={version.release_url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="flex items-center gap-1 text-blue-400 hover:text-blue-300 hover:underline"
                                        >
                                            <FiExternalLink className="h-3 w-3" />
                                            <span>View Release</span>
                                        </a>
                                    ) : (
                                        <span>—</span>
                                    )}
                                </TableCell>
                                <TableCell className="overflow-hidden">
                                    {version.contributors ? (
                                        <div className="flex flex-wrap gap-1">
                                            {version.contributors
                                                .split(',')
                                                .map((contributor, idx) => {
                                                    const username = contributor.trim();
                                                    const colorClass =
                                                        getContributorColor(username);
                                                    return (
                                                        <a
                                                            key={`${version.block}-contributor-${idx}`}
                                                            href={`https://github.com/${username}`}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            className={`inline-flex items-center rounded px-1.5 py-0.5 transition-colors hover:brightness-125 ${colorClass}`}
                                                        >
                                                            @{username}
                                                        </a>
                                                    );
                                                })}
                                        </div>
                                    ) : (
                                        <span className="text-muted-foreground">—</span>
                                    )}
                                </TableCell>
                                <TableCell className="overflow-hidden text-right">
                                    <span className="font-mono">
                                        {formatTimestamp(version.timestamp, {
                                            mode: timeMode,
                                            showSeconds: true,
                                        })}
                                    </span>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </DragScrollWrapper>
        </div>
    );
}
