'use client';

import { useState, useEffect } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/components/ui/dialog';
import { FiAlertCircle, FiInfo, FiCheckCircle, FiPlay } from 'react-icons/fi';
import { TransactionError } from '@/types';
import { getTransactionErrorsByOrderId } from '@/lib/tao-api-service';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { CopyableAddress } from '@/components/ui/copyable-address';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { formatTimestamp } from '@/lib/format-date';

interface TransactionErrorDialogProps {
    isOpen: boolean;
    onClose: () => void;
    orderId: string | null;
}

function getErrorTooltipMessage(errorMessage: string): React.ReactNode {
    const errorMessageLower = errorMessage.toLowerCase();
    if (errorMessageLower.includes('proxy relationship')) {
        return (
            <div className="min-w-[200px] px-1 py-1 text-xs text-zinc-100">
                <div>
                    The proxy account is{' '}
                    <span className="font-semibold text-red-300">not properly authorized</span> to
                    act on behalf of your account.
                </div>
                <div className="mt-2 font-semibold text-blue-300">How to fix:</div>
                <ul className="mb-3 list-inside list-disc space-y-0.5 pl-3">
                    <li>
                        Click on the green checkmark{' '}
                        <span className="inline align-middle">
                            <FiCheckCircle className="inline h-4 w-4 text-green-400" />
                        </span>{' '}
                        icon under the <b>TWAP</b> tab
                    </li>
                    <li>
                        Click on{' '}
                        <span className="font-semibold text-red-400 underline">Revoke</span> and
                        approve the transaction.
                    </li>
                    <li>Authorize the proxy again.</li>
                </ul>

                <div className="font-semibold text-blue-300">How to fix (Alternative):</div>
                <ul className="list-inside list-disc space-y-0.5 pl-3">
                    <li>
                        Resume the TWAP by clicking the{' '}
                        <span className="inline align-middle">
                            <FiPlay className="inline h-4 w-4 text-green-400" />
                        </span>{' '}
                        button
                    </li>
                </ul>
            </div>
        );
    }

    if (errorMessageLower.includes('the transaction has too low priority')) {
        return (
            <div className="min-w-[200px] px-1 py-1 text-xs text-zinc-100">
                <div className="mb-2">
                    This error implies that your TWAP transaction was rejected because another of
                    your pending transactions with the same nonce is already pending in the pool
                    (mempool).
                </div>
                <div className="mb-1 font-semibold text-blue-300">How to fix:</div>
                <ul className="list-inside list-disc space-y-0.5 pl-3">
                    <li>
                        Resume the TWAP by clicking the{' '}
                        <span className="inline align-middle">
                            <FiPlay className="inline h-4 w-4 text-green-400" />
                        </span>{' '}
                        button
                    </li>
                </ul>
            </div>
        );
    }

    if (errorMessageLower.includes('notenoughbalancetostake')) {
        return (
            <div className="min-w-[200px] px-1 py-1 text-xs text-zinc-100">
                <div className="mb-2">
                    Insufficient balance to stake. Perhaps you moved some TAO away after setting up
                    the TWAP?
                </div>
            </div>
        );
    }

    if (errorMessageLower.includes('inability to pay some fees')) {
        return (
            <div className="min-w-[200px] px-1 py-1 text-xs text-zinc-100">
                <div className="mb-2">
                    Please reach out to @pigeonsyndrome on Discord with your order ID. Be sure to
                    verify the username and confirm that @pigeonsyndrome has the "LTNT" server tag
                    to ensure you are contacting the correct person.
                </div>
            </div>
        );
    }

    if (
        errorMessageLower.includes('temporarily banned') ||
        errorMessageLower.includes('transaction already imported')
    ) {
        return (
            <div className="min-w-[200px] px-1 py-1 text-xs text-zinc-100">
                <div className="mb-2">
                    This is a Polkadot/Substrate error. It may occur if you attempted to submit
                    another transaction in the same subnet while your TWAP order was processing.
                    Simply resuming the TWAP should resolve the issue.
                </div>
                <div className="mb-1 font-semibold text-blue-300">How to fix:</div>
                <ul className="list-inside list-disc space-y-0.5 pl-3">
                    <li>
                        Resume the TWAP by clicking the{' '}
                        <span className="inline align-middle">
                            <FiPlay className="inline h-4 w-4 text-green-400" />
                        </span>{' '}
                        button
                    </li>
                </ul>
            </div>
        );
    }
    // Add more error types as needed
    return (
        <div className="min-w-[200px] px-1 py-1 text-xs text-zinc-100">
            No additional information is available for this error. Please reach out on Discord with
            your order ID.
        </div>
    );
}

