import { useCallback, useEffect, useMemo } from 'react';

import { useLocalStorage } from '@/hooks/use-local-storage';
import { arrayMove } from '@dnd-kit/sortable';
import type { DragEndEvent } from '@dnd-kit/core';
import type { SubnetScreenerItem } from '@/types';
import {
    COLUMN_DEFINITIONS,
    MOBILE_WIDTHS,
    type ColumnAndFormat,
    type ColumnOrder,
} from '../utils/constants';
import { wrapFormatter, type ColumnFormatter } from '../utils/formatting';

interface UseColumnManagementParams {
    isMobile: boolean;
    columnFormats: Partial<Record<keyof SubnetScreenerItem, ColumnFormatter>>;
}

interface UseColumnManagementResult {
    columnOrder: ColumnOrder[];
    setColumnOrder: (value: ColumnOrder[]) => void;
    visibleColumns: Set<keyof SubnetScreenerItem>;
    toggleColumnVisibility: (columnKey: keyof SubnetScreenerItem) => void;
    showAllColumns: () => void;
    resetToDefaultColumns: () => void;
    activeColumns: ColumnAndFormat[];
    columnsAndFormat: ColumnAndFormat[];
    handleDragEnd: (event: DragEndEvent) => void;
}

const DEFAULT_VISIBLE_COLUMNS: Array<keyof SubnetScreenerItem> = COLUMN_DEFINITIONS.filter(
    col => col.defaultVisible
).map(col => col.key);

// The 'market_cap_tao' column was split in two. Saved layouts that still hold
// the old key get both new columns in its place.
const LEGACY_MARKET_CAP_COLUMN: keyof SubnetScreenerItem = 'market_cap_tao';
const MARKET_CAP_COLUMNS: Array<keyof SubnetScreenerItem> = [
    'circulating_market_cap_tao',
    'total_market_cap_tao',
];

const COLUMN_ORDER_KEY = 'subnet-column-order-v0';
const VISIBLE_COLUMNS_KEY = 'subnet-columns-v0';

// 'Users Owned' moved from alpha_out to alpha_circ, and 'Alpha Issued' from
// alpha_circ to alpha_issued. The saved keys alone cannot tell an old layout
// from a new one (a drag rewrites the order with the visible columns only, so
// alpha_out is often absent), so a layout version is stored once the rename
// has run. Both keys are renamed in one pass so that the old alpha_circ does
// not become the new one.
const LAYOUT_VERSION_KEY = 'subnet-columns-layout-version-v0';
const ALPHA_RENAME_LAYOUT_VERSION = 1;
const ALPHA_COLUMN_RENAMES: Partial<Record<keyof SubnetScreenerItem, keyof SubnetScreenerItem>> = {
    alpha_out: 'alpha_circ',
    alpha_circ: 'alpha_issued',
};

const VISIBLE_COLUMNS_SERIALIZER = {
    serializer: (value: Set<keyof SubnetScreenerItem>) => JSON.stringify(Array.from(value)),
    deserializer: (value: string) => {
        const parsedValue = JSON.parse(value);
        if (!Array.isArray(parsedValue)) {
            return new Set<keyof SubnetScreenerItem>();
        }
        const keys = parsedValue.filter(
            (item): item is keyof SubnetScreenerItem => typeof item === 'string'
        );
        return new Set<keyof SubnetScreenerItem>(keys);
    },
};

