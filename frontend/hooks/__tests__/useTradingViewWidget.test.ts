import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { tradingViewLayoutStorageKey } from '@/lib/tradingview-local-save-load-adapter';
import { loadAdvancedChartWidget } from '@/lib/advanced-chart-loader';

const widgetOptions: unknown[] = [];
const savedStates: object[] = [];
const loadedLayouts: object[] = [];
let autoSaveCallback: (() => void) | undefined;
let drawingEventCallback: ((id: string, eventType: string) => void) | undefined;
let saveState: object = { drawings: ['line'] };
let holdDataReady = false;
let pendingDataReady: (() => void) | undefined;

vi.mock('@/lib/advanced-chart-loader', () => ({
    loadAdvancedChartWidget: vi.fn(
        async () =>
            class {
                constructor(options: unknown) {
                    widgetOptions.push(options);
                }
                onChartReady(cb: () => void) {
                    cb();
                }
                subscribe(event: string, callback: (...args: never[]) => void) {
                    if (event === 'onAutoSaveNeeded') {
                        autoSaveCallback = callback as () => void;
                    }
                    if (event === 'drawing_event') {
                        drawingEventCallback = callback as (id: string, eventType: string) => void;
                    }
                }
                save(callback: (state: object) => void) {
                    savedStates.push(saveState);
                    callback(saveState);
                }
                load(state: object) {
                    loadedLayouts.push(state);
                    return Promise.resolve();
                }
                remove() {}
                activeChart() {
                    return {
                        onIntervalChanged: () => ({ subscribe: vi.fn() }),
                        dataReady: (cb?: () => void) => {
                            if (holdDataReady) {
                                pendingDataReady = cb;
                            } else {
                                cb?.();
                            }
                            return !holdDataReady;
                        },
                    };
                }
            }
    ),
}));

import { useTradingViewWidget } from '../useTradingViewWidget';

function ChartHarness({ netuid = 1 }: { netuid?: number }) {
    const { chartContainerRef, chartUnavailable } = useTradingViewWidget({
        netuid,
        datafeed: {} as never,
        widgetProps: { library_path: '/static/charting_library/' },
    });
    return createElement('div', {
        'data-testid': 'chart',
        'data-unavailable': chartUnavailable,
        ref: chartContainerRef,
    });
}

