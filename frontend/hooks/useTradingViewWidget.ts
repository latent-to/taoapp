import { useEffect, useRef, useState } from 'react';
import {
    ChartingLibraryWidgetOptions,
    LanguageCode,
    ResolutionString,
    IChartingLibraryWidget,
    Timezone,
} from '@/lib/advanced-chart-types';
import { IBasicDataFeed } from '@/lib/advanced-chart-types';
import { loadAdvancedChartWidget } from '@/lib/advanced-chart-loader';
import {
    createLocalSaveLoadAdapter,
    readTradingViewLayout,
    writeTradingViewLayout,
} from '@/lib/tradingview-local-save-load-adapter';

interface UseTradingViewWidgetProps {
    netuid: number;
    datafeed: IBasicDataFeed;
    widgetProps: Partial<ChartingLibraryWidgetOptions>;
}

function persistWidgetLayout(tvWidget: IChartingLibraryWidget, netuid: number): void {
    try {
        tvWidget.save(state => {
            writeTradingViewLayout(netuid, state);
        });
    } catch (error) {
        console.warn('[useTradingViewWidget] Failed to save chart layout:', error);
    }
}

/**
 * Manages the TradingView widget. Recreates it when the subnet changes.
 * Drawings and indicators auto-save to localStorage per subnet.
 */
export function useTradingViewWidget({ netuid, datafeed, widgetProps }: UseTradingViewWidgetProps) {
    const chartContainerRef = useRef<HTMLDivElement>(null);
    const [chartWidget, setChartWidget] = useState<IChartingLibraryWidget | null>(null);
    const [chartUnavailable, setChartUnavailable] = useState(false);
    const saveLoadAdapterRef = useRef(createLocalSaveLoadAdapter());

    const resolutionStorageKey = `tradingview_resolution_${netuid}`;
    const currentSymbol = `SN${netuid}`;

    useEffect(() => {
        if (!chartContainerRef.current) {
            return;
        }

        let cancelled = false;
        let disposeWidget: (() => void) | undefined;

        void loadAdvancedChartWidget()
            .then(widget => {
                if (cancelled) return;
                setChartWidget(null);
                if (!widget) {
                    setChartUnavailable(true);
                    return;
                }
                setChartUnavailable(false);

                const initialResolution: string =
                    typeof window !== 'undefined'
                        ? localStorage.getItem(resolutionStorageKey) || '30'
                        : '30';
                const savedLayout = readTradingViewLayout(netuid);

                const widgetOptions: ChartingLibraryWidgetOptions = {
                    symbol: currentSymbol,
                    datafeed: datafeed,
                    interval: initialResolution as ResolutionString,
                    container: chartContainerRef.current!,
                    library_path: widgetProps.library_path || '/static/charting_library/',
                    locale: widgetProps.locale as LanguageCode,
                    theme: 'dark',
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone as Timezone,
                    auto_save_delay: 1,
                    disabled_features: [
                        'header_symbol_search',
                        'symbol_search_hot_key',
                        'header_compare',
                        'symbol_info',
                        'display_market_status',
                        'popup_hints',
                        'show_symbol_logos',
                        'compare_symbol',
                        'symbol_search',
                        'symbol_search_parser',
                        'toolbar_symbol_search',
                        'legend_context_menu',
                        'header_widget_dom_node',
                        'edit_buttons_in_legend',
                        'trading_notifications',
                        'right_bar_stays_on_scroll',
                        'dropdown_symbol_search',
                        'adaptive_logo',
                        'header_saveload',
                        'charts_auto_save',
                    ] as ChartingLibraryWidgetOptions['disabled_features'],
                    enabled_features: [
                        'side_toolbar_in_fullscreen_mode',
                        'timeframes_toolbar',
                        'header_interval_dialog_button',
                        'show_interval_dialog_on_key_press',
                        'drawing_templates',
                        'go_to_date',
                        'study_templates',
                    ] as ChartingLibraryWidgetOptions['enabled_features'],
                    save_load_adapter: saveLoadAdapterRef.current,
                    client_id: widgetProps.client_id || 'tao.app',
                    user_id: 'local',
                    ...(savedLayout ? { saved_data: savedLayout } : {}),
                    fullscreen: widgetProps.fullscreen,
                    autosize: widgetProps.autosize,
                    time_frames: [
                        { text: '1h', resolution: '1' as ResolutionString, description: '1 Hour' },
                        { text: '4h', resolution: '5' as ResolutionString, description: '4 Hours' },
                        { text: '1D', resolution: '15' as ResolutionString, description: '1 Day' },
                        { text: '1W', resolution: '1H' as ResolutionString, description: '1 Week' },
                        {
                            text: '1M',
                            resolution: '4H' as ResolutionString,
                            description: '1 Month',
                        },
                        {
                            text: '6M',
                            resolution: '1D' as ResolutionString,
                            description: '6 Months',
                        },
                    ],
                    overrides: {
                        'scalesProperties.textColor': '#e0e0e0',
                    },
                };

                const tvWidget = new widget(widgetOptions);
                setChartWidget(tvWidget);

                // Don't persist until the chart's first data has loaded: saved_data is restored
                // with that first load, so a pagehide, StrictMode remount or subnet switch before
                // it can't overwrite a stored layout with a blank or half-restored widget.
                let safeToPersist = false;
                const persist = () => {
                    if (!safeToPersist) return;
                    persistWidgetLayout(tvWidget, netuid);
                };
                const persistIfHidden = () => {
                    if (document.visibilityState === 'hidden') {
                        persist();
                    }
                };

                tvWidget.onChartReady(() => {
                    if (cancelled) return;
                    tvWidget
                        .activeChart()
                        .onIntervalChanged()
                        .subscribe(null, (interval: ResolutionString) => {
                            if (typeof window !== 'undefined') {
                                localStorage.setItem(resolutionStorageKey, interval);
                            }
                        });

                    const enablePersist = () => {
                        safeToPersist = true;
                    };
                    // saved_data restores the layout with the chart's first load. Loading it again here
                    // would reset the chart and repeat its history request and subscription. dataReady
                    // calls back at once when the data has loaded already. If it never loads, nothing
                    // is persisted and the stored layout stays as it was.
                    tvWidget.activeChart().dataReady(enablePersist);

                    tvWidget.subscribe('onAutoSaveNeeded', persist);
                    tvWidget.subscribe('drawing_event', (_id, eventType) => {
                        if (eventType !== 'click') {
                            persist();
                        }
                    });
                });

                window.addEventListener('pagehide', persist);
                window.addEventListener('visibilitychange', persistIfHidden);

                disposeWidget = () => {
                    window.removeEventListener('pagehide', persist);
                    window.removeEventListener('visibilitychange', persistIfHidden);
                    persist();
                    tvWidget.remove();
                };
            })
            .catch(error => {
                if (cancelled) return;
                setChartUnavailable(true);
                console.warn('[useTradingViewWidget] Advanced chart unavailable:', error);
            });

        return () => {
            cancelled = true;
            disposeWidget?.();
        };
        // datafeed is memoized per netuid; recreating on its identity would loop in tests
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [netuid, resolutionStorageKey, currentSymbol]);

    return {
        chartContainerRef,
        chartWidget,
        chartUnavailable,
    };
}
