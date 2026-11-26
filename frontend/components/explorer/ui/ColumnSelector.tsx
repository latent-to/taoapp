import { FiColumns, FiEye } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ColumnAndFormat } from '../utils/constants';
import type { SubnetScreenerItem } from '@/types';

interface ColumnSelectorProps {
    columns: ColumnAndFormat[];
    visibleColumns: Set<keyof SubnetScreenerItem>;
    onToggle: (columnKey: keyof SubnetScreenerItem) => void;
    onShowAll?: () => void;
    onResetToDefault?: () => void;
    /** Compact mode for mobile (icon only) */
    compact?: boolean;
}

/**
 * Column visibility selector dropdown.
 *
 * Replaces duplicated column selector code in Explorer.tsx (mobile and desktop).
 * Benefits:
 * - Single source of truth for column visibility controls
 * - Consistent behavior across mobile and desktop
 * - Reusable component
 */
export function ColumnSelector({
    columns,
    visibleColumns,
    onToggle,
    onShowAll,
    onResetToDefault,
    compact = false,
}: ColumnSelectorProps) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                {compact ? (
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-7 w-7 border-gray-700 bg-[rgb(28,28,28)]/20 p-0"
                    >
                        <FiColumns className="h-3.5 w-3.5" />
                    </Button>
                ) : (
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-8 border-gray-700 bg-[rgb(28,28,28)]/20"
                    >
                        <FiEye className="mr-2 h-4 w-4" />
                        Columns
                    </Button>
                )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="border-gray-700 bg-gray-900">
                {(onShowAll || onResetToDefault) && (
                    <>
                        {onShowAll && (
                            <DropdownMenuItem
                                onSelect={() => onShowAll()}
                                className="cursor-pointer text-xs hover:bg-gray-800"
                            >
                                Show All
                            </DropdownMenuItem>
                        )}
                        {onResetToDefault && (
                            <DropdownMenuItem
                                onSelect={() => onResetToDefault()}
                                className="cursor-pointer text-xs hover:bg-gray-800"
                            >
                                Reset to Default
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator className="bg-gray-700" />
                    </>
                )}
                {columns.map(column => (
                    <DropdownMenuCheckboxItem
                        key={column.key as string}
                        className="cursor-pointer hover:bg-gray-800"
                        checked={visibleColumns.has(column.key)}
                        onCheckedChange={() => onToggle(column.key)}
                        onSelect={e => {
                            e.preventDefault();
                        }}
                    >
                        {column.label}
                    </DropdownMenuCheckboxItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