describe('useTradingViewWidget local chart storage', () => {
    beforeEach(() => {
        widgetOptions.length = 0;
        savedStates.length = 0;
        loadedLayouts.length = 0;
        autoSaveCallback = undefined;
        drawingEventCallback = undefined;
        saveState = { drawings: ['line'] };
        holdDataReady = false;
        pendingDataReady = undefined;
        localStorage.clear();
    });

    it('creates the widget without named Save/Load and restores saved_data', async () => {
        const layout = { drawings: ['trend'] };
        localStorage.setItem(tradingViewLayoutStorageKey(1), JSON.stringify(layout));

        render(createElement(ChartHarness, { netuid: 1 }));

        await waitFor(() => expect(widgetOptions).toHaveLength(1));
        const options = widgetOptions[0] as {
            saved_data?: object;
            charts_storage_url?: string;
            disabled_features: string[];
            load_last_chart?: boolean;
        };
        expect(options.saved_data).toEqual(layout);
        expect(options.charts_storage_url).toBeUndefined();
        expect(options.disabled_features).toEqual(
            expect.arrayContaining(['header_saveload', 'charts_auto_save'])
        );
        expect(options.load_last_chart).toBeUndefined();
        // saved_data restores the layout with the chart's first load. A load() on top of it
        // would reset the chart and repeat its history request and subscription.
        expect(loadedLayouts).toEqual([]);
    });

    it('reports unavailable when advanced charts have not been enabled', async () => {
        vi.mocked(loadAdvancedChartWidget).mockResolvedValueOnce(null);
        render(createElement(ChartHarness));

        await waitFor(() =>
            expect(screen.getByTestId('chart')).toHaveAttribute('data-unavailable', 'true')
        );
        expect(widgetOptions).toHaveLength(0);
    });

    it('reports unavailable when the separately installed provider cannot load', async () => {
        vi.mocked(loadAdvancedChartWidget).mockRejectedValueOnce(new Error('Provider missing'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const layout = { drawings: ['keep'] };
        localStorage.setItem(tradingViewLayoutStorageKey(1), JSON.stringify(layout));
        render(createElement(ChartHarness));

        await waitFor(() =>
            expect(screen.getByTestId('chart')).toHaveAttribute('data-unavailable', 'true')
        );
        expect(widgetOptions).toHaveLength(0);
        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(1))!)).toEqual(layout);
        warn.mockRestore();
    });

    it('does not restore a layout saved for a different subnet', async () => {
        localStorage.setItem(
            tradingViewLayoutStorageKey(64),
            JSON.stringify({ drawings: ['other'] })
        );

        render(createElement(ChartHarness, { netuid: 1 }));

        await waitFor(() => expect(widgetOptions).toHaveLength(1));
        expect((widgetOptions[0] as { saved_data?: object }).saved_data).toBeUndefined();
    });

    it('writes the current layout to localStorage when a drawing is created', async () => {
        render(createElement(ChartHarness, { netuid: 51 }));

        await waitFor(() => expect(drawingEventCallback).toBeTypeOf('function'));
        drawingEventCallback?.('id-1', 'create');

        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(51))!)).toEqual({
            drawings: ['line'],
        });
    });

    it('writes the current layout to localStorage when auto-save fires', async () => {
        render(createElement(ChartHarness, { netuid: 51 }));

        await waitFor(() => expect(autoSaveCallback).toBeTypeOf('function'));
        autoSaveCallback?.();

        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(51))!)).toEqual({
            drawings: ['line'],
        });
    });

    it('writes the current layout to localStorage when switching away from a subnet', async () => {
        const { unmount } = render(createElement(ChartHarness, { netuid: 51 }));

        await waitFor(() => expect(autoSaveCallback).toBeTypeOf('function'));
        saveState = { drawings: ['indicator'] };
        unmount();

        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(51))!)).toEqual({
            drawings: ['indicator'],
        });
    });

    it('does not overwrite a stored layout if the widget unmounts before its data has loaded', async () => {
        holdDataReady = true;
        const layout = { drawings: ['trend'] };
        localStorage.setItem(tradingViewLayoutStorageKey(1), JSON.stringify(layout));

        const { unmount } = render(createElement(ChartHarness, { netuid: 1 }));
        await waitFor(() => expect(widgetOptions).toHaveLength(1));
        saveState = { drawings: ['blank'] };
        unmount();

        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(1))!)).toEqual(layout);
    });

    it('ignores a pagehide and auto-save until the data has loaded, then saves', async () => {
        holdDataReady = true;
        const layout = { drawings: ['trend'] };
        localStorage.setItem(tradingViewLayoutStorageKey(1), JSON.stringify(layout));

        render(createElement(ChartHarness, { netuid: 1 }));
        await waitFor(() => expect(autoSaveCallback).toBeTypeOf('function'));

        // A layout that is still being restored must not replace the stored one
        saveState = { drawings: ['half-restored'] };
        window.dispatchEvent(new Event('pagehide'));
        autoSaveCallback?.();
        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(1))!)).toEqual(layout);

        pendingDataReady?.();
        saveState = { drawings: ['trend', 'new'] };
        window.dispatchEvent(new Event('pagehide'));
        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(1))!)).toEqual({
            drawings: ['trend', 'new'],
        });
    });

    it('persists once the chart data has loaded', async () => {
        const layout = { drawings: ['trend'] };
        localStorage.setItem(tradingViewLayoutStorageKey(1), JSON.stringify(layout));

        const { unmount } = render(createElement(ChartHarness, { netuid: 1 }));
        await waitFor(() => expect(widgetOptions).toHaveLength(1));
        saveState = { drawings: ['updated'] };
        unmount();

        expect(JSON.parse(localStorage.getItem(tradingViewLayoutStorageKey(1))!)).toEqual({
            drawings: ['updated'],
        });
    });
});
