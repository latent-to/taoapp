import { memo } from 'react';
import { Table, TableBody, TableHeader } from '@/components/ui/table';
import { FiStar } from 'react-icons/fi';
import {
    closestCenter,
    DndContext,
    type DragEndEvent,
    type SensorDescriptor,
    type SensorOptions,
} from '@dnd-kit/core';
import { horizontalListSortingStrategy, SortableContext } from '@dnd-kit/sortable';
import { ExplorerTableHeader } from './ExplorerTableHeader';
import { ExplorerTableRow } from './ExplorerTableRow';
import type { SubnetScreenerItem } from '@/types';
import type { ColumnAndFormat } from '../utils/constants';

interface ExplorerTableContentProps {
    data: SubnetScreenerItem[];
    activeColumns: ColumnAndFormat[];
    sortColumn: keyof SubnetScreenerItem;
    sortDirection: 'asc' | 'desc';
    onSort: (column: keyof SubnetScreenerItem) => void;
    watchlist: Set<number>;
    toggleWatchlist: (netuid: number) => void;
    onDragEnd: (event: DragEndEvent) => void;
    sensors: SensorDescriptor<SensorOptions>[];
    minWidth?: string;
    emptyMessage?: React.ReactNode;
}

/**
 * Unified table content component for Explorer.
 *
 * Extracted to eliminate duplication between "all" and "watchlist" tabs.
 * Both tabs use identical table structure with different data sources.
 *
 * Performance optimizations:
 * - Wrapped in React.memo to prevent unnecessary re-renders
 * - ExplorerTableRow is React.memo'd — only rows with changed data re-render
 * - Receives sensors from parent to avoid duplicate sensor creation
 */
function ExplorerTableContentInner({
    data,
    activeColumns,
    sortColumn,
    sortDirection,
    onSort,
    watchlist,
    toggleWatchlist,
    onDragEnd,
    sensors,
    minWidth = '1000px',
    emptyMessage,
}: ExplorerTableContentProps) {
    // Show empty state if no data and emptyMessage provided
    if (data.length === 0 && emptyMessage) {
        return <div className="text-muted-foreground p-8 text-center">{emptyMessage}</div>;
    }

    return (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext
                items={activeColumns.map(col => col.key as string)}
                strategy={horizontalListSortingStrategy}
            >
                <Table
                    className="w-full table-fixed text-xs sm:text-sm"
                    style={{ minWidth }}
                    noScrollWrapper
                >
                    <TableHeader className="bg-[rgb(28,28,28)]/20">
                        <ExplorerTableHeader
                            activeColumns={activeColumns}
                            sortColumn={sortColumn}
                            sortDirection={sortDirection}
                            onSort={onSort}
                        />
                    </TableHeader>
                    <TableBody>
                        {data.map(item => (
                            <ExplorerTableRow
                                key={item.netuid}
                                item={item}
                                activeColumns={activeColumns}
                                watchlist={watchlist}
                                toggleWatchlist={toggleWatchlist}
                            />
                        ))}
                    </TableBody>
                </Table>
            </SortableContext>
        </DndContext>
    );
}

// Memoize to prevent unnecessary re-renders when parent state changes
export const ExplorerTableContent = memo(ExplorerTableContentInner);

/**
 * Empty watchlist message component.
 */
export function EmptyWatchlistMessage() {
    return (
        <>
            <FiStar className="size-icon-2xl text-muted-foreground mx-auto mb-2" />
            <p>Your watchlist is empty</p>
            <p className="mt-1 text-sm">
                Click the star icon next to any subnet to add it to your watchlist
            </p>
        </>
    );
}
