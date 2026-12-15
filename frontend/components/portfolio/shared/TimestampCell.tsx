'use client';

import { useState } from 'react';
import { FiGlobe } from 'react-icons/fi';
import { MdCalendarToday, MdSchedule } from 'react-icons/md';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { SortArrow } from '@/components/ui/table';
import {
    formatTimestamp,
    formatTimestampIso,
    getTimestampTooltipParts,
    timeDisplayModeTitle,
    type TimeDisplayMode,
} from '@/lib/format-date';

interface TimestampCellProps {
    value: Date | string;
    mode: TimeDisplayMode;
}

export function TimestampCell({ value, mode }: TimestampCellProps) {
    const [copied, setCopied] = useState(false);
    const parts = getTimestampTooltipParts(value);
    const label = formatTimestamp(value, { mode });

    const copyTimestamp = () => {
        const iso = formatTimestampIso(value);
        navigator.clipboard
            .writeText(iso)
            .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
            })
            .catch(err => {
                console.error('Failed to copy timestamp: ', err);
            });
    };

    return (
        <TooltipProvider delayDuration={200}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        onClick={copyTimestamp}
                        className="text-muted-foreground hover:text-foreground cursor-pointer text-right whitespace-nowrap"
                        aria-label={`${label}. Click to copy ISO timestamp`}
                    >
                        {label}
                    </button>
                </TooltipTrigger>
                <TooltipContent side="top" align="end" className="space-y-1">
                    {parts ? (
                        <>
                            <div>{parts.local}</div>
                            <div className="text-muted-foreground">{parts.utc}</div>
                            <div className="text-muted-foreground">
                                {copied ? 'Copied ISO timestamp' : 'Click to copy ISO timestamp'}
                            </div>
                        </>
                    ) : (
                        <div>{copied ? 'Copied!' : 'Click to copy'}</div>
                    )}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

interface TimestampColumnHeaderProps {
    timeMode: TimeDisplayMode;
    onToggleTimeMode: () => void;
    onSort: () => void;
    sortDirection?: 'asc' | 'desc';
    showSortArrow?: boolean;
}

export function TimestampColumnHeader({
    timeMode,
    onToggleTimeMode,
    onSort,
    sortDirection,
    showSortArrow = true,
}: TimestampColumnHeaderProps) {
    return (
        <Button
            variant="ghost"
            onClick={onSort}
            className="flex w-full items-center justify-end gap-1"
        >
            <span className="flex items-center gap-1">
                <span>{timeMode === 'utc' ? 'UTC' : 'Local'}</span>
                <span
                    role="button"
                    tabIndex={0}
                    onClick={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        onToggleTimeMode();
                    }}
                    onKeyDown={event => {
                        if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            event.stopPropagation();
                            onToggleTimeMode();
                        }
                    }}
                    className="hover:bg-muted flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm border border-gray-700 bg-transparent p-0 transition-colors"
                    title={timeDisplayModeTitle(timeMode)}
                >
                    {timeMode === 'relative' ? (
                        <MdSchedule className="size-icon-sm" />
                    ) : timeMode === 'utc' ? (
                        <FiGlobe className="size-icon-sm" />
                    ) : (
                        <MdCalendarToday className="size-icon-sm" />
                    )}
                </span>
                {showSortArrow && sortDirection ? <SortArrow direction={sortDirection} /> : null}
            </span>
        </Button>
    );
}
