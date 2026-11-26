'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { getTop5DeregSubnets } from '@/lib/subtensor-utils';
import { FiLoader, FiArrowRightCircle } from 'react-icons/fi';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

const RISK_STYLES = [
    {
        border: 'border-red-500/80',
        bg: 'bg-red-900/55',
        hoverBg: 'hover:bg-red-900/70',
        hoverBorder: 'hover:border-red-400',
        shadow: 'hover:shadow-red-900/50',
    },
    {
        border: 'border-red-600/55',
        bg: 'bg-red-900/30',
        hoverBg: 'hover:bg-red-900/45',
        hoverBorder: 'hover:border-red-500/70',
        shadow: 'hover:shadow-red-900/35',
    },
    {
        border: 'border-red-700/35',
        bg: 'bg-red-900/15',
        hoverBg: 'hover:bg-red-900/25',
        hoverBorder: 'hover:border-red-600/50',
        shadow: 'hover:shadow-red-900/20',
    },
    {
        border: 'border-gray-700',
        bg: 'bg-gray-800/50',
        hoverBg: 'hover:bg-gray-800/70',
        hoverBorder: 'hover:border-gray-600',
        shadow: 'hover:shadow-gray-900/30',
    },
    {
        border: 'border-gray-700',
        bg: 'bg-gray-800/50',
        hoverBg: 'hover:bg-gray-800/70',
        hoverBorder: 'hover:border-gray-600',
        shadow: 'hover:shadow-gray-900/30',
    },
] as const;

interface DeregListProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function DeregList({ open, onOpenChange }: DeregListProps) {
    const [loading, setLoading] = useState(false);
    const [deregData, setDeregData] = useState<any>(null);
    const [error, setError] = useState<string | null>(null);
    const [retryCount, setRetryCount] = useState(0);
    const { api, isConnected: isSubtensorConnected, reconnect } = useSubtensorApi();
    const timeoutRef = useRef<NodeJS.Timeout | null>(null);

    const fetchDeregSubnets = async (retryAttempt = 0) => {
        setLoading(true);
        setError(null);

        if (!api) {
            setError(
                'Unable to connect to the network. Please check your connection and try again.'
            );
            setLoading(false);
            return;
        }

        if (!isSubtensorConnected) {
            if (retryAttempt < 3) {
                // Try to reconnect and retry after a delay
                try {
                    await reconnect();
                    const delay = Math.pow(2, retryAttempt) * 1000; // Exponential backoff
                    timeoutRef.current = setTimeout(() => {
                        setRetryCount(retryAttempt + 1);
                        fetchDeregSubnets(retryAttempt + 1);
                    }, delay);
                    return;
                } catch (reconnectError) {
                    console.error('Reconnection failed:', reconnectError);
                }
            }
            setError('Connection lost. Please refresh the page or try again in a few moments.');
            setLoading(false);
            return;
        }

        try {
            const data = await getTop5DeregSubnets(api);
            setDeregData(data);
            setRetryCount(0); // Reset retry count on success
        } catch (err: any) {
            const errorMessage = err.message || 'Unknown error occurred';
            if (
                (errorMessage.includes('WebSocket') || errorMessage.includes('WS Request')) &&
                retryAttempt < 3
            ) {
                // Retry with exponential backoff for WebSocket errors
                const delay = Math.pow(2, retryAttempt) * 1000;
                timeoutRef.current = setTimeout(() => {
                    setRetryCount(retryAttempt + 1);
                    fetchDeregSubnets(retryAttempt + 1);
                }, delay);
                return;
            }

            if (errorMessage.includes('WebSocket') || errorMessage.includes('WS Request')) {
                setError(
                    'Unable to load subnet data. Please check your internet connection and try again.'
                );
            } else {
                setError('Something went wrong while loading the data. Please try again.');
            }
            console.error('Error fetching dereg subnets:', err);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (open && api && isSubtensorConnected) {
            fetchDeregSubnets();
        }
    }, [open, api, isSubtensorConnected]);

    // Cleanup timeout on unmount or when dialog closes
    useEffect(() => {
        return () => {
            if (timeoutRef.current) {
                clearTimeout(timeoutRef.current);
                timeoutRef.current = null;
            }
        };
    }, []);

    // Clear timeout when dialog closes
    useEffect(() => {
        if (!open && timeoutRef.current) {
            clearTimeout(timeoutRef.current);
            timeoutRef.current = null;
        }
    }, [open]);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="mx-auto max-h-[90vh] max-w-[900px] overflow-y-auto sm:max-w-[900px]">
                <DialogHeader>
                    <DialogTitle className="text-xl font-bold">
                        Top 5 Subnets at Risk of Deregistration
                    </DialogTitle>
                    <DialogDescription className="sr-only">
                        Subnet deregistration information
                    </DialogDescription>
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                        Subnets older than 4 months, ranked by EMA price (lowest first). For more
                        info, read{' '}
                        <a
                            href="https://learnbittensor.org/concepts/dynamic-tao/subnet-deregistration"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-400 underline transition-colors hover:text-blue-300"
                        >
                            here
                        </a>
                    </p>
                </DialogHeader>

                <div className="space-y-4">
                    {loading && (
                        <div className="flex items-center justify-center py-8">
                            <FiLoader className="mr-2 h-6 w-6 animate-spin" />
                            <span>
                                Loading deregistration data...
                                {retryCount > 0 && ` (Retry ${retryCount}/3)`}
                            </span>
                        </div>
                    )}

