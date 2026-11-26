'use client';

import { useState, useEffect } from 'react';
import { PriceAlert } from '@/types';
import { PriceAlertManager } from '@/lib/price-alerts';
import { useSubnetContext, useSubnetLiveRefresh } from '@/context/subnet-context';
import { CreateAlertModal } from '@/components/price-alerts/CreateAlertModal';
import { AlertCard } from '@/components/price-alerts/AlertCard';
import { NotificationPermissionBanner } from '@/components/price-alerts/NotificationPermissionBanner';
import { Button } from '@/components/ui/button';
import { FiPlus, FiBell, FiSmartphone, FiSunset } from 'react-icons/fi';
import { Card, CardContent } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export function PriceAlertsManager() {
    const [alerts, setAlerts] = useState<PriceAlert[]>([]);
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [notificationPermission, setNotificationPermission] =
        useState<NotificationPermission>('default');
    const [permissionChecked, setPermissionChecked] = useState(false);
    const [isRegistering, setIsRegistering] = useState(false);
    const { subnetScreenerItems } = useSubnetContext();
    useSubnetLiveRefresh();
    const [isMobile, setIsMobile] = useState(false);

    useEffect(() => {
        const handleResize = () => {
            setIsMobile(window.innerWidth < 768);
        };
        window.addEventListener('resize', handleResize);
        handleResize();
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    useEffect(() => {
        // Load alerts from localStorage on component mount
        setAlerts(PriceAlertManager.getStoredAlerts());

        // Check notification permission (client-only to avoid hydration mismatch)
        if ('Notification' in window) {
            setNotificationPermission(Notification.permission);
        }
        setPermissionChecked(true);
    }, []);

    useEffect(() => {
        // Update current prices and check for triggered alerts
        if (alerts.length > 0 && subnetScreenerItems.length > 0) {
            const updatedAlerts = PriceAlertManager.checkAlerts(alerts, subnetScreenerItems);
            if (JSON.stringify(updatedAlerts) !== JSON.stringify(alerts)) {
                setAlerts(updatedAlerts);
                PriceAlertManager.saveAlertsToStorage(updatedAlerts);
            }
        }
    }, [subnetScreenerItems, alerts]);

    const handleCreateAlert = async (alert: PriceAlert) => {
        const newAlerts = PriceAlertManager.addAlert(alert);
        setAlerts(newAlerts);
        setIsCreateModalOpen(false);

        // Register with backend if notifications are enabled
        if (notificationPermission === 'granted') {
            try {
                await PriceAlertManager.updateAlertsWithBackend(newAlerts);
            } catch (error) {
                console.error('Failed to register alert with backend:', error);
            }
        }
    };

    const handleUpdateAlert = async (alertId: string, updates: Partial<PriceAlert>) => {
        const newAlerts = PriceAlertManager.updateAlert(alertId, updates);
        setAlerts(newAlerts);

        // Update backend if notifications are enabled
        if (notificationPermission === 'granted') {
            try {
                await PriceAlertManager.updateAlertsWithBackend(newAlerts);
            } catch (error) {
                console.error('Failed to update alert with backend:', error);
            }
        }
    };

    const handleDeleteAlert = async (alertId: string) => {
        const newAlerts = PriceAlertManager.deleteAlert(alertId);
        setAlerts(newAlerts);

        // Delete from backend if notifications are enabled
        if (notificationPermission === 'granted') {
            try {
                await PriceAlertManager.deleteAlertFromBackend(alertId);
            } catch (error) {
                console.error('Failed to delete alert from backend:', error);
            }
        }
    };

    const handleToggleAlert = async (alertId: string) => {
        const newAlerts = PriceAlertManager.toggleAlert(alertId);
        setAlerts(newAlerts);

        // Update backend if notifications are enabled
        if (notificationPermission === 'granted') {
            try {
                await PriceAlertManager.updateAlertsWithBackend(newAlerts);
            } catch (error) {
                console.error('Failed to update alerts with backend:', error);
            }
        }
    };

    const handleEnableNotifications = async () => {
        try {
            setIsRegistering(true);
            const permission = await PriceAlertManager.requestNotificationPermission();
            setNotificationPermission(permission);

            if (permission === 'granted') {
                await PriceAlertManager.registerAlertsWithBackend(alerts);
            }
        } catch (error) {
            console.error('Failed to enable notifications:', error);
        } finally {
            setIsRegistering(false);
        }
    };

    const activeAlerts = alerts.filter(alert => alert.isActive);
    const triggeredAlerts = alerts.filter(alert => alert.isTriggered);
    const aboveAlerts = alerts.filter(alert => alert.condition === 'above');
    const belowAlerts = alerts.filter(alert => alert.condition === 'below');

    if (isMobile) {
        return (
            <div className="flex min-h-[60vh] w-full items-center justify-center px-2">
                <div className="flex w-full max-w-sm flex-col items-center rounded-xl border border-blue-300 bg-blue-950/20 p-6 shadow-lg">
                    <FiSmartphone className="mb-4 h-12 w-12 text-blue-400" />
                    <h2 className="mb-2 text-center text-2xl font-bold text-blue-300">
                        Not Supported
                    </h2>
                    <hr className="mb-4 w-2/3 border-blue-300" />
                    <p className="text-center font-mono text-base text-blue-200">
                        Price Alerts are not supported on mobile devices <em> (yet)</em>.
                        <br />
                        Please use a desktop browser to create and manage price alerts.
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-4 px-2 pb-24 sm:px-0">
            {/* Sunset Notice */}
            <Alert className="border-amber-500/50 bg-amber-500/10">
                <FiSunset className="h-4 w-4 text-amber-500" />
                <AlertTitle className="text-amber-500">Feature Sunsetting</AlertTitle>
                <AlertDescription className="text-amber-200/80">
                    Web-based price alerts are being phased out. We&apos;re launching native mobile
                    app support with push notifications soon. Stay tuned!
                </AlertDescription>
            </Alert>

            {/* Notification Permission Banner (hidden until permission is checked to avoid flash) */}
            {permissionChecked && notificationPermission !== 'granted' && (
                <NotificationPermissionBanner
                    permission={notificationPermission}
                    onEnable={handleEnableNotifications}
                    isRegistering={isRegistering}
                />
            )}

            {/* Header */}
            <div className="mt-2 mb-2 flex flex-col gap-1">
                <h2 className="hidden text-2xl font-bold md:block">Alerts</h2>
                <h3 className="text-xl font-bold md:hidden">Alerts</h3>
            </div>

            {/* Stats Cards - 5 cards in flexible layout */}
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                <Card className="p-2">
                    <div className="flex flex-col items-center">
                        <span className="text-muted-foreground text-xs">Total</span>
                        <span className="text-lg font-semibold">{alerts.length}</span>
                    </div>
                </Card>
                <Card className="p-2">
                    <div className="flex flex-col items-center">
                        <span className="text-muted-foreground text-xs">Active</span>
                        <span className="text-lg font-semibold text-green-600">
                            {activeAlerts.length}
                        </span>
                    </div>
                </Card>
                <Card className="p-2">
                    <div className="flex flex-col items-center">
                        <span className="text-muted-foreground text-xs">Triggered</span>
                        <span className="text-lg font-semibold text-orange-600">
                            {triggeredAlerts.length}
                        </span>
                    </div>
                </Card>
                <Card className="p-2">
                    <div className="flex flex-col items-center">
                        <span className="text-muted-foreground text-xs">Above</span>
                        <span className="text-lg font-semibold text-blue-600">
                            {aboveAlerts.length}
                        </span>
                    </div>
                </Card>
                <Card className="p-2">
                    <div className="flex flex-col items-center">
                        <span className="text-muted-foreground text-xs">Below</span>
                        <span className="text-lg font-semibold text-purple-600">
                            {belowAlerts.length}
                        </span>
                    </div>
                </Card>
            </div>

            {/* Alerts List */}
            {alerts.length === 0 ? (
                <Card>
                    <CardContent className="py-10 text-center">
                        <FiBell className="text-muted-foreground mx-auto mb-2 h-10 w-10" />
                        <h3 className="mb-1 text-base font-semibold">No price alerts yet</h3>
                        <p className="text-muted-foreground mb-3 text-sm">
                            Create your first alert to get notified when important movements occur
                        </p>
                        <Button onClick={() => setIsCreateModalOpen(true)} className="w-full">
                            <FiPlus className="mr-1 h-4 w-4" />
                            Create Alert
                        </Button>
                    </CardContent>
                </Card>
            ) : (
                <div className="flex flex-col gap-3">
                    {alerts.map(alert => (
                        <AlertCard
                            key={alert.id}
                            alert={alert}
                            onUpdate={handleUpdateAlert}
                            onDelete={handleDeleteAlert}
                            onToggle={handleToggleAlert}
                        />
                    ))}
                </div>
            )}

            {/* Sticky Create Alert Button for mobile */}
            <div className="fixed right-0 bottom-4 left-0 z-20 flex justify-center sm:static sm:justify-end">
                <Button
                    onClick={() => setIsCreateModalOpen(true)}
                    className="w-[90vw] max-w-xs sm:w-auto"
                >
                    <FiPlus className="mr-1 h-4 w-4" />
                    Create Alert
                </Button>
            </div>

            {/* Create Alert Modal */}
            <CreateAlertModal
                isOpen={isCreateModalOpen}
                onClose={() => setIsCreateModalOpen(false)}
                onCreateAlert={handleCreateAlert}
                subnets={subnetScreenerItems}
            />
        </div>
    );
}