function sanitizeErrorMessage(errorMessage: string): string {
    try {
        const parsed = JSON.parse(errorMessage.replace(/'/g, '"'));
        if (parsed?.error?.data && parsed.error.data !== 'Any { .. }') {
            return parsed.error.data;
        }
        if (parsed?.error?.message) {
            return parsed.error.message;
        }
    } catch (e) {
        if (
            errorMessage.includes(
                'The transaction has too low priority to replace another transaction already in the pool'
            )
        ) {
            return 'The transaction has too low priority to replace another transaction already in the pool';
        }
    }
    return errorMessage;
}

export function TransactionErrorDialog({ isOpen, onClose, orderId }: TransactionErrorDialogProps) {
    const [transactionErrors, setTransactionErrors] = useState<TransactionError[]>([]);
    const [errorLoading, setErrorLoading] = useState<boolean>(false);

    useEffect(() => {
        if (isOpen && orderId) {
            fetchErrors(orderId);
        } else {
            setTransactionErrors([]);
        }
    }, [isOpen, orderId]);

    const fetchErrors = async (orderIdToFetch: string) => {
        setErrorLoading(true);
        try {
            const errors = await getTransactionErrorsByOrderId(orderIdToFetch);
            setTransactionErrors(errors);
        } catch (error) {
            console.error('Error fetching transaction errors:', error);
            setTransactionErrors([]);
        } finally {
            setErrorLoading(false);
        }
    };

    const handleOpenChange = (open: boolean) => {
        if (!open) {
            onClose();
        }
    };

    return (
        <TooltipProvider delayDuration={0}>
            <Dialog open={isOpen} onOpenChange={handleOpenChange}>
                <DialogContent className="flex max-h-[90vh] w-full max-w-6xl flex-col">
                    <DialogHeader className="flex-shrink-0">
                        <DialogTitle className="flex items-center gap-2 text-base font-semibold text-zinc-200">
                            <FiAlertCircle className="h-4 w-4 text-red-400" />
                            Error Details
                        </DialogTitle>
                        {orderId && (
                            <DialogDescription className="mt-1 text-left text-xs text-zinc-400">
                                <span className="block font-mono break-all">
                                    Order ID: {orderId}
                                </span>
                                <span className="mt-1 block break-words">
                                    If you have any questions or need further clarification, please
                                    reach out on{' '}
                                    <a
                                        href="https://discord.gg/WJuZU5jbRH"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-blue-400 underline hover:text-blue-300"
                                    >
                                        Discord
                                    </a>{' '}
                                    or{' '}
                                    <a
                                        href="https://x.com/taoapp_"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-blue-400 underline hover:text-blue-300"
                                    >
                                        X
                                    </a>
                                    !
                                </span>
                            </DialogDescription>
                        )}
                    </DialogHeader>
                    <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
                        {errorLoading ? (
                            <div className="flex items-center justify-center py-12">
                                <LoadingSpinner message="Loading error details..." size="md" />
                            </div>
                        ) : transactionErrors.length > 0 ? (
                            <div className="space-y-8 pr-2">
                                {transactionErrors.map((error, index) => (
                                    <div
                                        key={index}
                                        className="rounded-lg border border-zinc-700 bg-zinc-900/80 p-6 shadow-sm"
                                    >
                                        <div className="mb-4 flex items-start gap-2 rounded border border-red-800/40 bg-red-950/40 px-3 py-2 font-mono text-base whitespace-pre-wrap text-red-200">
                                            <span className="flex-1 break-words">
                                                {sanitizeErrorMessage(error.error_message)}
                                            </span>
                                            <ClickableInfoTooltip
                                                content={getErrorTooltipMessage(
                                                    error.error_message
                                                )}
                                                side="right"
                                                iconSize={14}
                                                buttonClassName="text-blue-400 hover:text-blue-300 p-0.5 flex-shrink-0"
                                                contentClassName="max-w-xl whitespace-pre-line break-words"
                                                ariaLabel="Explain this error"
                                            />
                                        </div>
                                        <div className="flex flex-wrap items-center gap-x-8 gap-y-2 text-xs text-zinc-400">
                                            <CopyableAddress
                                                label="Proxy"
                                                address={error.proxy_account}
                                            />
                                            <CopyableAddress
                                                label="Hotkey"
                                                address={error.hotkey}
                                            />
                                            <div className="flex items-center gap-1">
                                                <span>Occurred at:</span>
                                                <span className="font-mono text-zinc-200">
                                                    {formatTimestamp(error.created_at)}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="text-muted-foreground py-12 text-center">
                                <FiInfo className="mx-auto mb-2 h-8 w-8" />
                                <p>No error details found for this order.</p>
                            </div>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </TooltipProvider>
    );
}
