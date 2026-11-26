import type {
    ChartData,
    ChartMetaInfo,
    ChartTemplate,
    ChartTemplateContent,
    IExternalSaveLoadAdapter,
    LineToolsAndGroupsLoadRequestContext,
    LineToolsAndGroupsLoadRequestType,
    LineToolsAndGroupsState,
    ResolutionString,
    StudyTemplateData,
    StudyTemplateMetaInfo,
} from '@/lib/advanced-chart-types';

export const TRADINGVIEW_LAYOUTS_STORAGE_KEY = 'tradingview_layouts_v1';

/** Current-chart layout (drawings, indicators) for a single subnet. */
export function tradingViewLayoutStorageKey(netuid: number): string {
    return `tradingview_layout_v1_${netuid}`;
}

export function readTradingViewLayout(netuid: number): object | undefined {
    if (typeof window === 'undefined') {
        return undefined;
    }
    try {
        const raw = window.localStorage.getItem(tradingViewLayoutStorageKey(netuid));
        if (!raw) {
            return undefined;
        }
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') {
            return undefined;
        }
        return parsed;
    } catch (error) {
        console.warn('[tradingview-local-save-load] Failed to read layout:', error);
        return undefined;
    }
}

export function writeTradingViewLayout(netuid: number, state: object): void {
    if (typeof window === 'undefined') {
        return;
    }
    try {
        window.localStorage.setItem(tradingViewLayoutStorageKey(netuid), JSON.stringify(state));
    } catch (error) {
        console.warn('[tradingview-local-save-load] Failed to write layout:', error);
    }
}

interface StoredChart {
    id: string;
    name: string;
    symbol: string;
    resolution: string;
    content: string;
    timestamp: number;
}

interface StoredDrawingTemplate {
    toolName: string;
    name: string;
    content: string;
}

interface StoredChartTemplate {
    name: string;
    content: ChartTemplateContent;
}

interface LayoutStore {
    charts: StoredChart[];
    studyTemplates: StudyTemplateData[];
    drawingTemplates: StoredDrawingTemplate[];
    chartTemplates: StoredChartTemplate[];
    lineTools: Record<string, unknown>;
}

function emptyStore(): LayoutStore {
    return {
        charts: [],
        studyTemplates: [],
        drawingTemplates: [],
        chartTemplates: [],
        lineTools: {},
    };
}

function readStore(): LayoutStore {
    if (typeof window === 'undefined') {
        return emptyStore();
    }
    try {
        const raw = window.localStorage.getItem(TRADINGVIEW_LAYOUTS_STORAGE_KEY);
        if (!raw) {
            return emptyStore();
        }
        const parsed = JSON.parse(raw) as Partial<LayoutStore>;
        return {
            charts: Array.isArray(parsed.charts) ? parsed.charts : [],
            studyTemplates: Array.isArray(parsed.studyTemplates) ? parsed.studyTemplates : [],
            drawingTemplates: Array.isArray(parsed.drawingTemplates) ? parsed.drawingTemplates : [],
            chartTemplates: Array.isArray(parsed.chartTemplates) ? parsed.chartTemplates : [],
            lineTools:
                parsed.lineTools && typeof parsed.lineTools === 'object' ? parsed.lineTools : {},
        };
    } catch (error) {
        console.warn('[tradingview-local-save-load] Failed to read layouts:', error);
        return emptyStore();
    }
}

function persistStore(store: LayoutStore): void {
    if (typeof window === 'undefined') {
        return;
    }
    const write = (next: LayoutStore) => {
        window.localStorage.setItem(TRADINGVIEW_LAYOUTS_STORAGE_KEY, JSON.stringify(next));
    };
    try {
        write(store);
        return;
    } catch (error) {
        console.warn('[tradingview-local-save-load] Storage full, pruning oldest charts:', error);
    }
    const pruned = { ...store, charts: [...store.charts] };
    pruned.charts.sort((a, b) => a.timestamp - b.timestamp);
    while (pruned.charts.length > 1) {
        pruned.charts.shift();
        try {
            write(pruned);
            store.charts = pruned.charts;
            return;
        } catch {
            // keep pruning
        }
    }
    console.warn('[tradingview-local-save-load] Unable to persist chart layouts');
}

