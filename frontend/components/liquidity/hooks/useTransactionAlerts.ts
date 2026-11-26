/**
 * Hook for managing transaction alerts
 * Handles alert state, display logic, and auto-dismissal
 */

import { useState } from 'react';
import type { Alert } from '../liquidity-dialog-types';

export function useTransactionAlerts() {
    const [alerts, setAlerts] = useState<Alert[]>([]);

    const showAlert = (type: 'success' | 'error' | 'warning', title: string, message: string) => {
        // Prevent duplicate alerts
        if (type === 'error') {
            const isCancellationError =
                message.toLowerCase().includes('cancel') || message === 'Cancelled';

            if (isCancellationError) {
                // For cancellation errors, remove existing cancellation errors first
                setAlerts(prev =>
                    prev.filter(
                        a =>
                            !(
                                a.type === 'error' &&
                                a.title === title &&
                                (a.message.toLowerCase().includes('cancel') ||
                                    a.message === 'Cancelled')
                            )
                    )
                );
            } else {
                // For other errors, check for exact duplicates
                const hasDuplicate = alerts.some(
                    a =>
                        a.isVisible &&
                        a.type === 'error' &&
                        a.title === title &&
                        a.message === message
                );

                if (hasDuplicate) {
                    return; // Don't add duplicate
                }
            }
        }

        const newAlert: Alert = {
            id: Date.now().toString(),
            type,
            title,
            message,
            isVisible: true,
        };

        setAlerts(prev => [...prev, newAlert]);

        // Auto-hide success alerts after 20 seconds
        if (type === 'success') {
            setTimeout(() => {
                setAlerts(prev =>
                    prev.map(alert =>
                        alert.id === newAlert.id ? { ...alert, isVisible: false } : alert
                    )
                );
            }, 20000);
        }
    };

    const hideAlert = (alertId: string) => {
        setAlerts(prev =>
            prev.map(alert => (alert.id === alertId ? { ...alert, isVisible: false } : alert))
        );
    };

    const clearTransactionAlerts = () => {
        setAlerts(prev =>
            prev.map(alert => {
                if (
                    alert.title.includes('Transaction') ||
                    alert.title.includes('Waiting') ||
                    alert.title.includes('Preparing') ||
                    alert.title.includes('Broadcasting') ||
                    alert.title.includes('Position') ||
                    alert.title.includes('Ready to Sign') ||
                    alert.title.includes('Optimizing')
                ) {
                    return { ...alert, isVisible: false };
                }
                return alert;
            })
        );
    };

    return {
        alerts,
        showAlert,
        hideAlert,
        clearTransactionAlerts,
    };
}
