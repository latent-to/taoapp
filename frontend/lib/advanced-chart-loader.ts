import { env } from '@/lib/env';
import type { AdvancedChartWidgetConstructor } from '@/lib/advanced-chart-types';

/** Load only from a separately licensed, private installation on this server. */
export async function loadAdvancedChartWidget(): Promise<AdvancedChartWidgetConstructor | null> {
    if (env('NEXT_PUBLIC_ENABLE_ADVANCED_CHARTS') !== 'true') return null;

    // Leave the optional provider outside the application bundle. A URL import
    // also avoids sharing the hosted TAO widget's window.TradingView global.
    const moduleUrl = '/static/charting_library/charting_library.esm.js';
    const provider = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ moduleUrl);
    if (typeof provider.widget !== 'function') {
        throw new Error('The advanced chart provider is unavailable');
    }
    return provider.widget;
}
