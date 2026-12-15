'use client';

import React, { Dispatch, FormEvent, SetStateAction, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { FiCalendar, FiLoader, FiExternalLink } from 'react-icons/fi';

interface SubnetTabControlProps {
    activeTab: string;
    isLoading: boolean;
    onSubmit?: (e: FormEvent) => void;
    startDate?: Date;
    setStartDate?: Dispatch<SetStateAction<Date | undefined>>;
    endDate?: Date;
    setEndDate?: Dispatch<SetStateAction<Date | undefined>>;
    timestamp?: Date;
    setTimestamp?: Dispatch<SetStateAction<Date | undefined>>;
    onMetagraphSubmit?: (e: FormEvent) => void;
}

// Custom date formatter to display date as "Mar 3"
const formatDateTimeWithoutYear = (date: Date): string => {
    const day = date.getDate();
    const month = date.toLocaleString('default', { month: 'short' });
    return `${month} ${day}`;
};

export default function SubnetTabControl({
    activeTab,
    isLoading,
    onSubmit,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    timestamp,
    setTimestamp,
    onMetagraphSubmit,
}: SubnetTabControlProps) {
    const [startDateOpen, setStartDateOpen] = useState(false);
    const [endDateOpen, setEndDateOpen] = useState(false);

    if (
        ['orders', 'holders', 'transactions', 'about', 'hyperparams', 'liquidity'].includes(
            activeTab
        )
    ) {
        return <div className="h-[60px] md:mr-4" />;
    }

    if (activeTab === 'metagraph') {
        if (!setTimestamp || !onMetagraphSubmit) return null;

        const handleHourChange = (val: string) => {
            const hour = parseInt(val);
            const newDate = timestamp ? new Date(timestamp) : new Date();
            newDate.setHours(hour, 0, 0, 0);

            const current = new Date();
            if (newDate > current) {
                newDate.setTime(Math.floor(current.getTime() / (3600 * 1000)) * 3600 * 1000);
            }

            setTimestamp(newDate);
        };

        const handleDateSelect = (date: Date | undefined) => {
            if (!date) return;
            const newDate = new Date(date);
            newDate.setHours(timestamp?.getHours() || 0, 0, 0, 0);

            const current = new Date();
            if (newDate > current) {
                newDate.setTime(Math.floor(current.getTime() / (3600 * 1000)) * 3600 * 1000);
            }

            setTimestamp(newDate);
        };

        const hours = Array.from({ length: 24 }, (_, i) => i.toString().padStart(2, '0'));

        return (
            <form onSubmit={onMetagraphSubmit} className="md:mr-4">
                <div className="flex items-end space-x-3">
                    <div className="flex flex-col">
                        <div className="mb-1 flex items-center space-x-1">
                            <label className="text-muted-foreground text-xs">Snapshot</label>
                            <ClickableInfoTooltip
                                content={
                                    <div className="max-w-[400px] text-xs">
                                        <div>
                                            Retrieves the nearest end-of-tempo block for the subnet
                                            before the specified timestamp.
                                        </div>
                                        <div className="mt-2 flex items-center">
                                            <span>Read more about tempo here:</span>
                                            <a
                                                href="https://docs.learnbittensor.org/glossary/#tempo"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="ml-1"
                                            >
                                                <FiExternalLink className="h-4 w-4 text-blue-500" />
                                            </a>
                                        </div>
                                        <div className="mt-2 flex items-center">
                                            <span>Read more about metagraph here:</span>
                                            <a
                                                href="https://docs.learnbittensor.org/subnets/metagraph/"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="ml-1"
                                            >
                                                <FiExternalLink className="h-4 w-4 text-blue-500" />
                                            </a>
                                        </div>
                                    </div>
                                }
                                side="right"
                                iconSize={12}
                            />
                        </div>

                        <Popover>
                            <PopoverTrigger asChild>
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="h-9 justify-start text-left font-normal"
                                >
                                    <FiCalendar className="size-icon-md mr-2" />
                                    {timestamp ? (
                                        `${formatDateTimeWithoutYear(timestamp)} ${timestamp.getHours().toString().padStart(2, '0')}:00`
                                    ) : (
                                        <span>Now</span>
                                    )}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent className="p-0">
                                <Calendar
                                    mode="single"
                                    selected={timestamp}
                                    onSelect={handleDateSelect}
                                    autoFocus
                                    disabled={(date: Date) =>
                                        date > new Date() || date < new Date('2025-02-14')
                                    }
                                />
                                <div className="border-t p-3">
                                    <Select
                                        value={
                                            timestamp
                                                ? timestamp.getHours().toString().padStart(2, '0')
                                                : '00'
                                        }
                                        onValueChange={handleHourChange}
                                    >
                                        <SelectTrigger>
                                            <SelectValue placeholder="Select hour" />
                                        </SelectTrigger>
                                        <SelectContent className="max-h-[200px] overflow-y-auto">
                                            {hours.map(h => (
                                                <SelectItem key={h} value={h}>
                                                    {h}:00
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </PopoverContent>
                        </Popover>
                    </div>
                    <Button type="submit" disabled={isLoading} className="h-9">
                        {isLoading ? (
                            <>
                                <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                Loading
                            </>
                        ) : (
                            'Update'
                        )}
                    </Button>
                </div>
            </form>
        );
    }

    // Range selector for other tabs
    if (!onSubmit || !setStartDate || !setEndDate) return null;

    return (
        <form onSubmit={onSubmit} className="md:mr-4">
            <div className="flex items-end space-x-3">
                <div className="flex flex-col">
                    <label className="text-muted-foreground mb-1 text-xs">Start (UTC)</label>
                    <div className="flex space-x-2">
                        <Popover open={startDateOpen} onOpenChange={setStartDateOpen}>
                            <PopoverTrigger asChild>
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="h-9 w-32 justify-start text-left font-normal"
                                >
                                    <FiCalendar className="size-icon-md mr-2" />
                                    {startDate ? (
                                        formatDateTimeWithoutYear(startDate)
                                    ) : (
                                        <span>Pick a date</span>
                                    )}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent className="w-auto p-0">
                                <Calendar
                                    mode="single"
                                    selected={startDate}
                                    onSelect={date => {
                                        setStartDate?.(date);
                                        setStartDateOpen(false);
                                    }}
                                    autoFocus
                                    disabled={(date: Date) =>
                                        date < new Date('2025-02-13') || date > new Date()
                                    }
                                />
                            </PopoverContent>
                        </Popover>
                    </div>
                </div>
                <div className="flex flex-col">
                    <label className="text-muted-foreground mb-1 text-xs">End (UTC)</label>
                    <div className="flex space-x-2">
                        <Popover open={endDateOpen} onOpenChange={setEndDateOpen}>
                            <PopoverTrigger asChild>
                                <Button
                                    type="button"
                                    variant="outline"
                                    className={cn(
                                        'h-9 w-32 justify-start text-left font-normal',
                                        !endDate && 'text-muted-foreground'
                                    )}
                                >
                                    <FiCalendar className="size-icon-md mr-2" />
                                    {endDate ? (
                                        formatDateTimeWithoutYear(endDate)
                                    ) : (
                                        <span>Now</span>
                                    )}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent className="w-auto p-0">
                                <Calendar
                                    mode="single"
                                    selected={endDate}
                                    onSelect={date => {
                                        setEndDate?.(date);
                                        setEndDateOpen(false);
                                    }}
                                    autoFocus
                                    disabled={(date: Date) => {
                                        const isStartDateDefined = startDate !== undefined;
                                        return (
                                            date < new Date('2025-02-13') ||
                                            date > new Date() ||
                                            (isStartDateDefined && date < startDate)
                                        );
                                    }}
                                />
                            </PopoverContent>
                        </Popover>
                        {endDate && (
                            <Button
                                type="button"
                                variant="ghost"
                                className="h-9 px-2"
                                onClick={() => setEndDate(undefined)}
                            >
                                ×
                            </Button>
                        )}
                    </div>
                </div>
                <Button type="submit" disabled={isLoading} className="h-9">
                    {isLoading ? (
                        <>
                            <FiLoader className="size-icon-md mr-2 animate-spin" />
                            Loading
                        </>
                    ) : (
                        'Update'
                    )}
                </Button>
            </div>
        </form>
    );
}
