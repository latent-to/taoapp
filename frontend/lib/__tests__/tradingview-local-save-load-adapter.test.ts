import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    TRADINGVIEW_LAYOUTS_STORAGE_KEY,
    createLocalSaveLoadAdapter,
    readTradingViewLayout,
    tradingViewLayoutStorageKey,
    writeTradingViewLayout,
} from '../tradingview-local-save-load-adapter';
import type { ChartData, ResolutionString } from '@/lib/advanced-chart-types';

function chartPayload(overrides: Partial<ChartData> = {}): ChartData {
    return {
        name: 'Default',
        symbol: 'SN1',
        resolution: '30' as ResolutionString,
        content: '{"panes":[]}',
        timestamp: 1_700_000_000,
        ...overrides,
    };
}

describe('createLocalSaveLoadAdapter', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('returns no charts when storage is empty', async () => {
        const adapter = createLocalSaveLoadAdapter();
        await expect(adapter.getAllCharts()).resolves.toEqual([]);
    });

    it('saves a chart and reloads it from localStorage', async () => {
        const writer = createLocalSaveLoadAdapter();
        const id = await writer.saveChart(chartPayload({ name: 'My layout' }));

        const reader = createLocalSaveLoadAdapter();
        const charts = await reader.getAllCharts();
        expect(charts).toHaveLength(1);
        expect(charts[0]).toMatchObject({
            id: String(id),
            name: 'My layout',
            symbol: 'SN1',
            resolution: '30',
        });
        await expect(reader.getChartContent(id)).resolves.toBe('{"panes":[]}');
        expect(localStorage.getItem(TRADINGVIEW_LAYOUTS_STORAGE_KEY)).toContain('My layout');
    });

    it('updates an existing chart in place when id is provided', async () => {
        const adapter = createLocalSaveLoadAdapter();
        const id = await adapter.saveChart(chartPayload({ name: 'First' }));
        await adapter.saveChart(chartPayload({ id, name: 'Updated', content: '{"panes":[1]}' }));

        const charts = await adapter.getAllCharts();
        expect(charts).toHaveLength(1);
        expect(charts[0].name).toBe('Updated');
        await expect(adapter.getChartContent(id)).resolves.toBe('{"panes":[1]}');
    });

    it('removes a saved chart', async () => {
        const adapter = createLocalSaveLoadAdapter();
        const id = await adapter.saveChart(chartPayload());
        await adapter.removeChart(id);
        await expect(adapter.getAllCharts()).resolves.toEqual([]);
        await expect(adapter.getChartContent(id)).rejects.toThrow(`Chart ${id} not found`);
    });

    it('saves and lists study templates', async () => {
        const adapter = createLocalSaveLoadAdapter();
        await adapter.saveStudyTemplate({ name: 'RSI pack', content: '{"rsi":14}' });
        await expect(adapter.getAllStudyTemplates()).resolves.toEqual([{ name: 'RSI pack' }]);
        await expect(adapter.getStudyTemplateContent({ name: 'RSI pack' })).resolves.toBe(
            '{"rsi":14}'
        );
    });
});

describe('tradingView layout helpers', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('round-trips a layout for a subnet', () => {
        writeTradingViewLayout(51, { drawings: ['fib'] });
        expect(readTradingViewLayout(51)).toEqual({ drawings: ['fib'] });
        expect(localStorage.getItem(tradingViewLayoutStorageKey(51))).toContain('fib');
        expect(readTradingViewLayout(1)).toBeUndefined();
    });
});
