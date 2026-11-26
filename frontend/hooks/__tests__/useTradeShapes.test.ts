import { createElement, useMemo } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
    CreateShapeOptions,
    EntityId,
    IChartingLibraryWidget,
} from '@/lib/advanced-chart-types';
import {
    TransactionDisplayProvider,
    useTransactionDisplay,
} from '@/context/transaction-display-context';
import { fetchSubnetTransactions } from '@/lib/tao-api-service';
import type { WalletAccount } from '@/types/wallet';

const removeAllShapes = vi.fn();
const removeEntity = vi.fn();
const createShape = vi.fn<
    (
        point: { time: number; price: number },
        options: CreateShapeOptions<object>
    ) => Promise<EntityId>
>(async () => 'shape-1' as EntityId);
const onChartReady = vi.fn((cb: () => void) => cb());
const crossHairMovedSubscribe = vi.fn();
const crossHairMovedUnsubscribe = vi.fn();
const getVisiblePriceRange = vi.fn(() => ({ from: 1, to: 2 }));
const bringToFront = vi.fn();
const getShapeById = vi.fn(() => ({ bringToFront }));
const resolution = vi.fn(() => '15');

vi.mock('@/lib/tao-api-service', () => ({
    fetchSubnetTransactions: vi.fn(async () => []),
}));

import { formatTradeTooltip } from '@/lib/trade-marks';
import { useTradeShapes } from '../useTradeShapes';

const account = { address: '5FakedAddress' } as WalletAccount;

function ChartHarness() {
    const chartWidget = useMemo(
        () =>
            ({
                onChartReady,
                activeChart: () => ({
                    removeAllShapes,
                    removeEntity,
                    createShape,
                    resolution,
                    crossHairMoved: () => ({
                        subscribe: crossHairMovedSubscribe,
                        unsubscribe: crossHairMovedUnsubscribe,
                    }),
                    bringToFront,
                    getShapeById,
                    getPanes: () => [
                        {
                            getMainSourcePriceScale: () => ({
                                getVisiblePriceRange,
                            }),
                        },
                    ],
                }),
            }) as unknown as IChartingLibraryWidget,
        []
    );
    const { toggleTransactions } = useTransactionDisplay();
    const { tooltip } = useTradeShapes({
        chartWidget,
        netuid: 51,
        selectedAccount: account,
    });

    return createElement(
        'div',
        null,
        createElement('button', { onClick: toggleTransactions }, 'toggle trades'),
        tooltip
            ? createElement(
                  'div',
                  { 'data-testid': 'trade-tooltip' },
                  tooltip.prints.map(print => formatTradeTooltip(print)).join(' ')
              )
            : null
    );
}