export function useColumnManagement({
    isMobile,
    columnFormats,
}: UseColumnManagementParams): UseColumnManagementResult {
    const [columnOrder, setColumnOrder] = useLocalStorage<ColumnOrder[]>(
        COLUMN_ORDER_KEY,
        COLUMN_DEFINITIONS.map((col, index) => ({
            key: col.key,
            order: index,
        }))
    );
    const [visibleColumns, setVisibleColumns] = useLocalStorage<Set<keyof SubnetScreenerItem>>(
        VISIBLE_COLUMNS_KEY,
        new Set(DEFAULT_VISIBLE_COLUMNS),
        VISIBLE_COLUMNS_SERIALIZER
    );

    const columnsAndFormat = useMemo<ColumnAndFormat[]>(() => {
        const skipWrapFormatter: (keyof SubnetScreenerItem)[] = [
            'sparkline_24h',
            'ema_tao_flow',
            'chain_buys',
        ];
        const withFormats: ColumnAndFormat[] = COLUMN_DEFINITIONS.map(column => ({
            ...column,
            format: skipWrapFormatter.includes(column.key)
                ? columnFormats[column.key]
                : wrapFormatter(columnFormats[column.key], column.emptyLabel, column.zeroIsValue),
        }));

        if (isMobile) {
            return withFormats.map(column => ({
                ...column,
                width: MOBILE_WIDTHS?.[column.key] || column.width,
            }));
        }

        return withFormats;
    }, [columnFormats, isMobile]);

    const activeColumns = useMemo(() => {
        const visibleColumnDefs = columnsAndFormat.filter(column => visibleColumns.has(column.key));
        if (columnOrder.length > 0) {
            return [...visibleColumnDefs].sort((a, b) => {
                const aOrder = columnOrder.find(order => order.key === a.key)?.order || 0;
                const bOrder = columnOrder.find(order => order.key === b.key)?.order || 0;
                return aOrder - bOrder;
            });
        }
        return visibleColumnDefs;
    }, [visibleColumns, columnsAndFormat, columnOrder]);

    const addColumnToEnd = useCallback(
        (columnKey: keyof SubnetScreenerItem) => {
            const newOrder = [...columnOrder, { key: columnKey, order: columnOrder.length }];
            setColumnOrder(newOrder);
        },
        [columnOrder, setColumnOrder]
    );

    const toggleColumnVisibility = useCallback(
        (columnKey: keyof SubnetScreenerItem) => {
            setVisibleColumns(prevVisibleColumns => {
                const nextVisible = new Set(prevVisibleColumns);

                if (nextVisible.has(columnKey)) {
                    nextVisible.delete(columnKey);
                } else {
                    nextVisible.add(columnKey);

                    const columnIndex = columnsAndFormat.findIndex(col => col.key === columnKey);
                    if (columnIndex !== -1) {
                        const visibleColumnIndices = Array.from(nextVisible)
                            .map(key => columnsAndFormat.findIndex(col => col.key === key))
                            .filter(index => index !== -1);
                        const nextColumns = visibleColumnIndices.filter(
                            index => index > columnIndex
                        );

                        if (nextColumns.length > 0) {
                            const nextColumnIndex = Math.min(...nextColumns);
                            const nextColumnKey = columnsAndFormat[nextColumnIndex].key;
                            const nextOrderIndex = columnOrder.findIndex(
                                order => order.key === nextColumnKey
                            );

                            if (nextOrderIndex !== -1) {
                                const newOrder = [...columnOrder];
                                newOrder.splice(nextOrderIndex, 0, {
                                    key: columnKey,
                                    order: nextOrderIndex,
                                });

                                const updatedOrder = newOrder.map((item, index) => ({
                                    key: item.key,
                                    order: index,
                                }));
                                setColumnOrder(updatedOrder);
                            } else {
                                addColumnToEnd(columnKey);
                            }
                        } else {
                            addColumnToEnd(columnKey);
                        }
                    }
                }

                return nextVisible;
            });
        },
        [addColumnToEnd, columnOrder, columnsAndFormat, setColumnOrder, setVisibleColumns]
    );

    const handleDragEnd = useCallback(
        (event: DragEndEvent) => {
            const { active, over } = event;
            if (over && active.id !== over.id) {
                // SN column is locked — cannot be moved or swapped with
                if (active.id === 'netuid' || over.id === 'netuid') return;

                const oldIndex = activeColumns.findIndex(col => col.key === active.id);
                const newIndex = activeColumns.findIndex(col => col.key === over.id);
                if (oldIndex !== -1 && newIndex !== -1) {
                    const newActiveColumns = arrayMove(activeColumns, oldIndex, newIndex);
                    const newColumnOrder = newActiveColumns.map((col, index) => ({
                        key: col.key,
                        order: index,
                    }));
                    setColumnOrder(newColumnOrder);
                }
            }
        },
        [activeColumns, setColumnOrder]
    );

    useEffect(() => {
        const hasSparklineInOrder = columnOrder.some(c => c.key === 'sparkline_24h');
        if (!hasSparklineInOrder && columnOrder.length > 0) {
            const insertAfterIdx = columnOrder.findIndex(c => c.key === 'price_1m_pct_change');
            const insertOrder =
                insertAfterIdx >= 0 ? columnOrder[insertAfterIdx].order + 0.5 : columnOrder.length;
            const newOrder = [
                ...columnOrder,
                { key: 'sparkline_24h' as keyof SubnetScreenerItem, order: insertOrder },
            ]
                .sort((a, b) => a.order - b.order)
                .map((c, i) => ({ ...c, order: i }));
            setColumnOrder(newOrder);
        }

        if (!visibleColumns.has('sparkline_24h')) {
            const newVisible = new Set(visibleColumns);
            newVisible.add('sparkline_24h');
            setVisibleColumns(newVisible);
        }
    }, [columnOrder, setColumnOrder, setVisibleColumns, visibleColumns]);

    useEffect(() => {
        if (columnOrder.some(c => c.key === LEGACY_MARKET_CAP_COLUMN)) {
            const newOrder = columnOrder
                .filter(c => !MARKET_CAP_COLUMNS.includes(c.key))
                .sort((a, b) => a.order - b.order)
                .flatMap(c =>
                    c.key === LEGACY_MARKET_CAP_COLUMN
                        ? MARKET_CAP_COLUMNS.map(key => ({ key, order: c.order }))
                        : [c]
                )
                .map((c, i) => ({ ...c, order: i }));
            setColumnOrder(newOrder);
        }

        if (visibleColumns.has(LEGACY_MARKET_CAP_COLUMN)) {
            const newVisible = new Set(visibleColumns);
            newVisible.delete(LEGACY_MARKET_CAP_COLUMN);
            MARKET_CAP_COLUMNS.forEach(key => newVisible.add(key));
            setVisibleColumns(newVisible);
        }
    }, [columnOrder, setColumnOrder, setVisibleColumns, visibleColumns]);

    useEffect(() => {
        // Only a layout that was saved before the rename is touched: a missing
        // key means the defaults, which already use the new names. Functional
        // updaters read what the other migrations just wrote, so the effects
        // compose in any order.
        try {
            const version = Number(window.localStorage.getItem(LAYOUT_VERSION_KEY) ?? 0);
            if (version >= ALPHA_RENAME_LAYOUT_VERSION) return;

            const rename = (key: keyof SubnetScreenerItem) => ALPHA_COLUMN_RENAMES[key] ?? key;
            if (window.localStorage.getItem(COLUMN_ORDER_KEY) !== null) {
                setColumnOrder(prev => prev.map(c => ({ ...c, key: rename(c.key) })));
            }
            if (window.localStorage.getItem(VISIBLE_COLUMNS_KEY) !== null) {
                setVisibleColumns(prev => new Set(Array.from(prev, rename)));
            }
            window.localStorage.setItem(LAYOUT_VERSION_KEY, String(ALPHA_RENAME_LAYOUT_VERSION));
        } catch (error) {
            console.warn('Error migrating the explorer column layout:', error);
        }
    }, [setColumnOrder, setVisibleColumns]);

    const showAllColumns = useCallback(() => {
        const allKeys = new Set<keyof SubnetScreenerItem>(COLUMN_DEFINITIONS.map(col => col.key));
        setVisibleColumns(allKeys);
    }, [setVisibleColumns]);

    const resetToDefaultColumns = useCallback(() => {
        setVisibleColumns(new Set(DEFAULT_VISIBLE_COLUMNS));
        setColumnOrder(COLUMN_DEFINITIONS.map((col, index) => ({ key: col.key, order: index })));
    }, [setVisibleColumns, setColumnOrder]);

    return {
        columnOrder,
        setColumnOrder,
        visibleColumns,
        toggleColumnVisibility,
        showAllColumns,
        resetToDefaultColumns,
        activeColumns,
        columnsAndFormat,
        handleDragEnd,
    };
}
