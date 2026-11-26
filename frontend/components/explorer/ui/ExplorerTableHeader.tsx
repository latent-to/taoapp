import { TableRow, TableHead } from '@/components/ui/table';
import { SortableColumnHeader } from './SortableColumnHeader';
import type { ColumnAndFormat } from '../utils/constants';
import type { SubnetScreenerItem } from '@/types';

interface ExplorerTableHeaderProps {
    activeColumns: ColumnAndFormat[];
    sortColumn: keyof SubnetScreenerItem;
    sortDirection: 'asc' | 'desc';
    onSort: (column: keyof SubnetScreenerItem) => void;
}

/**
 * Table header component with drag-and-drop column reordering.
 *
 * Replaces renderDraggableColumnHeaders function in Explorer.tsx.
 * Benefits:
 * - Encapsulated header logic
 * - Reusable across different table views (All Subnets, Watchlist)
 * - Easier to test and maintain
 */
export function ExplorerTableHeader({
    activeColumns,
    sortColumn,
    sortDirection,
    onSort,
}: ExplorerTableHeaderProps) {
    return (
        <TableRow className="h-8 hover:bg-[rgb(28,28,28)]/30">
            {/* Star column header - not draggable */}
            <TableHead
                className="sticky left-0 z-10 w-10 max-w-10 min-w-10 p-2 pr-3 pl-3"
                style={{ backgroundColor: 'rgb(28,28,28)' }}
            >
                <span className="sr-only">Watchlist</span>
            </TableHead>

            {/* Draggable column headers */}
            {activeColumns.map(column => {
                // Sticky positioning for SN column
                const isSnColumn = column.key === 'netuid';
                const stickyStyles = isSnColumn
                    ? {
                          position: 'sticky' as const,
                          left: '40px',
                          zIndex: 10,
                          backgroundColor: 'rgb(28,28,28)',
                          borderRight: '1px solid rgba(255, 255, 255, 0.1)',
                      }
                    : {};

                const enhancedColumn = {
                    ...column,
                    style: stickyStyles,
                };

                return (
                    <SortableColumnHeader
                        key={column.key as string}
                        column={enhancedColumn}
                        onSort={onSort}
                        sortColumn={sortColumn}
                        sortDirection={sortDirection}
                    />
                );
            })}
        </TableRow>
    );
}
