'use client';

import { PriceAlert, PushSubscriptionData, SubnetScreenerItem } from '@/types';
import { subscribeToPriceAlerts, updatePriceAlerts, deleteAlert } from './tao-api-service';
import { env } from '@/lib/env';

const ALERTS_STORAGE_KEY = 'tao-price-alerts';

/**
 * Read VAPID key lazily at call time (not module-load time).
 */
function getVapidPublicKey(): string | undefined {
    return env('NEXT_PUBLIC_VAPID_PUBLIC_KEY');
}

// Helper function to get current value for a metric from subnet data
function getCurrentValue(subnet: SubnetScreenerItem, metric: PriceAlert['metric']): number {
    switch (metric) {
        case 'price':
            return subnet.price;
        case 'total_volume_pct_change':
            return subnet.total_volume_pct_change;
        case 'price_1h_pct_change':
            return subnet.price_1h_pct_change;
        case 'price_1d_pct_change':
            return subnet.price_1d_pct_change;
        case 'ath_60d':
            return subnet.ath_60d;
        case 'atl_60d':
            return subnet.atl_60d;
        default:
            return 0;
    }
}

// Helper function to get metric display name
function getMetricDisplayName(metric: PriceAlert['metric']): string {
    switch (metric) {
        case 'price':
            return 'Price';
        case 'total_volume_pct_change':
            return 'Volume Change';
        case 'price_1h_pct_change':
            return '1H Price Change';
        case 'price_1d_pct_change':
            return '24H Price Change';
        case 'ath_60d':
            return '60D High';
        case 'atl_60d':
            return '60D Low';
        default:
            return 'Unknown';
    }
}

// Helper function to get metric unit
function getMetricUnit(metric: PriceAlert['metric']): string {
    switch (metric) {
        case 'price':
        case 'ath_60d':
        case 'atl_60d':
            return 'TAO';
        case 'total_volume_pct_change':
        case 'price_1h_pct_change':
        case 'price_1d_pct_change':
            return '%';
        default:
            return '';
    }
}

// Helper function to check if metric requires special ATH/ATL logic
function isAthAtlMetric(metric: PriceAlert['metric']): boolean {
    return metric === 'ath_60d' || metric === 'atl_60d';
}

// Helper function to check if alert should trigger with custom ATH/ATL logic
function shouldTriggerAlert(
    alert: PriceAlert,
    currentValue: number,
    subnet: SubnetScreenerItem
): boolean {
    // For ATH/ATL metrics, we use custom logic
    if (isAthAtlMetric(alert.metric)) {
        const currentPrice = subnet.price;

        if (alert.metric === 'ath_60d') {
            // ATH alert: trigger when current price breaks above the 60d high
            return currentPrice > currentValue;
        } else if (alert.metric === 'atl_60d') {
            // ATL alert: trigger when current price breaks below the 60d low
            return currentPrice < currentValue;
        }
    }

    // For regular metrics, use standard above/below logic
    if (alert.condition === 'above') {
        return currentValue >= alert.targetValue;
    } else if (alert.condition === 'below') {
        return currentValue <= alert.targetValue;
    }

    return false;
}

export class PriceAlertManager {
    // Local storage management
    static getStoredAlerts(): PriceAlert[] {
        if (typeof window === 'undefined') return [];
        try {
            const stored = localStorage.getItem(ALERTS_STORAGE_KEY);
            return stored ? JSON.parse(stored) : [];
        } catch {
            return [];
        }
    }

    static saveAlertsToStorage(alerts: PriceAlert[]): void {
        if (typeof window === 'undefined') return;
        try {
            localStorage.setItem(ALERTS_STORAGE_KEY, JSON.stringify(alerts));
        } catch (error) {
            console.error('Failed to save alerts:', error);
        }
    }

    static createAlert(
        netuid: number,
        subnetName: string,
        metric: PriceAlert['metric'],
        condition: 'above' | 'below',
        targetValue: number
    ): PriceAlert {
        return {
            id: crypto.randomUUID(),
            netuid,
            subnetName,
            metric,
            condition,
            targetValue,
            isActive: true,
            isTriggered: false,
            createdAt: new Date().toISOString(),
        };
    }

    static addAlert(alert: PriceAlert): PriceAlert[] {
        const alerts = [...this.getStoredAlerts(), alert];
        this.saveAlertsToStorage(alerts);
        return alerts;
    }

    static updateAlert(alertId: string, updates: Partial<PriceAlert>): PriceAlert[] {
        const alerts = this.getStoredAlerts().map(alert =>
            alert.id === alertId ? { ...alert, ...updates } : alert
        );
        this.saveAlertsToStorage(alerts);
        return alerts;
    }

