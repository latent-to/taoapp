import React from 'react';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { FiArrowLeft, FiArrowRight, FiFilter } from 'react-icons/fi';

interface DirectionFilterProps {
    selectedDirection: 'all' | 'in' | 'out';
    onDirectionChange: (direction: 'all' | 'in' | 'out') => void;
}

export function DirectionFilter({ selectedDirection, onDirectionChange }: DirectionFilterProps) {
    return (
        <Select
            value={selectedDirection}
            onValueChange={value => onDirectionChange(value as 'all' | 'in' | 'out')}
        >
            <SelectTrigger className="h-8 w-[120px]">
                <SelectValue placeholder="Filter by direction" />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value="all">
                    <span className="flex items-center gap-2">
                        <FiFilter className="size-icon-md" />
                        All
                    </span>
                </SelectItem>
                <SelectItem value="in">
                    <span className="flex items-center gap-2">
                        <FiArrowRight className="h-3 w-3 text-emerald-400" /> In
                    </span>
                </SelectItem>
                <SelectItem value="out">
                    <span className="flex items-center gap-2">
                        <FiArrowRight className="h-3 w-3 text-rose-400" /> Out
                    </span>
                </SelectItem>
            </SelectContent>
        </Select>
    );
}
