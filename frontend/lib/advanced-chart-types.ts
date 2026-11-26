/**
 * TAOApp's integration contracts for the optional advanced chart provider.
 * These describe only the data and operations used by this application; the
 * separately licensed provider implementation and its declarations are excluded.
 */
export type ResolutionString = string;
export type LanguageCode = string;
export type Timezone = string;
export type EntityId = string;

export interface Bar {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
}

export interface LibrarySymbolInfo {
    ticker?: string;
    name: string;
    description: string;
    type: string;
    session: string;
    timezone: Timezone;
    exchange: string;
    listed_exchange: string;
    minmov: number;
    pricescale: number;
    has_intraday?: boolean;
    volume_precision?: number;
    format: string;
}

export interface PeriodParams {
    from: number;
    to: number;
    countBack: number;
    firstDataRequest: boolean;
}

export type HistoryCallback = (
    bars: Bar[],
    metadata: { noData: boolean; nextTime?: number }
) => void;
export type SubscribeBarsCallback = (bar: Bar) => void;
export type ResolveCallback = (symbol: LibrarySymbolInfo) => void;
export type SearchSymbolsCallback = (symbols: object[]) => void;

export interface IBasicDataFeed {
    onReady(callback: (configuration: object) => void): void;
    searchSymbols(
        input: string,
        exchange: string,
        type: string,
        callback: SearchSymbolsCallback
    ): void;
    resolveSymbol(
        symbol: string,
        resolved: ResolveCallback,
        failed: (reason: string) => void,
        extension?: unknown
    ): void;
    getBars(
        symbol: LibrarySymbolInfo,
        resolution: ResolutionString,
        period: PeriodParams,
        received: HistoryCallback,
        failed: (reason: string) => void
    ): void;
    subscribeBars(
        symbol: LibrarySymbolInfo,
        resolution: ResolutionString,
        received: SubscribeBarsCallback,
        subscription: string,
        reset: () => void
    ): void;
    unsubscribeBars(subscription: string): void;
}

export interface ChartData {
    id?: string | number;
    name: string;
    symbol: string;
    resolution: ResolutionString;
    content: string;
    timestamp?: number;
}
export type ChartMetaInfo = Omit<ChartData, 'content'> & { id: string | number; timestamp: number };
export type ChartTemplateContent = object;
export interface ChartTemplate {
    content: ChartTemplateContent;
}
export interface StudyTemplateMetaInfo {
    name: string;
}
export interface StudyTemplateData extends StudyTemplateMetaInfo {
    content: string;
}
export interface LineToolsAndGroupsState {
    symbol?: string;
    sources: Map<string, unknown> | null;
    groups: Map<string, unknown>;
}
export type LineToolsAndGroupsLoadRequestType = string;
export type LineToolsAndGroupsLoadRequestContext = object;

export interface IExternalSaveLoadAdapter {
    getAllCharts(): Promise<ChartMetaInfo[]>;
    removeChart(id: string | number): Promise<void>;
    saveChart(chart: ChartData): Promise<string | number>;
    getChartContent(id: string | number): Promise<string>;
    getAllStudyTemplates(): Promise<StudyTemplateMetaInfo[]>;
    removeStudyTemplate(template: StudyTemplateMetaInfo): Promise<void>;
    saveStudyTemplate(template: StudyTemplateData): Promise<void>;
    getStudyTemplateContent(template: StudyTemplateMetaInfo): Promise<string>;
    getDrawingTemplates(tool: string): Promise<string[]>;
    loadDrawingTemplate(tool: string, name: string): Promise<string>;
    removeDrawingTemplate(tool: string, name: string): Promise<void>;
    saveDrawingTemplate(tool: string, name: string, content: string): Promise<void>;
    getChartTemplateContent(name: string): Promise<ChartTemplate>;
    getAllChartTemplates(): Promise<string[]>;
    saveChartTemplate(name: string, content: ChartTemplateContent): Promise<void>;
    removeChartTemplate(name: string): Promise<void>;
    saveLineToolsAndGroups(
        layout: string | undefined,
        chart: string | number,
        state: LineToolsAndGroupsState
    ): Promise<void>;
    loadLineToolsAndGroups(
        layout: string | undefined,
        chart: string | number,
        type: LineToolsAndGroupsLoadRequestType,
        context: LineToolsAndGroupsLoadRequestContext
    ): Promise<Partial<LineToolsAndGroupsState> | null>;
}

export interface ChartingLibraryWidgetOptions {
    symbol: string;
    datafeed: IBasicDataFeed;
    interval: ResolutionString;
    container: HTMLElement;
    library_path?: string;
    locale?: LanguageCode;
    theme?: string;
    timezone?: Timezone;
    auto_save_delay?: number;
    disabled_features?: string[];
    enabled_features?: string[];
    save_load_adapter?: IExternalSaveLoadAdapter;
    client_id?: string;
    user_id?: string;
    saved_data?: object;
    fullscreen?: boolean;
    autosize?: boolean;
    time_frames?: { text: string; resolution: ResolutionString; description: string }[];
    overrides?: Record<string, unknown>;
}

interface ChartEvent<T> {
    subscribe(context: null, callback: (event: T) => void): void;
    unsubscribe(context: null, callback: (event: T) => void): void;
}
export interface CrossHairMovedEventParams {
    time: number;
    price: number;
    offsetX?: number;
    offsetY?: number;
}
export interface CreateShapeOptions<T = object> {
    shape: string;
    lock?: boolean;
    disableSave?: boolean;
    disableUndo?: boolean;
    disableSelection?: boolean;
    showInObjectsTree?: boolean;
    zOrder?: string;
    icon?: number;
    overrides?: T;
}
export interface IChartWidgetApi {
    resolution(): ResolutionString;
    onIntervalChanged(): ChartEvent<ResolutionString>;
    dataReady(callback: () => void): boolean;
    crossHairMoved(): ChartEvent<CrossHairMovedEventParams>;
    removeEntity(id: EntityId): void;
    bringToFront(ids: EntityId[]): void;
    getShapeById(id: EntityId): { bringToFront(): void };
    createShape(
        point: { time: number; price: number },
        options: CreateShapeOptions
    ): Promise<EntityId | null>;
    getPanes(): {
        getMainSourcePriceScale(): {
            getVisiblePriceRange(): { from: number; to: number } | null;
        } | null;
    }[];
}
export interface IChartingLibraryWidget {
    activeChart(): IChartWidgetApi;
    onChartReady(callback: () => void): void;
    save(callback: (state: object) => void): void;
    remove(): void;
    subscribe(event: 'onAutoSaveNeeded', callback: () => void): void;
    subscribe(event: 'drawing_event', callback: (id: EntityId, event: string) => void): void;
}
export type AdvancedChartWidgetConstructor = new (
    options: ChartingLibraryWidgetOptions
) => IChartingLibraryWidget;