describe('useTradeShapes', () => {
    beforeEach(() => {
        removeAllShapes.mockClear();
        removeEntity.mockClear();
        createShape.mockClear();
        onChartReady.mockClear();
        crossHairMovedSubscribe.mockClear();
        crossHairMovedUnsubscribe.mockClear();
        getVisiblePriceRange.mockClear();
        bringToFront.mockClear();
        getShapeById.mockClear();
        resolution.mockClear();
        vi.mocked(fetchSubnetTransactions).mockReset();
        vi.mocked(fetchSubnetTransactions).mockResolvedValue([]);
    });

    it('does not fetch or wipe drawings while trade history is hidden', async () => {
        render(createElement(TransactionDisplayProvider, null, createElement(ChartHarness)));

        await waitFor(() => expect(onChartReady).not.toHaveBeenCalled());
        expect(fetchSubnetTransactions).not.toHaveBeenCalled();
        expect(removeAllShapes).not.toHaveBeenCalled();
        expect(createShape).not.toHaveBeenCalled();
    });

    it('draws stake/unstake prints and skips same-netuid moves', async () => {
        vi.mocked(fetchSubnetTransactions).mockResolvedValue([
            {
                timestamp: '2026-01-01T00:00:00Z',
                price: 1.5,
                event_id: 'StakeAdded',
                amount_in: 2,
            },
            {
                timestamp: '2026-01-02T00:00:00Z',
                price: 1.5,
                event_id: 'StakeAdded',
                amount_in: 9,
                op_type: 'move',
            },
            {
                timestamp: '2026-01-02T12:00:00Z',
                price: 1.5,
                event_id: 'StakeRemoved',
                amount_in: 3,
                op_type: 'transfer',
            },
            {
                timestamp: '2026-01-03T00:00:00Z',
                price: 1.2,
                event_id: 'StakeRemoved',
                amount_in: 0.5,
            },
        ] as never);

        render(createElement(TransactionDisplayProvider, null, createElement(ChartHarness)));

        fireEvent.click(screen.getByText('toggle trades'));

        await waitFor(() => expect(createShape).toHaveBeenCalledTimes(4));
        expect(fetchSubnetTransactions).toHaveBeenCalledWith({
            netuid: 51,
            coldkey: account.address,
            start: '2025-02-15 00:00:00',
            page: 1,
            page_size: 1000,
        });
        expect(createShape.mock.calls[0][1]).toMatchObject({
            shape: 'icon',
            icon: 0xf111,
            disableSave: true,
            showInObjectsTree: false,
        });
        expect(createShape.mock.calls[0][1].overrides).toMatchObject({
            color: '#163d2c',
            size: 32,
        });
        expect(createShape.mock.calls[0][1]).toMatchObject({ zOrder: 'top' });
        expect(createShape.mock.calls[1][1]).toMatchObject({ shape: 'icon', icon: 0xf062 });
        expect(createShape.mock.calls[1][1].overrides).toMatchObject({ size: 16 });
        expect(createShape.mock.calls[2][1]).toMatchObject({ shape: 'icon', icon: 0xf111 });
        expect(createShape.mock.calls[2][1].overrides).toMatchObject({ color: '#3d1818' });
        expect(createShape.mock.calls[3][1]).toMatchObject({ shape: 'icon', icon: 0xf063 });
        expect(crossHairMovedSubscribe).toHaveBeenCalled();
        expect(bringToFront).toHaveBeenCalled();
        expect(removeAllShapes).not.toHaveBeenCalled();
    });

    it('removes only its own markers when trade history is hidden again', async () => {
        vi.mocked(fetchSubnetTransactions).mockResolvedValue([
            {
                timestamp: '2026-01-01T00:00:00Z',
                price: 1,
                event_id: 'StakeAdded',
                amount_in: 1,
            },
        ] as never);

        render(createElement(TransactionDisplayProvider, null, createElement(ChartHarness)));

        fireEvent.click(screen.getByText('toggle trades'));
        await waitFor(() => expect(createShape).toHaveBeenCalledTimes(2));

        fireEvent.click(screen.getByText('toggle trades'));
        await waitFor(() => expect(removeEntity).toHaveBeenCalledWith('shape-1'));
        expect(removeAllShapes).not.toHaveBeenCalled();
    });

    it('shows a tooltip when the crosshair is near a print', async () => {
        vi.mocked(fetchSubnetTransactions).mockResolvedValue([
            {
                timestamp: '2026-01-01T00:00:00Z',
                price: 1,
                event_id: 'StakeAdded',
                amount_in: 1.25,
            },
        ] as never);

        render(createElement(TransactionDisplayProvider, null, createElement(ChartHarness)));

        fireEvent.click(screen.getByText('toggle trades'));
        await waitFor(() => expect(crossHairMovedSubscribe).toHaveBeenCalled());

        const onMove = crossHairMovedSubscribe.mock.calls[0][1] as (params: {
            time: number;
            price: number;
            offsetX: number;
            offsetY: number;
        }) => void;
        act(() => {
            onMove({
                time: Date.parse('2026-01-01T00:00:00Z') / 1000,
                price: 1,
                offsetX: 80,
                offsetY: 40,
            });
        });

        expect(screen.getByTestId('trade-tooltip')).toHaveTextContent('Bought 1.25 τ');
    });
});