function nextChartId(charts: StoredChart[]): string {
    const numericIds = charts.map(chart => Number(chart.id)).filter(id => Number.isFinite(id));
    return String((numericIds.length ? Math.max(...numericIds) : 0) + 1);
}

function lineToolsKey(layoutId: string | undefined, chartId: string | number): string {
    return `${layoutId ?? 'default'}:${String(chartId)}`;
}

/**
 * TradingView save/load adapter backed by localStorage.
 * Named layouts, indicator templates, and drawing templates stay on this device.
 */
export function createLocalSaveLoadAdapter(): IExternalSaveLoadAdapter {
    return {
        getAllCharts(): Promise<ChartMetaInfo[]> {
            return Promise.resolve(
                readStore().charts.map(chart => ({
                    id: chart.id,
                    name: chart.name,
                    symbol: chart.symbol,
                    resolution: chart.resolution as ResolutionString,
                    timestamp: chart.timestamp,
                }))
            );
        },

        removeChart(id: string | number): Promise<void> {
            const store = readStore();
            store.charts = store.charts.filter(chart => String(chart.id) !== String(id));
            persistStore(store);
            return Promise.resolve();
        },

        saveChart(chartData: ChartData): Promise<string | number> {
            const store = readStore();
            const timestamp = Math.floor(Date.now() / 1000);
            const existingIndex =
                chartData.id === undefined || chartData.id === null
                    ? -1
                    : store.charts.findIndex(chart => String(chart.id) === String(chartData.id));

            if (existingIndex >= 0) {
                const id = store.charts[existingIndex].id;
                store.charts[existingIndex] = {
                    id,
                    name: chartData.name,
                    symbol: chartData.symbol,
                    resolution: chartData.resolution,
                    content: chartData.content,
                    timestamp,
                };
                persistStore(store);
                return Promise.resolve(id);
            }

            const id = nextChartId(store.charts);
            store.charts.push({
                id,
                name: chartData.name,
                symbol: chartData.symbol,
                resolution: chartData.resolution,
                content: chartData.content,
                timestamp,
            });
            persistStore(store);
            return Promise.resolve(id);
        },

        getChartContent(chartId: number | string): Promise<string> {
            const chart = readStore().charts.find(item => String(item.id) === String(chartId));
            if (!chart) {
                return Promise.reject(new Error(`Chart ${chartId} not found`));
            }
            return Promise.resolve(chart.content);
        },

        getAllStudyTemplates(): Promise<StudyTemplateMetaInfo[]> {
            return Promise.resolve(readStore().studyTemplates.map(({ name }) => ({ name })));
        },

        removeStudyTemplate(studyTemplateInfo: StudyTemplateMetaInfo): Promise<void> {
            const store = readStore();
            store.studyTemplates = store.studyTemplates.filter(
                template => template.name !== studyTemplateInfo.name
            );
            persistStore(store);
            return Promise.resolve();
        },

        saveStudyTemplate(studyTemplateData: StudyTemplateData): Promise<void> {
            const store = readStore();
            const existing = store.studyTemplates.findIndex(
                template => template.name === studyTemplateData.name
            );
            if (existing >= 0) {
                store.studyTemplates[existing] = studyTemplateData;
            } else {
                store.studyTemplates.push(studyTemplateData);
            }
            persistStore(store);
            return Promise.resolve();
        },

        getStudyTemplateContent(studyTemplateInfo: StudyTemplateMetaInfo): Promise<string> {
            const template = readStore().studyTemplates.find(
                item => item.name === studyTemplateInfo.name
            );
            if (!template) {
                return Promise.reject(
                    new Error(`Study template ${studyTemplateInfo.name} not found`)
                );
            }
            return Promise.resolve(template.content);
        },

        getDrawingTemplates(toolName: string): Promise<string[]> {
            return Promise.resolve(
                readStore()
                    .drawingTemplates.filter(template => template.toolName === toolName)
                    .map(template => template.name)
            );
        },

        loadDrawingTemplate(toolName: string, templateName: string): Promise<string> {
            const template = readStore().drawingTemplates.find(
                item => item.toolName === toolName && item.name === templateName
            );
            if (!template) {
                return Promise.reject(new Error(`Drawing template ${templateName} not found`));
            }
            return Promise.resolve(template.content);
        },

        removeDrawingTemplate(toolName: string, templateName: string): Promise<void> {
            const store = readStore();
            store.drawingTemplates = store.drawingTemplates.filter(
                template => !(template.toolName === toolName && template.name === templateName)
            );
            persistStore(store);
            return Promise.resolve();
        },

        saveDrawingTemplate(
            toolName: string,
            templateName: string,
            content: string
        ): Promise<void> {
            const store = readStore();
            const existing = store.drawingTemplates.findIndex(
                template => template.toolName === toolName && template.name === templateName
            );
            const next = { toolName, name: templateName, content };
            if (existing >= 0) {
                store.drawingTemplates[existing] = next;
            } else {
                store.drawingTemplates.push(next);
            }
            persistStore(store);
            return Promise.resolve();
        },

        getChartTemplateContent(templateName: string): Promise<ChartTemplate> {
            const template = readStore().chartTemplates.find(item => item.name === templateName);
            if (!template) {
                return Promise.reject(new Error(`Chart template ${templateName} not found`));
            }
            return Promise.resolve({ content: template.content });
        },

        getAllChartTemplates(): Promise<string[]> {
            return Promise.resolve(readStore().chartTemplates.map(template => template.name));
        },

        saveChartTemplate(newName: string, theme: ChartTemplateContent): Promise<void> {
            const store = readStore();
            const existing = store.chartTemplates.findIndex(template => template.name === newName);
            if (existing >= 0) {
                store.chartTemplates[existing] = { name: newName, content: theme };
            } else {
                store.chartTemplates.push({ name: newName, content: theme });
            }
            persistStore(store);
            return Promise.resolve();
        },

        removeChartTemplate(templateName: string): Promise<void> {
            const store = readStore();
            store.chartTemplates = store.chartTemplates.filter(
                template => template.name !== templateName
            );
            persistStore(store);
            return Promise.resolve();
        },

        saveLineToolsAndGroups(
            layoutId: string | undefined,
            chartId: string | number,
            state: LineToolsAndGroupsState
        ): Promise<void> {
            const store = readStore();
            store.lineTools[lineToolsKey(layoutId, chartId)] = {
                symbol: state.symbol,
                sources: state.sources ? Object.fromEntries(state.sources) : null,
                groups: state.groups ? Object.fromEntries(state.groups) : {},
            };
            persistStore(store);
            return Promise.resolve();
        },

        loadLineToolsAndGroups(
            layoutId: string | undefined,
            chartId: string | number,
            _requestType: LineToolsAndGroupsLoadRequestType,
            _requestContext: LineToolsAndGroupsLoadRequestContext
        ): Promise<Partial<LineToolsAndGroupsState> | null> {
            const stored = readStore().lineTools[lineToolsKey(layoutId, chartId)];
            if (!stored || typeof stored !== 'object') {
                return Promise.resolve(null);
            }
            const record = stored as {
                symbol?: string;
                sources?: Record<string, unknown> | null;
                groups?: Record<string, unknown>;
            };
            return Promise.resolve({
                symbol: record.symbol,
                sources: record.sources ? new Map(Object.entries(record.sources)) : null,
                groups: new Map(Object.entries(record.groups ?? {})),
            } as Partial<LineToolsAndGroupsState>);
        },
    };
}
