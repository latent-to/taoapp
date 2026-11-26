import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { FiArrowUp, FiArrowDown, FiMove } from 'react-icons/fi';
import { TableHead } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import type { Column } from '../utils/constants';
import type { SubnetScreenerItem } from '@/types';

interface SortableColumnHeaderProps {
    column: Column;
    onSort: (column: keyof SubnetScreenerItem) => void;
    sortColumn: keyof SubnetScreenerItem;
    sortDirection: 'asc' | 'desc';
}

/**
 * Sortable column header component with drag-and-drop support.
 * Used in the Explorer table to allow column reordering.
 */
export function SortableColumnHeader({
    column,
    onSort,
    sortColumn,
    sortDirection,
}: SortableColumnHeaderProps) {
    const isLocked = column.key === 'netuid';
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: column.key as string,
        disabled: isLocked,
    });

    const dndStyle = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        cursor: isLocked ? 'default' : 'move',
    };

    const stickyZIndex = column.style?.zIndex || 1;
    const finalZIndex = isDragging ? 1000 : stickyZIndex;

    return (
        <TableHead
            key={column.key as string}
            className={`p-2 pr-3 pl-3 text-right text-xs font-bold whitespace-nowrap`}
            style={{
                width: column.width || '100px',
                minWidth: column.width || '100px',
                maxWidth: column.width || '100px',
                ...(column.style || {}),
                ...dndStyle,
                zIndex: finalZIndex,
            }}
            ref={setNodeRef}
            {...attributes}
        >
            <TooltipProvider delayDuration={0}>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <div
                            className={`flex items-center gap-1 ${column.key === 'subnet_name' ? 'justify-start' : 'justify-end'}`}
                        >
                            <Button
                                variant="ghost"
                                onClick={() => onSort(column.key)}
                                className="flex h-6 items-center gap-1 px-1 text-xs"
                            >
                                <span className="flex items-center gap-1">
                                    {column.label}
                                    {sortColumn === column.key &&
                                        (sortDirection === 'asc' ? (
                                            <FiArrowUp className="h-3 w-3" />
                                        ) : (
                                            <FiArrowDown className="h-3 w-3" />
                                        ))}
                                </span>
                            </Button>
                            {!isLocked && (
                                <div
                                    {...listeners}
                                    data-dnd-kit-drag-handle
                                    className="hidden cursor-grab p-0 active:cursor-grabbing md:block"
                                >
                                    <FiMove className="h-3 w-3 text-gray-500 hover:text-white" />
                                </div>
                            )}
                        </div>
                    </TooltipTrigger>
                    {column.tooltip && (
                        <TooltipContent className="max-w-[400px]">{column.tooltip}</TooltipContent>
                    )}
                </Tooltip>
            </TooltipProvider>
        </TableHead>
    );
}
