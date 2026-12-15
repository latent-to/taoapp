'use client';

import { useState, useEffect } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { FiSearch, FiX, FiCalendar } from 'react-icons/fi';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';

interface NetworkSearchFormProps {
    coldkey: string;
    onColdkeyChange: (value: string) => void;
    startDate: Date;
    onStartDateChange: (date?: Date) => void;
    endDate: Date;
    onEndDateChange: (date?: Date) => void;
    onSubmit: (e: React.FormEvent) => void;
    isLoading?: boolean;
}

export function NetworkSearchForm({
    coldkey,
    onColdkeyChange,
    startDate,
    onStartDateChange,
    endDate,
    onEndDateChange,
    onSubmit,
    isLoading = false,
}: NetworkSearchFormProps) {
    const isValidColdkey = /^5[a-zA-Z0-9]{47}$/.test(coldkey);
    const [startDateOpen, setStartDateOpen] = useState(false);
    const [endDateOpen, setEndDateOpen] = useState(false);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (isValidColdkey && !isLoading) {
            onSubmit(e);
        }
    };

    return (
        <form onSubmit={handleSubmit} className="w-full">
            <div className="space-y-2">
                <div className="flex flex-col gap-2 md:flex-row md:items-end">
                    {/* Coldkey Input - full width on mobile, flexible on desktop */}
                    <div className="flex-1 space-y-1 md:min-w-0">
                        <Label htmlFor="coldkey" className="text-muted-foreground text-xs">
                            Coldkey
                        </Label>
                        <Input
                            id="coldkey"
                            placeholder="Enter 48-character address"
                            value={coldkey}
                            onChange={e => onColdkeyChange(e.target.value)}
                            maxLength={48}
                            className={cn(
                                'h-8 font-mono text-sm',
                                coldkey && !isValidColdkey && 'border-destructive'
                            )}
                        />
                    </div>

                    {/* Date pickers and search button - separate row on mobile, same row on desktop */}
                    <div className="flex gap-2">
                        {/* Start Date */}
                        <div className="w-32 space-y-1">
                            <label className="text-muted-foreground block text-xs">
                                Start Date
                            </label>
                            <Popover open={startDateOpen} onOpenChange={setStartDateOpen}>
                                <PopoverTrigger asChild>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        className="h-8 w-full justify-start text-left font-normal"
                                    >
                                        <FiCalendar className="size-icon-md mr-1" />
                                        <span className="text-xs">
                                            {format(startDate, 'MMM dd')}
                                        </span>
                                    </Button>
                                </PopoverTrigger>
                                <PopoverContent className="w-auto p-0">
                                    <Calendar
                                        mode="single"
                                        selected={startDate}
                                        onSelect={date => {
                                            onStartDateChange(date);
                                            setStartDateOpen(false);
                                        }}
                                        autoFocus
                                        disabled={(date: Date) =>
                                            date > new Date() ||
                                            date > endDate ||
                                            date < new Date('2023-01-01')
                                        }
                                    />
                                </PopoverContent>
                            </Popover>
                        </div>

                        {/* End Date */}
                        <div className="w-32 space-y-1">
                            <label className="text-muted-foreground block text-xs">End Date</label>
                            <Popover open={endDateOpen} onOpenChange={setEndDateOpen}>
                                <PopoverTrigger asChild>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        className="h-8 w-full justify-start text-left font-normal"
                                    >
                                        <FiCalendar className="size-icon-md mr-1" />
                                        <span className="text-xs">{format(endDate, 'MMM dd')}</span>
                                    </Button>
                                </PopoverTrigger>
                                <PopoverContent className="w-auto p-0">
                                    <Calendar
                                        mode="single"
                                        selected={endDate}
                                        onSelect={date => {
                                            onEndDateChange(date);
                                            setEndDateOpen(false);
                                        }}
                                        autoFocus
                                        disabled={(date: Date) =>
                                            date > new Date() || date < startDate
                                        }
                                    />
                                </PopoverContent>
                            </Popover>
                        </div>

                        {/* Search Button - always after date pickers */}
                        <div className="space-y-1">
                            <div className="h-4 text-xs"></div>
                            <Button
                                type="submit"
                                disabled={!isValidColdkey || isLoading}
                                className="h-8 px-4"
                                size="sm"
                            >
                                <FiSearch className="size-icon-md mr-1" />
                                {isLoading ? 'Loading' : 'Search'}
                            </Button>
                        </div>
                    </div>
                </div>

                {/* Error Message */}
                {coldkey && !isValidColdkey && (
                    <p className="text-destructive text-xs">Please enter a valid coldkey.</p>
                )}
            </div>
        </form>
    );
}
