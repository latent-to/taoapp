'use client';

import { createContext, useContext, useState, useCallback, ReactNode } from 'react';

interface TransactionDisplayContextType {
    showTransactions: boolean;
    toggleTransactions: () => void;
}

const TransactionDisplayContext = createContext<TransactionDisplayContextType | undefined>(
    undefined
);

export function TransactionDisplayProvider({ children }: { children: ReactNode }) {
    const [showTransactions, setShowTransactions] = useState(false);
    const toggleTransactions = useCallback(() => {
        setShowTransactions(show => !show);
    }, []);

    return (
        <TransactionDisplayContext.Provider value={{ showTransactions, toggleTransactions }}>
            {children}
        </TransactionDisplayContext.Provider>
    );
}

export function useTransactionDisplay() {
    const context = useContext(TransactionDisplayContext);
    if (context === undefined) {
        throw new Error('useTransactionDisplay must be used within a TransactionDisplayProvider');
    }
    return context;
}
