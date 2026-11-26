import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { defaultSubnetScreenerItem } from '@/lib/utils';
import { createColumnFormatters } from '../utils/columnFormatters';
import { COLUMN_DEFINITIONS } from '../utils/constants';
import { formatPercentage, wrapFormatter } from '../utils/formatting';

describe('wrapFormatter', () => {
    const percent = (value: number) => `${value * 100}%`;

    it('treats exact zero as empty by default', () => {
        render(<>{wrapFormatter(percent, '0.00%')!(0)}</>);

        expect(screen.getByText('0.00%')).toHaveClass('text-gray-500');
    });

    it('formats a real zero for a zeroIsValue column and keeps null empty', () => {
        // SN8 pays its owner 0%; null means the ETL has not written the split.
        render(
            <>
                {wrapFormatter(percent, '0.00%', true)!(0)}
                {wrapFormatter(percent, '0.00%', true)!(null)}
            </>
        );

        expect(screen.getByText('0%')).not.toHaveClass('text-gray-500');
        expect(screen.getByText('0.00%')).toHaveClass('text-gray-500');
    });

    it('marks the owner share column as zeroIsValue', () => {
        const owner = COLUMN_DEFINITIONS.find(column => column.key === 'owner_emission');
        expect(owner?.zeroIsValue).toBe(true);
    });
});

describe('formatPercentage', () => {
    it('renders a move that rounds to zero as gray 0.00%', () => {
        render(
            <>
                {formatPercentage(0.004)}
                {formatPercentage(-0.004)}
            </>
        );

        const flats = screen.getAllByText('0.00%');
        expect(flats).toHaveLength(2);
        flats.forEach(node => expect(node).toHaveClass('text-gray-500'));
    });

    it('keeps a visible move green or red', () => {
        render(
            <>
                {formatPercentage(0.01)}
                {formatPercentage(-0.08)}
            </>
        );

        expect(screen.getByText('0.01%')).toHaveClass('text-emerald-400');
        expect(screen.getByText('-0.08%')).toHaveClass('text-rose-400');
    });

    it('keeps a rounded-flat percentage gray when color is otherwise omitted', () => {
        render(
            <>
                {formatPercentage(0.004, true)}
                {formatPercentage(1.2, true)}
            </>
        );

        expect(screen.getByText('0.00%')).toHaveClass('text-gray-500');
        expect(screen.getByText('1.20%')).not.toHaveClass('text-emerald-400');
    });

    it('gives every percentage formatter an empty label', () => {
        const formatters = createColumnFormatters({
            showInUSD: false,
            taoMetricsPrice: 1,
            sparklineData: new Map(),
            sparklineLoading: false,
            emaFlowLoading: false,
            isConnected: true,
            maxVolumeValue: 1,
        });
        const item = { ...defaultSubnetScreenerItem(), price: 2 };
        const missing: string[] = [];

        for (const [key, formatter] of Object.entries(formatters)) {
            if (!formatter) continue;
            const sample = key === 'sparkline_24h' ? undefined : 1.5;
            const { container, unmount } = render(<>{formatter(sample, item)}</>);
            const text = container.textContent ?? '';
            unmount();
            if (!text.includes('%')) continue;
            const column = COLUMN_DEFINITIONS.find(definition => definition.key === key);
            if (!column?.emptyLabel) missing.push(key);
        }

        expect(missing).toEqual([]);
    });
});

describe('liquidation price column', () => {
    const deps = {
        taoMetricsPrice: 400,
        sparklineData: new Map(),
        sparklineLoading: false,
        emaFlowLoading: false,
        isConnected: true,
        maxVolumeValue: 1,
    };

    it('formats like the price column, in TAO or USD', () => {
        // SN64 on 2026-10-29: price 0.0317 / ADR 1.11.
        const tao = createColumnFormatters({ ...deps, showInUSD: false }).liquidation_price!;
        const usd = createColumnFormatters({ ...deps, showInUSD: true }).liquidation_price!;

        expect(tao(0.02857)).toBe('0.028570');
        expect(usd(0.02857)).toBe('$11.43');
    });

    it('is hidden by default and renders null as N/A', () => {
        const column = COLUMN_DEFINITIONS.find(
            definition => definition.key === 'liquidation_price'
        );

        expect(column?.defaultVisible).toBe(false);
        expect(column?.emptyLabel).toBe('N/A');
    });
});