    static deleteAlert(alertId: string): PriceAlert[] {
        const alerts = this.getStoredAlerts().filter(alert => alert.id !== alertId);
        this.saveAlertsToStorage(alerts);
        return alerts;
    }

    static toggleAlert(alertId: string): PriceAlert[] {
        const alerts = this.getStoredAlerts().map(alert =>
            alert.id === alertId ? { ...alert, isActive: !alert.isActive } : alert
        );
        this.saveAlertsToStorage(alerts);
        return alerts;
    }

    // Push notification management
    static async requestNotificationPermission(): Promise<NotificationPermission> {
        if (!('Notification' in window)) {
            throw new Error('This browser does not support notifications');
        }

        if (Notification.permission !== 'default') {
            return Notification.permission;
        }

        return await Notification.requestPermission();
    }

    static async subscribeToNotifications(): Promise<PushSubscription> {
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
            throw new Error('Push notifications are not supported');
        }

        const vapidKey = getVapidPublicKey();

        // Validate VAPID key before proceeding
        if (!vapidKey) {
            throw new Error(
                'VAPID public key is not configured. Please check NEXT_PUBLIC_VAPID_PUBLIC_KEY environment variable.'
            );
        }

        if (vapidKey.length < 40) {
            throw new Error(
                `VAPID public key appears to be too short (${vapidKey.length} chars). Expected 87-88 characters.`
            );
        }

        const registration = await navigator.serviceWorker.ready;
        const existingSubscription = await registration.pushManager.getSubscription();
        let needsBackendUpdate = false;

        if (existingSubscription) {
            // Check if the subscription was created with the current VAPID key
            const storedVapidHash = localStorage.getItem('vapid-key-hash');
            const currentVapidHash = btoa(vapidKey).slice(0, 16); // Short hash for comparison

            if (storedVapidHash === currentVapidHash) {
                // Subscription was created with current VAPID key, validate it's still working
                try {
                    const p256dh = existingSubscription.getKey('p256dh');
                    const auth = existingSubscription.getKey('auth');

                    if (p256dh && auth && !existingSubscription.expirationTime) {
                        return existingSubscription;
                    }
                } catch (error) {
                    console.log('Existing subscription keys are invalid:', error);
                }
            } else {
                console.log('VAPID key has changed, refreshing subscription');
            }

            // Mark that we need to update backend since we're replacing subscription
            needsBackendUpdate = true;

            // Unsubscribe from old/invalid subscription
            try {
                await existingSubscription.unsubscribe();
            } catch (unsubscribeError) {
                console.warn('Failed to unsubscribe from old subscription:', unsubscribeError);
            }
        }

