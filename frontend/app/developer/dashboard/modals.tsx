import { useState, useEffect } from 'react';
import posthog from 'posthog-js';
import { usePlausible } from 'next-plausible';
import {
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { FiKey, FiPackage, FiCopy, FiCheckCircle, FiPlus, FiAlertCircle } from 'react-icons/fi';
import { SafeDialog, StatusIndicator } from './components';
import { PricingTiers } from '../PricingTiers';
import { Subscription, SUBSCRIPTION_PAYMENT_ADDRESS } from '@/types/subscriptions';
import { PaymentStatus, SubscriptionStep, ApiKey } from './types';
import { makeSubscriptionPayment } from '@/lib/subtensor-utils';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { FiGlobe, FiX } from 'react-icons/fi';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { DeveloperApiEvents } from '@/types/analytics';

type SubscriptionModalProps = {
    isOpen: boolean;
    onClose: () => void;
    onSuccess: () => void;
    availableSubscriptions: Subscription[];
    hasBasicTier: boolean;
    selectedAccount: any;
    allAccounts?: any[];
    initialKeyData?: {
        key: string;
        name: string;
    };
    initialStep?: SubscriptionStep;
};

export function SubscriptionModal({
    isOpen,
    onClose,
    onSuccess,
    availableSubscriptions,
    hasBasicTier,
    selectedAccount,
    allAccounts,
    initialKeyData,
    initialStep = 'select',
}: SubscriptionModalProps) {
    // State
    const [newApiKey, setNewApiKey] = useState('');
    const [keyName, setKeyName] = useState('');
    const [isCopied, setIsCopied] = useState(false);
    const [subscriptionStep, setSubscriptionStep] = useState<SubscriptionStep>(initialStep);
    const [pendingChanges, setPendingChanges] = useState<
        {
            effective_date: string;
            new_rate_limit: number;
            new_monthly_quota: number;
            change_type?: string;
        }[]
    >([]);
    const [selectedTier, setSelectedTier] = useState<string | null>(null);
    const [acceptedAttribution, setAcceptedAttribution] = useState(false);
    const [showAttributionWarning, setShowAttributionWarning] = useState(false);

    // Store the number of months per tier
    const [tierMonths, setTierMonths] = useState<Record<string, number>>({});

    // Payment state
    const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>('idle');
    const [paymentMessage, setPaymentMessage] = useState<string>('');

    const { api } = useSubtensorApi();
    const plausible = usePlausible<DeveloperApiEvents>();

    // Set initial key data if provided
    useEffect(() => {
        if (initialKeyData && isOpen) {
            setNewApiKey(initialKeyData.key);
            setKeyName(initialKeyData.name);
            setSubscriptionStep('showKey');
        }
    }, [initialKeyData, isOpen]);

    // Reset state when modal is opened
    useEffect(() => {
        if (isOpen) {
            if (!initialKeyData) {
                setSubscriptionStep(initialStep);
                setAcceptedAttribution(false);
            }
        }
    }, [isOpen, initialStep, initialKeyData]);

    // Helper function to get months for a tier
    const getMonthsForTier = (tierId: string) => {
        return tierMonths[tierId] || 1;
    };

    // Update months for a specific tier
    const updateMonthsForTier = (tierId: string, months: number) => {
        setTierMonths(prev => ({
            ...prev,
            [tierId]: months,
        }));
    };

    // Function to copy API key to clipboard
    const copyToClipboard = () => {
        navigator.clipboard.writeText(newApiKey);
        setIsCopied(true);
        setTimeout(() => setIsCopied(false), 2000);
    };

    // Function to activate subscription
    async function activateSubscription(subId: string, subName: string) {
        if (!api) return;
        // Verify attribution acceptance before proceeding
        if (!acceptedAttribution) {
            setShowAttributionWarning(true);
            return;
        }

        const months = getMonthsForTier(subId);

        try {
            // For free tier, directly call the subscribe endpoint
            if (subId === 'free') {
                await subscribeToTier(subId, subName, undefined, undefined, 1);
                return;
            }

            // Find the subscription plan details
            const plan = availableSubscriptions.find(s => s.id === subId);
            if (!plan) {
                throw new Error(`Invalid subscription plan: ${subId}`);
            }

            // Show processing UI
            setSubscriptionStep('processing');
            setPaymentStatus('idle');
            setPaymentMessage('Preparing payment...');

            // Calculate total payment amount based on months
            const totalAmount = plan.priceInTao * months;

            // Check if we have a selected wallet account
            if (!selectedAccount) {
                setPaymentStatus('error');
                setPaymentMessage('No wallet account selected. Please connect your wallet first.');
                throw new Error('No wallet account selected. Please connect your wallet first.');
            }

            try {
                const paymentResult = await makeSubscriptionPayment(
                    api,
                    SUBSCRIPTION_PAYMENT_ADDRESS,
                    totalAmount,
                    {
                        account: selectedAccount,
                        allAccounts,
                        onStatusChange: (status, message) => {
                            setPaymentStatus(status as PaymentStatus);
                            if (message) {
                                setPaymentMessage(message);
                            } else {
                                // OPTIMIZED: Default messages based on faster transaction flow
                                switch (status) {
                                    case 'preparing':
                                        setPaymentMessage('Optimizing transaction parameters...');
                                        break;
                                    case 'signing':
                                        setPaymentMessage(
                                            'Please approve the transaction in your wallet extension'
                                        );
                                        break;
                                    case 'broadcasting':
                                        setPaymentMessage(
                                            'Transaction sent to network - confirming in ~12 seconds...'
                                        );
                                        break;
                                    case 'inBlock':
                                        setPaymentMessage(
                                            'Payment in a block - waiting for finalization...'
                                        );
                                        break;
                                    case 'finalized':
                                        setPaymentMessage(
                                            'Payment successful! Creating your API key...'
                                        );
                                        break;
                                    case 'error':
                                        setPaymentMessage('Payment failed. Please try again.');
                                        break;
                                    default:
                                        setPaymentMessage('Processing payment...');
                                }
                            }
                        },
                    }
                );

                console.log('Payment successful!', paymentResult);

                // OPTIMIZATION: Update message to reflect faster processing
                setPaymentMessage('Payment confirmed! Creating API key...');

                // Now call the subscribe endpoint with payment proof
                await subscribeToTier(
                    subId,
                    subName,
                    paymentResult.txHash,
                    paymentResult.blockHash,
                    months
                );
            } catch (error) {
                console.error('Payment error:', error);
                setPaymentStatus('error');
                setPaymentMessage(
                    `Payment failed: ${error instanceof Error ? error.message : 'Unknown error'}`
                );
                // PostHog: Track subscription payment failed event
                posthog.capture('subscription_payment_failed', {
                    tier_id: subId,
                    tier_name: subName,
                    months: months,
                    error_message: error instanceof Error ? error.message : 'Unknown error',
                });
                plausible('subscription_payment_failed', {
                    props: {
                        tier_id: subId,
                        tier_name: subName,
                        months: months,
                        error_message: error instanceof Error ? error.message : 'Unknown error',
                    },
                });
                throw error;
            }
        } catch (error) {
            console.error('Error activating subscription:', error);
        }
    }

    // Helper function to call the subscribe API
    async function subscribeToTier(
        tierId: string,
        tierName: string,
        txHash?: string | number,
        blockHash?: string,
        months?: number
    ) {
        // Prepare the request payload
        const payload: any = {
            tier: tierId,
            months: months || 1,
        };

        // Add payment proof for paid plans
        if (txHash && blockHash) {
            payload.paymentTxHash = typeof txHash === 'string' ? txHash : undefined;
            payload.paymentBlockHash = blockHash;
        }

        const res = await fetch(`/api/developer/subscribe`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            credentials: 'include',
        });

        if (!res.ok) {
            const errorData = await res.json();
            throw new Error(errorData.error || 'Failed to activate subscription');
        }

        const data = await res.json();

        // PostHog: Track API key created event (conversion event)
        posthog.capture('api_key_created', {
            tier_id: tierId,
            tier_name: tierName,
            months: months || 1,
            is_paid: tierId !== 'free',
        });
        plausible('api_key_created', {
            props: {
                tier_id: tierId,
                tier_name: tierName,
                months: months || 1,
                is_paid: tierId !== 'free',
            },
        });

        // Show the new API key in the modal
        setNewApiKey(data.key);
        setKeyName(`${tierName} API Key`);
        setSubscriptionStep('showKey');

        // Optionally fetch plan-status for the new key to surface any scheduled change
        if (data.key_id) {
            try {
                const statusRes = await fetch(`/api/developer/keys/${data.key_id}/plan-status`, {
                    credentials: 'include',
                });
                if (statusRes.ok) {
                    const { status } = await statusRes.json();
                    setPendingChanges(status.pending_plan_changes || []);
                }
            } catch {}
        }

        // Trigger the success callback to refresh keys list
        onSuccess();
    }

    // Function to handle modal state
    const handleClose = () => {
        onClose();

        // Reset state after a short delay to allow for animation
        setTimeout(() => {
            setSubscriptionStep('select');
            setTierMonths({});
            // Reset other state values
            if (initialKeyData) {
                setNewApiKey('');
                setKeyName('');
            }
        }, 300);
    };

    // Selecting appropriate modal content based on step
    let modalContent;

    if (subscriptionStep === 'select') {
        modalContent = (
            <>
                <DialogHeader>
                    <DialogTitle className="flex items-center text-xl">
                        <FiPackage className="size-icon-sm mr-2" /> Choose a Plan
                    </DialogTitle>
                    <DialogDescription>Select a plan for your API key</DialogDescription>
                </DialogHeader>

                <PricingTiers plans={availableSubscriptions}>
                    {sub => (
                        <>
                            {sub.id !== 'free' && (
                                <div className="mt-4">
                                    <label className="text-muted-foreground mb-2 block text-sm">
                                        Duration
                                    </label>
                                    <Select
                                        value={getMonthsForTier(sub.id).toString()}
                                        onValueChange={value => {
                                            updateMonthsForTier(sub.id, parseInt(value));
                                        }}
                                    >
                                        <SelectTrigger className="w-full">
                                            <SelectValue placeholder="Select months" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="1">1 month</SelectItem>
                                            <SelectItem value="3">3 months</SelectItem>
                                            <SelectItem value="6">6 months</SelectItem>
                                            <SelectItem value="12">12 months</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    {getMonthsForTier(sub.id) > 1 && (
                                        <div className="mt-2 flex justify-between text-sm">
                                            <span>Total:</span>
                                            <span className="font-medium">
                                                {(
                                                    sub.priceInTao * getMonthsForTier(sub.id)
                                                ).toFixed(3)}{' '}
                                                TAO
                                            </span>
                                        </div>
                                    )}
                                </div>
                            )}
                            <Button
                                className="mt-4 w-full"
                                variant={sub.id === 'free' ? 'outline' : 'default'}
                                disabled={sub.id === 'free' && hasBasicTier}
                                onClick={() => {
                                    setSelectedTier(sub.id);
                                    activateSubscription(sub.id, sub.name);
                                }}
                            >
                                {sub.id === 'free'
                                    ? hasBasicTier
                                        ? 'Already Created'
                                        : 'Get Free Key'
                                    : 'Pay'}
                            </Button>
                        </>
                    )}
                </PricingTiers>

                <div className="mt-4 border-t pt-4">
                    <div className="space-y-3">
                        <div className="grid gap-1.5 leading-none">
                            <div className="text-sm leading-none font-medium">
                                Attribution Agreement
                            </div>
                            <p className="text-muted-foreground text-sm">
                                I agree to prominently display attribution in all applications,
                                services, or outputs utilizing this API in the form "Powered by
                                TAOApp API" in the UI footer, documentation, or API response. I
                                understand that failure to comply may result in revocation of API
                                access.
                            </p>
                        </div>
                        <Button
                            id="attribution-agreement"
                            onClick={() => setAcceptedAttribution(true)}
                            className=""
                            variant={acceptedAttribution ? 'secondary' : 'default'}
                            disabled={acceptedAttribution}
                        >
                            {acceptedAttribution ? (
                                <>
                                    <FiCheckCircle className="size-icon-md mr-2" /> Agreed
                                </>
                            ) : (
                                'I agree'
                            )}
                        </Button>
                    </div>
                </div>
            </>
        );
    } else if (subscriptionStep === 'processing') {
        modalContent = (
            <>
                <DialogHeader>
                    <DialogTitle className="flex items-center text-xl">
                        {paymentStatus === 'error' ? (
                            <FiAlertCircle className="size-icon-sm text-down mr-2" />
                        ) : (
                            <FiPackage className="size-icon-sm mr-2" />
                        )}
                        {paymentStatus === 'error' ? 'Payment Failed' : 'Processing'}
                    </DialogTitle>
                    <DialogDescription>
                        Your subscription payment is being processed
                    </DialogDescription>
                </DialogHeader>

                <StatusIndicator
                    status={
                        paymentStatus === 'error'
                            ? 'error'
                            : paymentStatus === 'finalized'
                              ? 'success'
                              : 'loading'
                    }
                    message={paymentMessage}
                />

                <DialogFooter className="flex flex-col gap-4 sm:flex-row sm:justify-between">
                    {paymentStatus === 'error' && (
                        <Button
                            onClick={handleClose}
                            className="order-1 w-full sm:order-2 sm:w-auto"
                            variant="outline"
                        >
                            Close
                        </Button>
                    )}
                </DialogFooter>
            </>
        );
    } else {
        // showKey step
        modalContent = (
            <>
                <DialogHeader>
                    <DialogTitle className="flex items-center text-xl">
                        <FiKey className="size-icon-sm mr-2" /> Your New API Key
                    </DialogTitle>
                    <DialogDescription>
                        Your {keyName} has been created successfully. Please copy and store this key
                        securely.
                    </DialogDescription>
                </DialogHeader>

                <div className="bg-muted my-4 rounded-md p-3 sm:p-4">
                    <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                        <code className="mb-2 w-full font-mono text-sm break-all select-all sm:mb-0">
                            {newApiKey}
                        </code>
                        <Button
                            size="sm"
                            variant="outline"
                            className="w-full flex-shrink-0 sm:w-auto"
                            onClick={copyToClipboard}
                        >
                            {isCopied ? (
                                <>
                                    <FiCheckCircle className="size-icon-md mr-2" /> Copied
                                </>
                            ) : (
                                <>
                                    <FiCopy className="size-icon-md mr-2" /> Copy
                                </>
                            )}
                        </Button>
                    </div>
                </div>

                <DialogFooter className="flex flex-col gap-4 sm:flex-row sm:justify-between">
                    <DialogDescription className="text-destructive order-2 font-semibold sm:order-1">
                        IMPORTANT: This key will only be shown once.
                    </DialogDescription>
                    <Button onClick={handleClose} className="order-1 w-full sm:order-2 sm:w-auto">
                        I've Saved My Key
                    </Button>
                    {pendingChanges.length > 0 && (
                        <div className="text-muted-foreground text-xs sm:ml-auto sm:text-right">
                            <div className="font-medium">Scheduled Plan Change</div>
                            {pendingChanges.map((c, idx) => (
                                <div key={idx}>
                                    {c.change_type === 'downgrade' ? 'Downgrade' : 'Upgrade'} to{' '}
                                    {c.new_rate_limit} rpm / {c.new_monthly_quota.toLocaleString()}{' '}
                                    req on {new Date(c.effective_date).toLocaleDateString()}
                                </div>
                            ))}
                        </div>
                    )}
                </DialogFooter>
            </>
        );
    }

    return (
        <>
            <SafeDialog open={isOpen} onClose={handleClose}>
                <DialogContent className="w-[95vw] max-w-4xl md:max-w-6xl">
                    {modalContent}
                </DialogContent>
            </SafeDialog>

            <SafeDialog
                open={showAttributionWarning}
                onClose={() => setShowAttributionWarning(false)}
            >
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <FiAlertCircle className="size-icon-lg text-warning" />
                            Attribution Required
                        </DialogTitle>
                        <DialogDescription>
                            You must accept the attribution requirements to continue. Press &quot;I
                            agree&quot; to proceed.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button onClick={() => setShowAttributionWarning(false)}>OK</Button>
                    </DialogFooter>
                </DialogContent>
            </SafeDialog>
        </>
    );
}

