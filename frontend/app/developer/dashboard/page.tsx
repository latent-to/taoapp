'use client';

import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { subscriptionsArray } from '@/types/subscriptions';
import { useWallet } from '@/context/wallet-context';

// Import custom hooks
import { useAuthStatus, useApiKeys, useKeyStats, hasBasicTierKey } from './hooks';

// Import UI components
import { LoadingState, ErrorState } from './components';
import { ApiKeyCard } from './ApiKeyCard';
import { SubscriptionModal } from './modals';

export default function DeveloperDashboard() {
    // Auth hooks
    const { loading: authLoading, userAddress, error: authError, handleLogout } = useAuthStatus();

    // API keys state and hooks
    const {
        keys: apiKeys,
        loading: keysLoading,
        error: keysError,
        fetchKeys,
        regenerateKey,
        updateCORSOrigins,
    } = useApiKeys(userAddress);

    // Stats state
    const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
    const [selectedKey, setSelectedKey] = useState<string | null>(null);

    // Get stats for selected key
    const { stats: keyStats, loading: statsLoading, error: statsError } = useKeyStats(selectedKey);

    // State for key display modals
    const [showSubscriptionModal, setShowSubscriptionModal] = useState(false);

    // State for regenerated key
    const [regeneratedKeyData, setRegeneratedKeyData] = useState<
        { key: string; name: string } | undefined
    >(undefined);

    // Get the current wallet account
    const { selectedAccount, accounts: walletAccounts } = useWallet();

    // Toggle function for expanding/collapsing stats
    const toggleStats = (keyId: string) => {
        const isClosing = expandedKeys[keyId];
        const newExpandedState: Record<string, boolean> = {};

        if (!isClosing) {
            newExpandedState[keyId] = true;
            setSelectedKey(keyId);
        } else {
            setSelectedKey(null);
        }

        setExpandedKeys(newExpandedState);
    };

    // Function to show a key in the regeneration modal
    const handleRegenerateKey = async (keyId: string) => {
        const newKey = await regenerateKey(keyId);
        if (newKey) {
            // Store the regenerated key data and show the modal
            setRegeneratedKeyData({
                key: newKey,
                name: 'Regenerated API Key',
            });
            setShowSubscriptionModal(true);
        }
    };

    // Function to handle closing the subscription modal
    const handleCloseSubscriptionModal = () => {
        setShowSubscriptionModal(false);
        // Reset regenerated key data after modal is closed
        setTimeout(() => {
            setRegeneratedKeyData(undefined);
        }, 300);
    };

    // Show loading state
    if (authLoading) {
        return (
            <div className="container flex justify-center py-10">
                <div className="animate-pulse" aria-live="polite">
                    Verifying authentication...
                </div>
            </div>
        );
    }

    // Show auth error
    if (authError) {
        return (
            <div className="container flex justify-center py-10">
                <p className="text-red-500" aria-live="assertive">
                    {authError}
                </p>
            </div>
        );
    }

    return (
        <div className="w-full px-4 py-6 sm:px-6 md:py-8">
            <div className="mb-6 flex flex-col gap-2">
                <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
                    <h2 className="text-xl font-bold sm:text-2xl">Developer Dashboard</h2>

                    {userAddress && (
                        <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                            <div className="h-2 w-2 animate-pulse rounded-full bg-green-500"></div>
                            <span className="text-muted-foreground hidden sm:inline">
                                Connected:{' '}
                            </span>
                            <code className="bg-muted rounded px-2 py-1 font-mono text-xs break-all">
                                {userAddress.substring(0, 6)}...
                                {userAddress.substring(userAddress.length - 6)}
                            </code>
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={handleLogout}
                                className="ml-1 h-8 text-xs"
                            >
                                Logout
                            </Button>
                        </div>
                    )}
                </div>

                <p className="text-muted-foreground text-sm">
                    Manage your API keys and monitor their usage
                </p>
            </div>

            {/* API Keys Section */}
            <Card className="shadow-sm">
                <CardHeader className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
                    <div>
                        <CardTitle>Your API Keys</CardTitle>
                        <CardDescription>
                            API keys associated with your wallet address
                        </CardDescription>
                    </div>
                </CardHeader>
                <CardContent>
                    {keysLoading ? (
                        <LoadingState message="Loading API keys..." />
                    ) : keysError ? (
                        <ErrorState message={keysError} />
                    ) : apiKeys.length === 0 ? (
                        <div className="py-6 text-center">
                            <p className="text-muted-foreground">
                                No API keys found. New API keys are no longer available.
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            {apiKeys.map(key => (
                                <ApiKeyCard
                                    key={key.key_id}
                                    apiKey={key}
                                    isExpanded={!!expandedKeys[key.key_id]}
                                    selectedKey={selectedKey}
                                    stats={keyStats}
                                    statsLoading={statsLoading}
                                    statsError={statsError}
                                    onToggleStats={toggleStats}
                                    onRegenerateKey={handleRegenerateKey}
                                    onUpdateCORSOrigins={updateCORSOrigins}
                                />
                            ))}
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Subscription Modal */}
            <SubscriptionModal
                isOpen={showSubscriptionModal}
                onClose={handleCloseSubscriptionModal}
                onSuccess={fetchKeys}
                availableSubscriptions={subscriptionsArray}
                hasBasicTier={hasBasicTierKey(apiKeys)}
                selectedAccount={selectedAccount}
                allAccounts={walletAccounts}
                initialKeyData={regeneratedKeyData}
                initialStep={regeneratedKeyData ? 'showKey' : 'select'}
            />
        </div>
    );
}
