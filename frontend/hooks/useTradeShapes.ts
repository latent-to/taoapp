import { useEffect, useRef, useState } from 'react';
import type {
    CrossHairMovedEventParams,
    EntityId,
    IChartingLibraryWidget,
    IChartWidgetApi,
} from '@/lib/advanced-chart-types';
import { fetchSubnetTransactions } from '@/lib/tao-api-service';
import { useTransactionDisplay } from '@/context/transaction-display-context';
import {
    TRADE_ARROW_BUY,
    TRADE_ARROW_SELL,
    TRADE_ARROW_SIZE,
    TRADE_BG_BUY,
    TRADE_BG_SELL,
    TRADE_ICON_ARROW_DOWN,
    TRADE_ICON_ARROW_UP,
    TRADE_ICON_CIRCLE,
    TRADE_ICON_SIZE,
    findHoveredTrades,
    priceHoverThreshold,
    resolutionToIntervalSeconds,
    tradesToPrints,
    type TradeMarkerTooltipState,
    type TradePrint,
} from '@/lib/trade-marks';

interface UseTradeShapesProps {
    chartWidget: IChartingLibraryWidget | null;
    netuid: number;
    selectedAccount?: { address: string } | null;
}

function activeChart(chartWidget: IChartingLibraryWidget | null): IChartWidgetApi | null {
    if (!chartWidget) return null;
    try {
        return chartWidget.activeChart();
    } catch {
        return null;
    }
}

function removeOwnedShapes(chartWidget: IChartingLibraryWidget | null, ids: EntityId[]): void {
    if (ids.length === 0) return;
    const chart = activeChart(chartWidget);
    if (!chart) return;
    for (const id of ids) {
        try {
            chart.removeEntity(id);
        } catch {
            // Shape is already gone with the widget.
        }
    }
}

function visiblePriceThreshold(chart: IChartWidgetApi, fallbackPrice: number): number {
    try {
        const range = chart.getPanes()[0]?.getMainSourcePriceScale()?.getVisiblePriceRange();
        if (range) return priceHoverThreshold(range.from, range.to, fallbackPrice);
    } catch {
        // Price scale is not ready yet.
    }
    return priceHoverThreshold(NaN, NaN, fallbackPrice);
}

function bringMarkersToFront(chart: IChartWidgetApi, ids: EntityId[]): void {
    if (ids.length === 0) return;
    try {
        chart.bringToFront(ids);
    } catch {
        for (const id of ids) {
            try {
                chart.getShapeById(id).bringToFront();
            } catch {
                // Shape may have been removed already.
            }
        }
    }
}

async function createMarkerLayers(chart: IChartWidgetApi, print: TradePrint): Promise<EntityId[]> {
    const ids: EntityId[] = [];
    const point = { time: print.time, price: print.price };
    const shared = {
        shape: 'icon' as const,
        lock: true,
        disableSave: true,
        disableUndo: true,
        disableSelection: true,
        showInObjectsTree: false,
        zOrder: 'top' as const,
    };
    try {
        const circleId = await chart.createShape(point, {
            ...shared,
            icon: TRADE_ICON_CIRCLE,
            overrides: {
                color: print.isBuy ? TRADE_BG_BUY : TRADE_BG_SELL,
                size: TRADE_ICON_SIZE,
            },
        });
        if (circleId) ids.push(circleId);
    } catch {
        // Circle icon is optional; the arrow still marks the print.
    }
    try {
        const arrowId = await chart.createShape(point, {
            ...shared,
            icon: print.isBuy ? TRADE_ICON_ARROW_UP : TRADE_ICON_ARROW_DOWN,
            overrides: {
                color: print.isBuy ? TRADE_ARROW_BUY : TRADE_ARROW_SELL,
                size: TRADE_ARROW_SIZE,
            },
        });
        if (arrowId) ids.push(arrowId);
    } catch {
        // Skip the arrow if this icon is not in the drawings list.
    }
    return ids;
}

/**
 * Overlays the connected wallet's stake/unstake prints on the subnet chart.
 * Only removes markers this hook created — never user drawings.
 */
export function useTradeShapes({ chartWidget, netuid, selectedAccount }: UseTradeShapesProps) {
    const { showTransactions } = useTransactionDisplay();
    const shapeIdsRef = useRef<EntityId[]>([]);
    const printsRef = useRef<TradePrint[]>([]);
    const [tooltip, setTooltip] = useState<TradeMarkerTooltipState | null>(null);
    const address = selectedAccount?.address;

    useEffect(() => {
        if (!showTransactions || !chartWidget || !address) {
            removeOwnedShapes(chartWidget, shapeIdsRef.current);
            shapeIdsRef.current = [];
            printsRef.current = [];
            setTooltip(null);
            return;
        }

        let cancelled = false;
        let settleReady = () => {};
        let unsubscribeCrosshair = () => {};

        (async () => {
            // The API defaults to the last 2 days when `start` is omitted.
            const rows = await fetchSubnetTransactions({
                netuid,
                coldkey: address,
                start: '2025-02-15 00:00:00',
                page: 1,
                page_size: 1000,
            });
            if (cancelled) return;

            await new Promise<void>(resolve => {
                settleReady = resolve;
                try {
                    chartWidget.onChartReady(resolve);
                } catch {
                    resolve();
                }
            });
            if (cancelled) return;

            const chart = activeChart(chartWidget);
            if (!chart) return;

            removeOwnedShapes(chartWidget, shapeIdsRef.current);
            shapeIdsRef.current = [];
            if (cancelled) return;

            const prints = tradesToPrints(rows);
            printsRef.current = prints;

            const created: EntityId[] = [];
            for (const print of prints) {
                try {
                    created.push(...(await createMarkerLayers(chart, print)));
                } catch {
                    // Skip markers the charting library rejects (e.g. off-scale).
                }
                if (cancelled) {
                    removeOwnedShapes(chartWidget, created);
                    return;
                }
            }
            if (cancelled) {
                removeOwnedShapes(chartWidget, created);
                return;
            }
            bringMarkersToFront(chart, created);
            shapeIdsRef.current = created;

            const onCrosshair = ({ time, price, offsetX, offsetY }: CrossHairMovedEventParams) => {
                if (cancelled) return;
                const intervalSeconds = resolutionToIntervalSeconds(chart.resolution());
                const matches = findHoveredTrades(
                    printsRef.current,
                    time,
                    price,
                    intervalSeconds,
                    visiblePriceThreshold(chart, price)
                );
                setTooltip(prev => {
                    if (matches.length === 0) return prev === null ? prev : null;
                    if (offsetX == null || offsetY == null) return prev;
                    const samePrints =
                        prev !== null &&
                        prev.prints.length === matches.length &&
                        prev.prints.every((print, index) => print.id === matches[index].id);
                    if (samePrints && prev.x === offsetX && prev.y === offsetY) return prev;
                    return { prints: matches, x: offsetX, y: offsetY };
                });
            };

            try {
                chart.crossHairMoved().subscribe(null, onCrosshair);
                unsubscribeCrosshair = () => {
                    try {
                        chart.crossHairMoved().unsubscribe(null, onCrosshair);
                    } catch {
                        // Widget is already gone.
                    }
                };
            } catch {
                unsubscribeCrosshair = () => {};
            }
        })();

        return () => {
            cancelled = true;
            settleReady();
            unsubscribeCrosshair();
            removeOwnedShapes(chartWidget, shapeIdsRef.current);
            shapeIdsRef.current = [];
            printsRef.current = [];
            setTooltip(null);
        };
    }, [showTransactions, chartWidget, netuid, address]);

    return { tooltip };
}
