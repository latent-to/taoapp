'use client';

import { Button } from '@/components/ui/button';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { FiChevronLeft, FiChevronRight, FiChevronsLeft, FiChevronsRight } from 'react-icons/fi';

interface PaginationWithPageSizeProps {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    pageSize: number;
    pageSizeOptions?: number[];
    onPageChange: (page: number) => void;
    onPageSizeChange: (size: number) => void;
    label?: string;
    isLoading?: boolean;
}

const DEFAULT_PAGE_SIZE_OPTIONS = [25, 50, 100];

export function PaginationWithPageSize({
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
    onPageChange,
    onPageSizeChange,
    label = 'items',
    isLoading = false,
}: PaginationWithPageSizeProps) {
    const startIndex = (currentPage - 1) * pageSize + 1;
    const endIndex = Math.min(currentPage * pageSize, totalItems);

    const handlePageSizeChange = (value: string) => {
        onPageSizeChange(Number(value));
    };

    // Generate page numbers to display
    const getPageNumbers = () => {
        const pages: (number | 'ellipsis')[] = [];
        const maxVisiblePages = 5;

        if (totalPages <= maxVisiblePages) {
            // Show all pages if total is small
            for (let i = 1; i <= totalPages; i++) {
                pages.push(i);
            }
        } else if (currentPage <= 3) {
            // Near the start: show first maxVisiblePages pages
            for (let i = 1; i <= maxVisiblePages; i++) {
                pages.push(i);
            }
            // Only add ellipsis if there's a gap (more than 1 page hidden)
            if (totalPages > maxVisiblePages + 1) {
                pages.push('ellipsis');
            }
            pages.push(totalPages);
        } else if (currentPage >= totalPages - 2) {
            // Near the end: show last maxVisiblePages pages
            pages.push(1);
            const startPage = totalPages - maxVisiblePages + 1;
            // Only add ellipsis if there's a gap (startPage > 2)
            if (startPage > 2) {
                pages.push('ellipsis');
            }
            for (let i = startPage; i <= totalPages; i++) {
                pages.push(i);
            }
        } else {
            // Middle: show first page, current ± 1, last page
            pages.push(1);
            // Only add ellipsis if there's a gap
            if (currentPage - 1 > 2) {
                pages.push('ellipsis');
            }
            for (let i = currentPage - 1; i <= currentPage + 1; i++) {
                pages.push(i);
            }
            // Only add ellipsis if there's a gap
            if (currentPage + 1 < totalPages - 1) {
                pages.push('ellipsis');
            }
            pages.push(totalPages);
        }

        return pages;
    };

    return (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            {/* Left side: Showing count + page size selector */}
            <div className="flex items-center gap-3">
                <div className="text-muted-foreground text-sm">
                    {totalItems === 0 ? (
                        'No results found'
                    ) : (
                        <>
                            <span className="hidden sm:inline">
                                Showing {startIndex.toLocaleString()}-{endIndex.toLocaleString()} of{' '}
                                {totalItems.toLocaleString()} {label}
                            </span>
                            <span className="sm:hidden">{totalItems.toLocaleString()} total</span>
                        </>
                    )}
                </div>

                {/* Page size selector */}
                <div className="flex items-center gap-2">
                    <Select
                        value={pageSize.toString()}
                        onValueChange={handlePageSizeChange}
                        disabled={isLoading}
                    >
                        <SelectTrigger className="h-8 w-[70px] text-xs">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {pageSizeOptions.map(size => (
                                <SelectItem key={size} value={size.toString()} className="text-xs">
                                    {size}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <span className="text-muted-foreground hidden text-xs sm:inline">per page</span>
                </div>
            </div>

            {/* Right side: Pagination controls */}
            {totalPages > 1 && (
                <div className="flex items-center gap-1">
                    {/* First page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(1)}
                        disabled={currentPage === 1 || isLoading}
                        title="First page"
                        className="h-8 w-8 p-0"
                    >
                        <FiChevronsLeft className="size-icon-md" />
                    </Button>

                    {/* Previous page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(currentPage - 1)}
                        disabled={currentPage === 1 || isLoading}
                        title="Previous page"
                        className="h-8 w-8 p-0"
                    >
                        <FiChevronLeft className="size-icon-md" />
                    </Button>

                    {/* Page numbers */}
                    <div className="flex items-center gap-1">
                        {getPageNumbers().map((page, index) =>
                            page === 'ellipsis' ? (
                                <span
                                    key={`ellipsis-${index}`}
                                    className="text-muted-foreground px-1 text-xs"
                                >
                                    ...
                                </span>
                            ) : (
                                <Button
                                    key={page}
                                    variant={currentPage === page ? 'default' : 'outline'}
                                    size="sm"
                                    onClick={() => onPageChange(page)}
                                    disabled={isLoading}
                                    className="h-8 w-8 p-0"
                                >
                                    {page}
                                </Button>
                            )
                        )}
                    </div>

                    {/* Next page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(currentPage + 1)}
                        disabled={currentPage === totalPages || isLoading}
                        title="Next page"
                        className="h-8 w-8 p-0"
                    >
                        <FiChevronRight className="size-icon-md" />
                    </Button>

                    {/* Last page */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPageChange(totalPages)}
                        disabled={currentPage === totalPages || isLoading}
                        title="Last page"
                        className="h-8 w-8 p-0"
                    >
                        <FiChevronsRight className="size-icon-md" />
                    </Button>
                </div>
            )}
        </div>
    );
}