                    {error && (
                        <div className="rounded-lg bg-red-50 p-6 text-center dark:bg-red-900/20">
                            <div className="mb-3 text-2xl">⚠️</div>
                            <div className="mb-2 text-lg font-semibold text-red-700 dark:text-red-300">
                                Oops! Something went wrong
                            </div>
                            <div className="mb-4 text-red-600 dark:text-red-400">{error}</div>
                            <Button
                                onClick={() => {
                                    setRetryCount(0);
                                    fetchDeregSubnets();
                                }}
                                variant="outline"
                                disabled={loading}
                                className="border-red-300 text-red-700 hover:bg-red-50 dark:border-red-700 dark:text-red-300 dark:hover:bg-red-900/30"
                            >
                                Try Again
                            </Button>
                        </div>
                    )}

                    {deregData && !loading && (
                        <div className="space-y-6">
                            {deregData.eligibleSubnets && deregData.eligibleSubnets.length > 0 && (
                                <div className="space-y-3">
                                    {deregData.eligibleSubnets.map((subnet: any, index: number) => {
                                        const registeredAt = parseInt(
                                            subnet.networkRegisteredAt.replace(/,/g, '')
                                        );
                                        const subnetName =
                                            subnet.subnetIdentity?.subnetName ||
                                            (Array.isArray(subnet.subnetName)
                                                ? String.fromCharCode(...subnet.subnetName)
                                                : subnet.subnetName);

                                        const style = RISK_STYLES[index] ?? RISK_STYLES[4];

                                        return (
                                            <Link
                                                key={subnet.netuid}
                                                href={`/subnets/${subnet.netuid}`}
                                                onClick={event => {
                                                    if (
                                                        event.metaKey ||
                                                        event.ctrlKey ||
                                                        event.shiftKey ||
                                                        event.button !== 0
                                                    ) {
                                                        return;
                                                    }
                                                    onOpenChange(false);
                                                }}
                                                className={`group block rounded-xl border p-4 transition-all hover:shadow-lg ${style.border} ${style.bg} ${style.hoverBg} ${style.hoverBorder} ${style.shadow}`}
                                            >
                                                <div className="flex items-center justify-between gap-4">
                                                    <div className="flex flex-1 items-center gap-4">
                                                        <div className="relative shrink-0">
                                                            <SubnetLogo
                                                                netuid={Number(subnet.netuid)}
                                                                size="lg"
                                                                className="!h-12 !w-12"
                                                            />
                                                            <span className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-gray-900 text-[10px] font-bold text-gray-300 ring-1 ring-gray-600">
                                                                {index + 1}
                                                            </span>
                                                        </div>
                                                        <div className="min-w-0 flex-1">
                                                            <div className="flex flex-wrap items-center gap-2">
                                                                <div
                                                                    className={`truncate text-base font-bold`}
                                                                >
                                                                    SN {subnet.netuid}: {subnetName}
                                                                </div>
                                                            </div>
                                                            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
                                                                <div>
                                                                    <span className="text-gray-500">
                                                                        EMA Price
                                                                    </span>
                                                                    <span className="ml-1.5 font-mono font-medium text-green-400">
                                                                        {subnet.emaPrice?.toFixed(
                                                                            7
                                                                        )}{' '}
                                                                        TAO
                                                                    </span>
                                                                </div>
                                                                <div>
                                                                    <span className="text-gray-500">
                                                                        Block
                                                                    </span>
                                                                    <span className="ml-1.5 text-gray-300">
                                                                        {registeredAt.toLocaleString()}
                                                                    </span>
                                                                </div>
                                                                <div>
                                                                    <span className="text-gray-500">
                                                                        Age
                                                                    </span>
                                                                    <span className="ml-1.5 text-gray-300">
                                                                        {(() => {
                                                                            const blocksPassed =
                                                                                deregData.currentBlockNumber -
                                                                                registeredAt;
                                                                            const secondsPassed =
                                                                                blocksPassed * 12;
                                                                            const daysPassed =
                                                                                Math.floor(
                                                                                    secondsPassed /
                                                                                        (24 *
                                                                                            60 *
                                                                                            60)
                                                                                );
                                                                            return `${daysPassed} days`;
                                                                        })()}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </div>
                                                    <FiArrowRightCircle className="h-5 w-5 shrink-0 text-gray-500 transition-colors group-hover:text-gray-300" />
                                                </div>
                                            </Link>
                                        );
                                    })}
                                </div>
                            )}

                            {deregData.eligibleSubnets &&
                                deregData.eligibleSubnets.length === 0 && (
                                    <div className="rounded-lg bg-green-50 p-8 text-center dark:bg-green-900/20">
                                        <div className="mb-2 text-2xl">🎉</div>
                                        <div className="mb-2 text-lg font-semibold text-green-700 dark:text-green-300">
                                            No Subnets at Risk
                                        </div>
                                    </div>
                                )}

                            <div className="flex justify-center pt-4">
                                <Button
                                    onClick={() => {
                                        setRetryCount(0);
                                        fetchDeregSubnets();
                                    }}
                                    variant="outline"
                                    disabled={loading}
                                    className="px-6"
                                >
                                    {loading ? 'Refreshing...' : 'Refresh Data'}
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