        // Create new subscription with current VAPID key
        try {
            const applicationServerKey = this.urlBase64ToUint8Array(vapidKey);

            const newSubscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: applicationServerKey as any,
            });

            // Store the VAPID key hash for future validation
            const currentVapidHash = btoa(vapidKey).slice(0, 16);
            localStorage.setItem('vapid-key-hash', currentVapidHash);

            // If we created a new subscription to replace a stale one, update the backend
            if (needsBackendUpdate) {
                try {
                    const alerts = this.getStoredAlerts();
                    if (alerts.length > 0) {
                        console.log('🔄 Updating backend with refreshed subscription');
                        await this.updateAlertsWithBackend(alerts);
                        console.log('✅ Backend updated with new subscription');
                    }
                } catch (error) {
                    console.error('❌ Failed to update backend with new subscription:', error);
                }
            }

            return newSubscription;
        } catch (error) {
            console.error('❌ Failed to create push subscription:', error);

            if (error instanceof Error) {
                if (error.message.includes('applicationServerKey')) {
                    throw new Error(
                        `Invalid VAPID key format: ${error.message}. Please check the NEXT_PUBLIC_VAPID_PUBLIC_KEY environment variable.`
                    );
                } else if (error.name === 'NotSupportedError') {
                    throw new Error(
                        'Push notifications are not supported by this browser or are disabled'
                    );
                } else if (error.name === 'NotAllowedError') {
                    throw new Error('Push notification permission was denied');
                } else if (error.name === 'InvalidStateError') {
                    throw new Error('Service worker is in an invalid state');
                } else {
                    throw new Error(`Push notification registration failed: ${error.message}`);
                }
            }

            throw new Error('Push notification registration failed with unknown error');
        }
    }

    static async unsubscribeFromNotifications(): Promise<boolean> {
        if (!('serviceWorker' in navigator)) return false;

        try {
            const registration = await navigator.serviceWorker.ready;
            const subscription = await registration.pushManager.getSubscription();
            return subscription ? await subscription.unsubscribe() : true;
        } catch {
            return false;
        }
    }

    static async resetPushSubscription(): Promise<void> {
        // Unsubscribe from existing subscription
        await this.unsubscribeFromNotifications();

        // Clear cached data including VAPID key hash
        if (typeof window !== 'undefined') {
            localStorage.removeItem('push-subscription-registered');
            localStorage.removeItem('vapid-key-hash');
        }

        // Wait for cleanup
        await new Promise(resolve => setTimeout(resolve, 1000));

        // Request permission and create new subscription
        const permission = await this.requestNotificationPermission();
        if (permission !== 'granted') {
            throw new Error('Notification permission denied');
        }

        const subscription = await this.subscribeToNotifications();

        // Re-register alerts with backend
        const alerts = this.getStoredAlerts();
        if (alerts.length > 0) {
            await this.registerAlertsWithBackend(alerts);
        }
    }

    // Test method to check if basic notifications work
    static async testBasicNotification(): Promise<boolean> {
        try {
            if (!('Notification' in window)) {
                console.error('Notifications not supported');
                return false;
            }

            if (Notification.permission !== 'granted') {
                console.error('Notification permission not granted');
                return false;
            }

            // Test basic browser notification
            const basicNotification = new Notification('Test Basic Notification', {
                body: 'If you see this, basic notifications work!',
                icon: '/icons/icon-192x192.png',
            });

            console.log('✅ Basic notification created');

            // Test service worker notification
            if ('serviceWorker' in navigator) {
                const registration = await navigator.serviceWorker.ready;
                await registration.showNotification('Test Service Worker Notification', {
                    body: 'If you see this, service worker notifications work!',
                    icon: '/icons/icon-192x192.png',
                    tag: 'test-sw-notification',
                });
                console.log('✅ Service worker notification created');
            }

            return true;
        } catch (error) {
            console.error('❌ Notification test failed:', error);
            return false;
        }
    }

    private static createSubscriptionData(
        subscription: PushSubscription,
        alerts: PriceAlert[]
    ): PushSubscriptionData {
        return {
            endpoint: subscription.endpoint,
            p256dh: btoa(
                String.fromCharCode(...Array.from(new Uint8Array(subscription.getKey('p256dh')!)))
            ),
            auth: btoa(
                String.fromCharCode(...Array.from(new Uint8Array(subscription.getKey('auth')!)))
            ),
            // Send ALL alerts (active and inactive) to enable proper state management
            // Backend will use differential updates to preserve alert history
            alerts: alerts,
        };
    }

    static async registerAlertsWithBackend(alerts: PriceAlert[]): Promise<void> {
        const subscription = await this.subscribeToNotifications();
        const subscriptionData = this.createSubscriptionData(subscription, alerts);

        const result = await subscribeToPriceAlerts(subscriptionData);
        if (!result.success) {
            throw new Error(result.message);
        }
    }

    static async updateAlertsWithBackend(alerts: PriceAlert[]): Promise<void> {
        const subscription = await this.subscribeToNotifications();
        const subscriptionData = this.createSubscriptionData(subscription, alerts);

        const result = await updatePriceAlerts(subscriptionData);
        if (!result.success) {
            throw new Error(result.message);
        }
    }

    static async deleteAlertFromBackend(alertId: string): Promise<void> {
        const subscription = await this.subscribeToNotifications();
        const endpoint = subscription.endpoint;

        const result = await deleteAlert(alertId, endpoint);
        if (!result.success) {
            throw new Error(result.message);
        }
    }

    private static urlBase64ToUint8Array(base64String: string): Uint8Array {
        const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
        const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
        const rawData = atob(base64);
        const outputArray = new Uint8Array(new ArrayBuffer(rawData.length));
        for (let i = 0; i < rawData.length; i++) {
            outputArray[i] = rawData.charCodeAt(i);
        }
        return outputArray;
    }

    static checkAlerts(alerts: PriceAlert[], subnets: SubnetScreenerItem[]): PriceAlert[] {
        return alerts.map(alert => {
            const subnet = subnets.find(s => s.netuid === alert.netuid);
            if (!subnet) return alert;

            const currentValue = getCurrentValue(subnet, alert.metric);
            const shouldTrigger =
                alert.isActive &&
                !alert.isTriggered &&
                shouldTriggerAlert(alert, currentValue, subnet);

            return shouldTrigger
                ? {
                      ...alert,
                      currentValue,
                      isTriggered: true,
                      triggeredAt: new Date().toISOString(),
                  }
                : { ...alert, currentValue };
        });
    }

    // Helper methods for UI
    static getMetricDisplayName = getMetricDisplayName;
    static getMetricUnit = getMetricUnit;
    static getCurrentValue = getCurrentValue;
}

// Expose PriceAlertManager on window for resetPushSubscription access
if (typeof window !== 'undefined') {
    (window as any).PriceAlertManager = PriceAlertManager;
}
