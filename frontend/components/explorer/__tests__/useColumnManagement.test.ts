import { createElement } from 'react';
import { render, renderHook, act, screen } from '@testing-library/react';
import { describe, expect, it, beforeEach } from 'vitest';
import type { DragEndEvent } from '@dnd-kit/core';

import type { SubnetScreenerItem } from '@/types';
import type { ColumnFormatter } from '../utils/formatting';
import { useColumnManagement } from '../hooks/useColumnManagement';

const columnFormats: Partial<Record<keyof SubnetScreenerItem, ColumnFormatter>> = {};

/** Helper to create a minimal DragEndEvent for testing handleDragEnd */
function dragEvent(activeId: string, overId: string): DragEndEvent {
    return {
        active: {
            id: activeId,
            data: { current: undefined },
            rect: { current: { initial: null, translated: null } },
        },
        over: { id: overId, data: { current: undefined }, rect: null as any, disabled: false },
        collisions: null,
        delta: { x: 0, y: 0 },
        activatorEvent: new Event('pointer'),
    } as unknown as DragEndEvent;
}

describe('useColumnManagement', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('defaults the visible set to the columns marked defaultVisible', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const expected = new Set<keyof SubnetScreenerItem>([
            'netuid',
            'subnet_name',
            'price',
            'price_1h_pct_change',
            'price_1d_pct_change',
            'price_7d_pct_change',
            'price_1m_pct_change',
            'sparkline_24h',
            'circulating_market_cap_tao',
            'total_market_cap_tao',
            'fdv_tao',
            'emission_pct',
            'tao_in',
            'adr',
            'total_volume_tao_1d',
            'total_volume_pct_change',
            'root_prop',
        ]);
        expect(result.current.visibleColumns).toEqual(expected);

        act(() => {
            result.current.showAllColumns();
        });
        act(() => {
            result.current.resetToDefaultColumns();
        });

        expect(result.current.visibleColumns).toEqual(expected);
    });

    it('returns active columns based on visibility and order', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const keys = result.current.activeColumns.map(column => column.key);
        expect(keys.length).toBeGreaterThan(0);
        expect(keys).toContain('netuid');
        expect(keys).toContain('subnet_name');
    });

    it('toggles column visibility and updates visible set', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        act(() => {
            result.current.toggleColumnVisibility('alpha_in');
        });

        expect(result.current.visibleColumns.has('alpha_in')).toBe(true);
    });

    it('handleDragEnd reorders columns', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const keysBefore = result.current.activeColumns.map(c => c.key);
        const col0 = keysBefore[0]; // netuid — locked, skip it
        const col1 = keysBefore[1];
        const col2 = keysBefore[2];

        act(() => {
            result.current.handleDragEnd(dragEvent(col2 as string, col1 as string));
        });

        const keysAfter = result.current.activeColumns.map(c => c.key);
        expect(keysAfter.indexOf(col2)).toBe(keysBefore.indexOf(col1));
        expect(keysAfter.indexOf(col1)).toBe(keysBefore.indexOf(col2));
        // netuid unchanged
        expect(keysAfter[0]).toBe('netuid');
    });

    it('handleDragEnd blocks dragging FROM netuid (SN column)', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const keysBefore = [...result.current.activeColumns.map(c => c.key)];

        act(() => {
            result.current.handleDragEnd(dragEvent('netuid', keysBefore[1] as string));
        });

        const keysAfter = result.current.activeColumns.map(c => c.key);
        expect(keysAfter).toEqual(keysBefore);
    });

    it('handleDragEnd blocks dragging ONTO netuid (SN column)', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const keysBefore = [...result.current.activeColumns.map(c => c.key)];

        act(() => {
            result.current.handleDragEnd(dragEvent(keysBefore[1] as string, 'netuid'));
        });

        const keysAfter = result.current.activeColumns.map(c => c.key);
        expect(keysAfter).toEqual(keysBefore);
    });

    it('showAllColumns makes all columns visible', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const initialCount = result.current.visibleColumns.size;

        act(() => {
            result.current.showAllColumns();
        });

        expect(result.current.visibleColumns.size).toBeGreaterThanOrEqual(initialCount);
        expect(result.current.visibleColumns.has('alpha_in')).toBe(true);
        expect(result.current.visibleColumns.has('gini_coeff_top_100')).toBe(true);
    });

    it('resetToDefaultColumns restores default visibility and order', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const defaultKeys = [...result.current.activeColumns.map(c => c.key)];

        // Mutate: show all + reorder
        act(() => {
            result.current.showAllColumns();
        });
        act(() => {
            const keys = result.current.activeColumns.map(c => c.key);
            if (keys.length > 3) {
                result.current.handleDragEnd(dragEvent(keys[2] as string, keys[3] as string));
            }
        });

        // Reset
        act(() => {
            result.current.resetToDefaultColumns();
        });

        const keysAfterReset = result.current.activeColumns.map(c => c.key);
        expect(keysAfterReset).toEqual(defaultKeys);
    });

    it('replaces a saved market_cap_tao column with the circulating and total columns', () => {
        const savedKeys = ['netuid', 'price', 'sparkline_24h', 'market_cap_tao', 'fdv_tao'];
        localStorage.setItem('subnet-columns-v0', JSON.stringify(savedKeys));
        localStorage.setItem(
            'subnet-column-order-v0',
            JSON.stringify(savedKeys.map((key, order) => ({ key, order })))
        );

        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        expect(result.current.activeColumns.map(c => c.key)).toEqual([
            'netuid',
            'price',
            'sparkline_24h',
            'circulating_market_cap_tao',
            'total_market_cap_tao',
            'fdv_tao',
        ]);
        expect(JSON.parse(localStorage.getItem('subnet-columns-v0')!)).not.toContain(
            'market_cap_tao'
        );
    });

    it('keeps the market cap columns hidden when the saved layout hid market_cap_tao', () => {
        const savedKeys = ['netuid', 'price', 'sparkline_24h', 'fdv_tao'];
        localStorage.setItem('subnet-columns-v0', JSON.stringify(savedKeys));
        localStorage.setItem(
            'subnet-column-order-v0',
            JSON.stringify(savedKeys.map((key, order) => ({ key, order })))
        );

        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        expect(result.current.activeColumns.map(c => c.key)).toEqual(savedKeys);
    });

    it('moves a saved Users Owned column from alpha_out to alpha_circ and a hidden Alpha Issued to alpha_issued', () => {
        const savedOrder = [
            'netuid',
            'price',
            'sparkline_24h',
            'alpha_out',
            'alpha_circ',
            'fdv_tao',
        ];
        localStorage.setItem(
            'subnet-columns-v0',
            JSON.stringify(['netuid', 'price', 'sparkline_24h', 'alpha_out', 'fdv_tao'])
        );
        localStorage.setItem(
            'subnet-column-order-v0',
            JSON.stringify(savedOrder.map((key, order) => ({ key, order })))
        );

        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        expect(result.current.activeColumns.map(c => c.key)).toEqual([
            'netuid',
            'price',
            'sparkline_24h',
            'alpha_circ',
            'fdv_tao',
        ]);
        expect(result.current.columnOrder.map(c => c.key)).toEqual([
            'netuid',
            'price',
            'sparkline_24h',
            'alpha_circ',
            'alpha_issued',
            'fdv_tao',
        ]);
        expect(JSON.parse(localStorage.getItem('subnet-columns-v0')!)).not.toContain('alpha_out');
    });

    it('keeps a shown Alpha Issued column shown as alpha_issued', () => {
        const savedKeys = [
            'netuid',
            'price',
            'sparkline_24h',
            'alpha_out',
            'alpha_circ',
            'fdv_tao',
        ];
        localStorage.setItem('subnet-columns-v0', JSON.stringify(savedKeys));
        localStorage.setItem(
            'subnet-column-order-v0',
            JSON.stringify(savedKeys.map((key, order) => ({ key, order })))
        );

        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        expect(result.current.activeColumns.map(c => c.key)).toEqual([
            'netuid',
            'price',
            'sparkline_24h',
            'alpha_circ',
            'alpha_issued',
            'fdv_tao',
        ]);
    });

    it('migrates market_cap_tao and alpha_out in the same saved layout', () => {
        const savedKeys = ['netuid', 'price', 'sparkline_24h', 'market_cap_tao', 'alpha_out'];
        localStorage.setItem('subnet-columns-v0', JSON.stringify(savedKeys));
        localStorage.setItem(
            'subnet-column-order-v0',
            JSON.stringify(savedKeys.map((key, order) => ({ key, order })))
        );

        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        expect(result.current.activeColumns.map(c => c.key)).toEqual([
            'netuid',
            'price',
            'sparkline_24h',
            'circulating_market_cap_tao',
            'total_market_cap_tao',
            'alpha_circ',
        ]);
        expect(localStorage.getItem('subnet-columns-layout-version-v0')).toBe('1');
    });

    it('moves a shown Alpha Issued column to alpha_issued when a drag dropped alpha_out from the order', () => {
        // handleDragEnd saves the visible columns only, so an old layout that
        // showed Alpha Issued but hid Users Owned has alpha_circ without alpha_out.
        const savedKeys = ['netuid', 'price', 'sparkline_24h', 'alpha_circ', 'fdv_tao'];
        localStorage.setItem('subnet-columns-v0', JSON.stringify(savedKeys));
        localStorage.setItem(
            'subnet-column-order-v0',
            JSON.stringify(savedKeys.map((key, order) => ({ key, order })))
        );

        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        expect(result.current.activeColumns.map(c => c.key)).toEqual([
            'netuid',
            'price',
            'sparkline_24h',
            'alpha_issued',
            'fdv_tao',
        ]);
    });

    it('does not rename the columns of a layout that was saved after the rename', () => {
        const savedKeys = ['netuid', 'price', 'sparkline_24h', 'alpha_circ', 'fdv_tao'];
        localStorage.setItem('subnet-columns-layout-version-v0', '1');
        localStorage.setItem('subnet-columns-v0', JSON.stringify(savedKeys));
        localStorage.setItem(
            'subnet-column-order-v0',
            JSON.stringify(savedKeys.map((key, order) => ({ key, order })))
        );

        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        expect(result.current.activeColumns.map(c => c.key)).toEqual(savedKeys);
    });

    it('leaves the default layout alone and marks it as current when nothing was saved', () => {
        const { result } = renderHook(() =>
            useColumnManagement({ isMobile: false, columnFormats })
        );

        const orderKeys = result.current.columnOrder.map(c => c.key);
        expect(orderKeys.filter(key => key === 'alpha_issued')).toHaveLength(1);
        expect(orderKeys).toContain('alpha_circ');
        expect(orderKeys).not.toContain('alpha_out');
        expect(localStorage.getItem('subnet-columns-layout-version-v0')).toBe('1');
        expect(localStorage.getItem('subnet-column-order-v0')).toBeNull();
    });

    it('renders a flat price change as gray 0.00% and a flat price as gray 0', () => {
        const { result } = renderHook(() =>
            useColumnManagement({
                isMobile: false,
                columnFormats: {
                    price_1h_pct_change: (value: number) =>
                        createElement('span', null, `${value.toFixed(2)}%`),
                    price: (value: number) => createElement('span', null, String(value)),
                },
            })
        );

        const priceChange = result.current.columnsAndFormat.find(
            column => column.key === 'price_1h_pct_change'
        );
        const price = result.current.columnsAndFormat.find(column => column.key === 'price');

        const { unmount } = render(
            createElement(
                'div',
                null,
                priceChange?.format?.(0),
                priceChange?.format?.(null),
                priceChange?.format?.(-0.08),
                price?.format?.(0)
            )
        );

        const flatChanges = screen.getAllByText('0.00%');
        expect(flatChanges).toHaveLength(2);
        flatChanges.forEach(node => expect(node).toHaveClass('text-gray-500'));
        expect(screen.getByText('-0.08%')).toBeInTheDocument();
        expect(screen.getByText('0')).toHaveClass('text-gray-500');
        unmount();
    });

    it('renders a missing 60d high or low as an em dash', () => {
        const { result } = renderHook(() =>
            useColumnManagement({
                isMobile: false,
                columnFormats: {
                    atl_60d: () => createElement('span', null, 'from low'),
                    ath_60d: () => createElement('span', null, 'from high'),
                },
            })
        );

        const low = result.current.columnsAndFormat.find(column => column.key === 'atl_60d');
        const high = result.current.columnsAndFormat.find(column => column.key === 'ath_60d');

        render(
            createElement(
                'div',
                null,
                low?.format?.(0),
                high?.format?.(null),
                low?.format?.(1.2),
                high?.format?.(1.2)
            )
        );

        const missing = screen.getAllByText('—');
        expect(missing).toHaveLength(2);
        missing.forEach(node => expect(node).toHaveClass('text-gray-500'));
        expect(screen.getByText('from low')).toBeInTheDocument();
        expect(screen.getByText('from high')).toBeInTheDocument();
    });
});