type CORSModalProps = {
    isOpen: boolean;
    onClose: () => void;
    apiKey: ApiKey;
    onUpdateCORSOrigins: (keyId: string, allowedOrigins: string[]) => Promise<boolean>;
};

export function CORSModal({ isOpen, onClose, apiKey, onUpdateCORSOrigins }: CORSModalProps) {
    // CORS origins management state
    const [corsOrigins, setCorsOrigins] = useState<string[]>(apiKey.allowed_origins || []);
    const [newOrigin, setNewOrigin] = useState('');
    const [corsLoading, setCorsLoading] = useState(false);
    const [validationError, setValidationError] = useState<string>('');

    // Validate CORS origin format
    const validateOrigin = (origin: string): string | null => {
        if (!origin.trim()) {
            return 'Origin cannot be empty';
        }

        const trimmedOrigin = origin.trim();

        // Check for wildcards
        if (trimmedOrigin === '*') {
            return 'Wildcard origins (*) are not allowed for security reasons';
        }

        if (trimmedOrigin.includes('*')) {
            return 'Wildcard patterns are not allowed in origins';
        }

        // Check for proper protocol
        if (!trimmedOrigin.startsWith('http://') && !trimmedOrigin.startsWith('https://')) {
            return 'Origin must start with http:// or https://';
        }

        // Check for duplicate
        if (corsOrigins.includes(trimmedOrigin)) {
            return 'Origin already exists';
        }

        return null;
    };

    // Handle adding a new CORS origin with validation
    const handleAddOrigin = () => {
        const error = validateOrigin(newOrigin);
        if (error) {
            setValidationError(error);
            return;
        }

        setCorsOrigins([...corsOrigins, newOrigin.trim()]);
        setNewOrigin('');
        setValidationError('');
    };

    // Handle input change with real-time validation
    const handleOriginInputChange = (value: string) => {
        setNewOrigin(value);

        // Clear validation error when user starts typing
        if (validationError) {
            setValidationError('');
        }

        // Show validation hints for common mistakes
        if (value.includes('*')) {
            setValidationError('Wildcard patterns (*) are not allowed');
        } else if (value && !value.startsWith('http://') && !value.startsWith('https://')) {
            setValidationError('Origin must start with http:// or https://');
        }
    };

    // Handle removing a CORS origin
    const handleRemoveOrigin = (originToRemove: string) => {
        setCorsOrigins(corsOrigins.filter(origin => origin !== originToRemove));
    };

    // Handle saving CORS origins
    const handleSaveCORSOrigins = async () => {
        setCorsLoading(true);
        try {
            const success = await onUpdateCORSOrigins(apiKey.key_id, corsOrigins);
            if (success) {
                onClose();
            }
        } finally {
            setCorsLoading(false);
        }
    };

    // Reset state when modal opens
    useEffect(() => {
        if (isOpen) {
            setCorsOrigins(apiKey.allowed_origins || []);
            setNewOrigin('');
            setValidationError('');
        }
    }, [isOpen, apiKey.allowed_origins]);

    return (
        <SafeDialog open={isOpen} onClose={onClose}>
            <DialogContent className="sm:max-w-[500px]">
                <DialogHeader>
                    <DialogTitle className="flex items-center">
                        <FiGlobe className="size-icon-sm mr-2" />
                        Manage CORS Origins
                    </DialogTitle>
                    <DialogDescription>
                        Configure allowed origins for Cross-Origin Resource Sharing (CORS) requests.
                        Add the domains that should be able to access your API from the browser.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    {/* Current origins */}
                    <div>
                        <Label className="text-sm font-medium">Allowed Origins</Label>
                        <div className="mt-2 space-y-2">
                            {corsOrigins.length === 0 ? (
                                <p className="text-muted-foreground text-sm">
                                    No CORS origins configured. Add origins below to enable browser
                                    access.
                                </p>
                            ) : (
                                corsOrigins.map((origin, index) => (
                                    <div key={index} className="flex items-center gap-2">
                                        <Badge variant="secondary" className="flex-1">
                                            {origin}
                                        </Badge>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => handleRemoveOrigin(origin)}
                                            className="h-6 w-6 p-0"
                                        >
                                            <FiX className="size-icon-md" />
                                        </Button>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>

                    {/* Add new origin */}
                    <div className="space-y-2">
                        <Label htmlFor="new-origin" className="text-sm font-medium">
                            Add New Origin
                        </Label>
                        <div className="space-y-2">
                            <div className="flex gap-2">
                                <Input
                                    id="new-origin"
                                    placeholder="https://example.com"
                                    value={newOrigin}
                                    onChange={e => handleOriginInputChange(e.target.value)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            handleAddOrigin();
                                        }
                                    }}
                                    className={validationError ? 'border-down' : ''}
                                />
                                <Button
                                    type="button"
                                    onClick={handleAddOrigin}
                                    size="sm"
                                    disabled={!!validationError || !newOrigin.trim()}
                                >
                                    Add
                                </Button>
                            </div>

                            {/* Validation error display */}
                            {validationError && (
                                <p className="text-down text-sm">{validationError}</p>
                            )}

                            {/* Help text */}
                            <p className="text-muted-foreground text-xs">
                                Specify exact domains like "https://example.com" or
                                "http://localhost:3000". Wildcards are not allowed for security
                                reasons.
                            </p>
                        </div>
                    </div>
                </div>

                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button type="button" onClick={handleSaveCORSOrigins} disabled={corsLoading}>
                        {corsLoading ? 'Saving...' : 'Save Origins'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </SafeDialog>
    );
}
