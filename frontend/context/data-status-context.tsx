'use client';

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { dataErrorMessage, logDataError } from '@/lib/data-error';

/**
 * App-wide bag of load failures. Used to disable financial actions while a
 * source they depend on is missing. Each UI component that failed is
 * responsible for showing its own abstract user copy; this bag does not
 * render anything.
 *
 * Actions and state are split so reporting a failure does not retrigger
 * effects that only need `report` / `clear`.
 */
type DataStatusActions = {
    report: (source: string, error: unknown) => void;
    clear: (source: string) => void;
};

type DataStatusState = {
    messages: string[];
    isUnavailable: (source: string) => boolean;
};

const DataStatusActionsContext = createContext<DataStatusActions | null>(null);
const DataStatusStateContext = createContext<DataStatusState | null>(null);

export function useDataStatusActions() {
    return useContext(DataStatusActionsContext);
}

export function useDataStatus() {
    const actions = useContext(DataStatusActionsContext);
    const state = useContext(DataStatusStateContext);
    if (!actions || !state) {
        throw new Error('useDataStatus must be used within a DataStatusProvider');
    }
    return { ...actions, ...state };
}

/** Safe to call from trees that may sit outside the provider (tests, landing). */
export function useOptionalDataStatus() {
    const actions = useContext(DataStatusActionsContext);
    const state = useContext(DataStatusStateContext);
    if (!actions || !state) return null;
    return { ...actions, ...state };
}

export function DataStatusProvider({ children }: { children: React.ReactNode }) {
    const [bySource, setBySource] = useState<Record<string, string>>({});

    const report = useCallback((source: string, error: unknown) => {
        if (typeof error !== 'string') logDataError(error, source);
        const message =
            typeof error === 'string' && error.length > 0 ? error : dataErrorMessage(error, source);
        setBySource(prev => (prev[source] === message ? prev : { ...prev, [source]: message }));
    }, []);

    const clear = useCallback((source: string) => {
        setBySource(prev => {
            if (!(source in prev)) return prev;
            const next = { ...prev };
            delete next[source];
            return next;
        });
    }, []);

    const actions = useMemo(() => ({ report, clear }), [report, clear]);

    const state = useMemo(
        () => ({
            messages: Object.values(bySource),
            isUnavailable: (source: string) => source in bySource,
        }),
        [bySource]
    );

    return (
        <DataStatusActionsContext.Provider value={actions}>
            <DataStatusStateContext.Provider value={state}>
                {children}
            </DataStatusStateContext.Provider>
        </DataStatusActionsContext.Provider>
    );
}
