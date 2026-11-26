import React from 'react';
import {
    SortArrow,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { FiArrowUp, FiArrowDown } from 'react-icons/fi';
import { TableColumn } from './utils';
import { LoadingOverlay } from './LoadingState';
import { DragScrollWrapper } from '@/components/explorer/ui/DragScrollWrapper';
import { cn } from '@/lib/utils';

interface TransactionTableProps<T> {
    data: T[];
    columns: TableColumn<T>[];
    isLoading?: boolean;
    sortColumn?: string;
    sortDirection?: 'asc' | 'desc';
    onSort?: (column: string) => void;
    keyExtractor: (item: T, index: number) => string;
    maxTaoValue?: number; // For progress bars in TAO column
}

export function TransactionTable<T extends Record<string, any>>({
    data,
    columns,
    isLoading = false,
    sortColumn,
    sortDirection,
    onSort,
    keyExtractor,
    maxTaoValue,
}: TransactionTableProps<T>) {
    const handleSort = (columnKey: string) => {
        if (onSort) {
            onSort(columnKey);
        }
    };

    const renderSortIcon = (columnKey: string) => {
        if (sortColumn !== columnKey) return null;
        return sortDirection === 'asc' ? (
            <FiArrowUp className="h-3 w-3" />
        ) : (
            <FiArrowDown className="h-3 w-3" />
        );
    };

    const renderHeaderCell = (column: TableColumn<T>) => {
        if (column.headerComponent) {
            return column.headerComponent();
        }

        if (column.sortable && onSort) {
            return (
                <Button
                    variant="ghost"
                    onClick={() => handleSort(column.key)}
                    className={cn('flex w-full items-center gap-1', {
                        'justify-start': column.textAlign === 'left',
                        'justify-end': column.textAlign === 'right',
                        'justify-center': column.textAlign === 'center',
                    })}
                >
                    <span className="flex items-center gap-1">
                        {column.label}
                        {/* <span className="inline-flex h-3 w-3 justify-center">
                            {renderSortIcon(column.key)}
                        </span> */}
                        {column.key === sortColumn && sortDirection && (
                            <SortArrow direction={sortDirection} />
                        )}
                    </span>
                </Button>
            );
        }

        return <span className={cn('w-full px-4 py-2')}>{column.label}</span>;
    };

    const renderCellContent = (column: TableColumn<T>, item: T) => {
        const value = item[column.key];

        if (column.format) {
            return column.format(value, item);
        }

        return value;
    };

    return (
        <DragScrollWrapper>
            <LoadingOverlay isVisible={isLoading && data.length > 0} />
            <Table noScrollWrapper>
                <TableHeader>
                    <TableRow>
                        {columns.map(column => (
                            <TableHead
                                key={column.key}
                                className={cn({
                                    'pr-0 text-right': column.textAlign === 'right',
                                    'pl-0 text-left': column.textAlign === 'left',
                                    'text-center': column.textAlign === 'center',
                                })}
                                style={{ width: column.width }}
                            >
                                {renderHeaderCell(column)}
                            </TableHead>
                        ))}
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {data.map((item, index) => (
                        <TableRow key={keyExtractor(item, index)}>
                            {columns.map(column => (
                                <TableCell
                                    key={column.key}
                                    className="overflow-hidden"
                                    style={{
                                        width: column.width,
                                        textAlign: column.textAlign || 'right',
                                    }}
                                >
                                    {renderCellContent(column, item)}
                                </TableCell>
                            ))}
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </DragScrollWrapper>
    );
}
