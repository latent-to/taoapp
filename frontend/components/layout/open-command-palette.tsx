'use client';

import { createContext, useContext } from 'react';

const OpenCommandPaletteContext = createContext<(() => void) | null>(null);

export function OpenCommandPaletteProvider({
    open,
    children,
}: {
    open: () => void;
    children: React.ReactNode;
}) {
    return (
        <OpenCommandPaletteContext.Provider value={open}>
            {children}
        </OpenCommandPaletteContext.Provider>
    );
}

export function useOpenCommandPalette() {
    const open = useContext(OpenCommandPaletteContext);
    if (!open) {
        throw new Error('useOpenCommandPalette must be used within MainLayout');
    }
    return open;
}
