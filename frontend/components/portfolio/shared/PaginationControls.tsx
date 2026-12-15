import React from 'react';
import { Button } from '@/components/ui/button';
import { FiChevronLeft, FiChevronRight, FiChevronsLeft, FiChevronsRight } from 'react-icons/fi';
import { PaginationInfo } from './utils';

interface PaginationControlsProps {
    pagination: PaginationInfo;
    onPageChange: (page: number) => void;
    isLoading?: boolean;
    label?: string; // e.g., "transactions", "transfers"
}

export function PaginationControls({
    pagination,
    onPageChange,
    isLoading = false,
    label = 'items',
}: PaginationControlsProps) {
    const { currentPage, totalPages, totalItems, indexOfFirstItem, indexOfLastItem } = pagination;

    return (
        <div className="flex items-center justify-between gap-4">
            <div className="text-muted-foreground text-sm">
                <span className="hidden sm:inline">
                    {totalItems === 0
                        ? 'No result found'
                        : `Showing ${indexOfFirstItem}-${indexOfLastItem} of ${totalItems} ${label}`}
                </span>
                <span className="sm:hidden">{totalItems} total</span>
            </div>

            {totalPages > 1 && (
                <div className="flex items-center gap-0.5">
                    {/* First page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(1)}
                        disabled={currentPage === 1 || isLoading}
                        title="First page"
                        className="h-7 w-7 p-0"
                    >
                        <FiChevronsLeft className="size-icon-sm" />
                    </Button>

                    {/* Previous page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(currentPage - 1)}
                        disabled={currentPage === 1 || isLoading}
                        title="Previous page"
                        className="h-7 w-7 p-0"
                    >
                        <FiChevronLeft className="size-icon-sm" />
                    </Button>

                    {/* Page numbers - compact display */}
                    <div className="mx-1 flex items-center gap-0.5">
                        {Array.from({ length: Math.min(3, totalPages) }, (_, i) => {
                            let pageNum;
                            if (totalPages <= 3) {
                                // Show all pages if 3 or fewer
                                pageNum = i + 1;
                            } else if (currentPage <= 2) {
                                // Near the start
                                pageNum = i + 1;
                            } else if (currentPage >= totalPages - 1) {
                                // Near the end
                                pageNum = totalPages - 2 + i;
                            } else {
                                // Middle
                                pageNum = currentPage - 1 + i;
                            }

                            return (
                                <Button
                                    key={i}
                                    variant={currentPage === pageNum ? 'default' : 'outline'}
                                    size="sm"
                                    onClick={() => onPageChange(pageNum)}
                                    disabled={isLoading}
                                    className="h-7 w-7 p-0 text-xs"
                                >
                                    {pageNum}
                                </Button>
                            );
                        })}

                        {/* Show ellipsis and last page if needed */}
                        {totalPages > 3 && currentPage < totalPages - 1 && (
                            <>
                                <span className="text-muted-foreground px-1 text-xs">...</span>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => onPageChange(totalPages)}
                                    disabled={isLoading}
                                    className="h-7 w-7 p-0 text-xs"
                                >
                                    {totalPages}
                                </Button>
                            </>
                        )}
                    </div>

                    {/* Next page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(currentPage + 1)}
                        disabled={currentPage === totalPages || isLoading}
                        title="Next page"
                        className="h-7 w-7 p-0"
                    >
                        <FiChevronRight className="size-icon-sm" />
                    </Button>

                    {/* Last page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(totalPages)}
                        disabled={currentPage === totalPages || isLoading}
                        title="Last page"
                        className="h-7 w-7 p-0"
                    >
                        <FiChevronsRight className="size-icon-sm" />
                    </Button>
                </div>
            )}
        </div>
    );
}
