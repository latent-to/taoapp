import React from 'react';
import { PaginationControls } from './PaginationControls';
import { PaginationInfo } from './utils';

interface FilterAndPaginationControlsProps {
    pagination: PaginationInfo;
    onPageChange: (page: number) => void;
    isLoading: boolean;
    label: string;
    filterSlot?: React.ReactNode;
    clickableInfoTooltip?: React.ReactNode;
}

export function FilterAndPaginationControls({
    pagination,
    onPageChange,
    isLoading,
    label,
    filterSlot,
    clickableInfoTooltip,
}: FilterAndPaginationControlsProps) {
    return (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="flex items-center gap-2">
                <PaginationControls
                    pagination={pagination}
                    onPageChange={onPageChange}
                    isLoading={isLoading}
                    label={label}
                />
                {clickableInfoTooltip}
            </div>

            {/* Filter slot - full width on mobile, right-aligned on desktop */}
            {filterSlot && (
                <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
                    {filterSlot}
                </div>
            )}
        </div>
    );
}
