'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FiClock, FiCheck, FiAlertCircle, FiRefreshCw, FiCopy } from 'react-icons/fi';
import type { WalletAccount } from '@/types/wallet';
import {
    getAnnouncementsForSigner,
    removeAnnouncement,
    cleanupOldAnnouncements,
    type ProxyAnnouncement,
} from '@/lib/proxy-announcement-storage';
import {
    queryProxyAnnouncements,
    executeProxyAnnounced,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { formatAddress } from '@/lib/wallet-utils';
import { useSubtensorApi } from '@/hooks';
import { listGammaReceipts, type GammaReceipt } from '@/lib/gamma-receipts';
import { normalizeGammaAddress } from '@/lib/gamma-amounts';
import { GammaFeeReviewRequired, resumeGammaAnnouncement } from '@/lib/gamma-transactions';
import { GammaReviewDetails } from '@/components/gamma/GammaReviewDetails';
import { gammaInputAddress } from '@/components/gamma/gamma-ui';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { isDataError, dataErrorMessage, logDataError, toDataError } from '@/lib/data-error';
import { queryClient } from '@/lib/query-client';

interface ProxyAnnouncementsProps {
    account: WalletAccount;
}

interface AnnouncementWithStatus extends ProxyAnnouncement {
    proxyDelay: number; // Override to make it required
    isOnChain: boolean;
    canExecute: boolean;
    blocksRemaining: number;
    endBlock: number;
}

export function ProxyAnnouncements({ account }: ProxyAnnouncementsProps) {
    const [announcements, setAnnouncements] = useState<AnnouncementWithStatus[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [gammaReceiptIssue, setGammaReceiptIssue] = useState<string | null>(null);
    const [executingHash, setExecutingHash] = useState<string | null>(null);
    const [executionStatus, setExecutionStatus] = useState<{
        hash: string;
        status: TransactionStatus;
        message?: string;
    } | null>(null);
    const [currentBlock, setCurrentBlock] = useState<number>(0);
    const [copiedItem, setCopiedItem] = useState<{
        hash: string;
        type: 'callHash' | 'callData' | 'endBlock';
    } | null>(null);
    const [executedHashes, setExecutedHashes] = useState<Set<string>>(new Set());
    const [feeReview, setFeeReview] = useState<{
        update: GammaFeeReviewRequired;
        announcement: AnnouncementWithStatus;
    } | null>(null);

    const { api } = useSubtensorApi();
    const executing = useRef(false);

    const copyToClipboard = async (
        text: string,
        hash: string,
        type: 'callHash' | 'callData' | 'endBlock'
    ) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedItem({ hash, type });
            setTimeout(() => setCopiedItem(null), 2000);
        } catch (err) {
            console.error('Failed to copy:', err);
        }
    };

    const loadAnnouncements = useCallback(async () => {
        if (!api) {
            setIsLoading(false);
            return;
        }

        try {
            setIsRefreshing(true);

            // Clear executed hashes when refreshing
            setExecutedHashes(new Set());

            // Clean up old announcements first
            cleanupOldAnnouncements();

            // Get announcements from localStorage
            const stored = getAnnouncementsForSigner(account.signer.address);

            let gammaReceipts: GammaReceipt[] = [];
            try {
                gammaReceipts = listGammaReceipts().filter(
                    receipt =>
                        receipt.execution.genesisHash === api.genesisHash.toHex() &&
                        receipt.execution.signer ===
                            normalizeGammaAddress(account.signer.address) &&
                        receipt.execution.proxy?.delay &&
                        receipt.stages.some(stage => stage.stage === 'announcement') &&
                        !receipt.stages.some(stage => stage.stage === 'execution')
                );
                setGammaReceiptIssue(null);
            } catch (error) {
                // Keep ordinary announcements available without accepting incomplete Gamma history.
                const dataError = toDataError(error, 'Gamma receipt');
                logDataError(dataError);
                setGammaReceiptIssue(dataErrorMessage(dataError));
                setFeeReview(null);
            }
            if (stored.length === 0 && gammaReceipts.length === 0) {
                setAnnouncements([]);
                setIsLoading(false);
                setIsRefreshing(false);
                return;
            }

            // Query on-chain announcements
            const onChainAnnouncements = await queryProxyAnnouncements(api, account.signer.address);

            // Status recovery can leave only the durable receipt. Reconstruct
            // the row for its verified announcement generation; resume
            // independently revalidates finalized state.
            for (const receipt of gammaReceipts) {
                // This app saves every Gamma announcement with its receipt id,
                // so an untagged row for this receipt's call is never an
                // ordinary announcement, whatever its height. Hide it,
                // including one whose real address cannot be read: the plain
                // execute path would skip the receipt's checks.
                for (let i = stored.length - 1; i >= 0; i--) {
                    const row = stored[i];
                    const real = gammaInputAddress(row.real);
                    if (
                        !row.gammaReceiptId &&
                        row.callHash.toLowerCase() === receipt.callHash.toLowerCase() &&
                        (real === null || real === receipt.execution.effectiveAccount)
                    )
                        stored.splice(i, 1);
                }
                if (stored.some(row => row.gammaReceiptId === receipt.operationId)) continue;
                const onChain = onChainAnnouncements.find(
                    row =>
                        row.callHash.toLowerCase() === receipt.callHash.toLowerCase() &&
                        normalizeGammaAddress(row.real) === receipt.execution.effectiveAccount &&
                        String(row.height) ===
                            receipt.stages.find(stage => stage.stage === 'announcement')
                                ?.blockNumber
                );
                if (!onChain) continue;
                stored.push({
                    gammaReceiptId: receipt.operationId,
                    callHash: receipt.callHash,
                    callData: receipt.callData,
                    real: receipt.execution.effectiveAccount,
                    signerAddress: receipt.execution.signer,
                    proxyType: receipt.execution.proxy!.proxyType,
                    proxyDelay: receipt.execution.proxy!.delay,
                    blockNumber: onChain.height,
                    timestamp: Date.now(),
                    txHash: receipt.stages.find(stage => stage.stage === 'announcement')!.hash,
                });
            }

            // Get current block number
            const blockHash = await api.rpc.chain.getBlockHash();
            const header = await api.rpc.chain.getHeader(blockHash);
            const currentBlockNumber = header.number.toNumber();
            setCurrentBlock(currentBlockNumber);

            // Match stored announcements with on-chain data
            const announcementsWithStatus = stored
                .map(announcement => {
                    const gammaReceipt = announcement.gammaReceiptId
                        ? gammaReceipts.find(
                              receipt => receipt.operationId === announcement.gammaReceiptId
                          )
                        : undefined;
                    const onChainMatch = onChainAnnouncements.find(
                        oc =>
                            oc.callHash.toLowerCase() === announcement.callHash.toLowerCase() &&
                            (!announcement.gammaReceiptId ||
                                (gammaReceipt &&
                                    normalizeGammaAddress(oc.real) ===
                                        normalizeGammaAddress(announcement.real) &&
                                    String(oc.height) ===
                                        gammaReceipt.stages.find(
                                            stage => stage.stage === 'announcement'
                                        )?.blockNumber))
                    );

                    if (!onChainMatch) {
                        // Not found on-chain, might have been executed or removed
                        return null;
                    }

                    // Get proxy delay from stored announcement, or fall back to current account if addresses match
                    let proxyDelay = announcement.proxyDelay;
                    if (
                        !proxyDelay &&
                        announcement.real === account.address &&
                        account.proxy?.delay
                    ) {
                        proxyDelay = account.proxy.delay;
                    }

                    // Calculate end block from announcement block + proxy delay
                    const endBlock = announcement.blockNumber + (proxyDelay || 0);
                    const blocksRemaining = Math.max(0, endBlock - currentBlockNumber);
                    const canExecute = currentBlockNumber >= endBlock;

                    return {
                        ...announcement,
                        proxyDelay: proxyDelay || 0,
                        isOnChain: true,
                        canExecute,
                        blocksRemaining,
                        endBlock,
                    } as AnnouncementWithStatus;
                })
                .filter((a): a is AnnouncementWithStatus => a !== null);

            setAnnouncements(announcementsWithStatus);
        } catch (error) {
            console.error('Error loading proxy announcements:', error);
        } finally {
            setIsLoading(false);
            setIsRefreshing(false);
        }
    }, [api, account.signer.address, account.address, account.proxy?.delay]);

    useEffect(() => {
        loadAnnouncements();

        // Refresh every 12 seconds (roughly one block)
        const interval = setInterval(loadAnnouncements, 12000);

        return () => clearInterval(interval);
    }, [loadAnnouncements]);

    const handleExecute = async (
        announcement: AnnouncementWithStatus,
        acceptedFees?: GammaFeeReviewRequired
    ) => {
        if (!api || executing.current || (announcement.gammaReceiptId && gammaReceiptIssue)) {
            return;
        }
        executing.current = true;
        try {
            setExecutingHash(announcement.callHash);
            setExecutionStatus({ hash: announcement.callHash, status: 'preparing' });

            const onStatusChange = (status: TransactionStatus, message?: string) => {
                setExecutionStatus({ hash: announcement.callHash, status, message });
                if (status === 'broadcasting' || status === 'inBlock' || status === 'finalized') {
                    setExecutedHashes(prev => new Set(prev).add(announcement.callHash));
                }
            };
            if (announcement.gammaReceiptId) {
                await resumeGammaAnnouncement(api, queryClient, announcement.gammaReceiptId, {
                    account,
                    onStatusChange,
                    announcement,
                    feeReview: acceptedFees,
                });
            } else {
                await executeProxyAnnounced(
                    api,
                    announcement.real,
                    announcement.callData,
                    announcement.proxyType,
                    {
                        account,
                        onStatusChange,
                    }
                );
            }

            setFeeReview(null);
            // Remove from localStorage after successful execution
            removeAnnouncement(announcement.callHash, announcement.signerAddress);

            setExecutionStatus({
                hash: announcement.callHash,
                status: 'finalized',
                message: 'Executed successfully!',
            });

            // Refresh the list
            setTimeout(() => {
                loadAnnouncements();
                setExecutingHash(null);
                setExecutionStatus(null);
            }, 2000);
        } catch (error) {
            if (error instanceof GammaFeeReviewRequired && error.stage === 'execution') {
                setFeeReview({ update: error, announcement });
                setExecutionStatus(null);
                setExecutingHash(null);
                return;
            }
            setFeeReview(null);
            const errorMessage = isDataError(error)
                ? dataErrorMessage(error, 'Gamma receipt')
                : error instanceof Error
                  ? error.message
                  : 'Unknown error';
            if (isDataError(error)) logDataError(error, 'Gamma receipt');
            setExecutionStatus({
                hash: announcement.callHash,
                status: 'error',
                message: errorMessage,
            });
            setExecutingHash(null);
        } finally {
            executing.current = false;
        }
    };

    if (isLoading) {
        return (
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-lg">
                        <FiClock className="size-icon-lg" />
                        Pending Proxy Announcements
                    </CardTitle>
                    <CardDescription>Loading announcements...</CardDescription>
                </CardHeader>
            </Card>
        );
    }

    if (announcements.length === 0 && !gammaReceiptIssue) {
        return null; // Don't show the card if there are no announcements
    }

    return (
        <Card>
            <Dialog
                open={feeReview !== null}
                onOpenChange={open => {
                    if (!open && !executingHash) setFeeReview(null);
                }}
            >
                {feeReview && (
                    <DialogContent className="max-h-[85dvh] overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle>Review Gamma execution fee</DialogTitle>
                            <DialogDescription>{feeReview.update.message}</DialogDescription>
                        </DialogHeader>
                        <GammaReviewDetails
                            review={feeReview.update.review}
                            fees={feeReview.update.fees.filter(row => row.stage === 'execution')}
                            network={feeReview.update.review.execution.genesisHash}
                        />
                        <p className="text-muted-foreground text-sm">
                            This resumes the existing announcement. Its announcement fee was already
                            paid and its deposit is already reserved.
                        </p>
                        <DialogFooter>
                            <Button
                                variant="outline"
                                disabled={!!executingHash}
                                onClick={() => setFeeReview(null)}
                            >
                                Back
                            </Button>
                            <Button
                                disabled={!!executingHash}
                                onClick={() =>
                                    void handleExecute(feeReview.announcement, feeReview.update)
                                }
                            >
                                Confirm in wallet
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                )}
            </Dialog>
            <CardHeader>
                <div className="flex items-center justify-between">
                    <div>
                        <CardTitle className="flex items-center gap-2 text-lg">
                            <FiClock className="size-icon-lg" />
                            Pending Proxy Announcements
                        </CardTitle>
                        <CardDescription>
                            Transactions waiting for proxy delay to execute
                        </CardDescription>
                    </div>
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Refresh announcements"
                        onClick={loadAnnouncements}
                        disabled={isRefreshing}
                    >
                        <FiRefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                    </Button>
                </div>
            </CardHeader>
            <CardContent>
                {gammaReceiptIssue && (
                    <p role="alert" className="text-destructive mb-3 text-sm">
                        {gammaReceiptIssue} Gamma announcements are unavailable until saved
                        transactions can be read.
                    </p>
                )}
                <div className="space-y-3">
                    {announcements.map(announcement => (
                        <div
                            key={`${announcement.callHash}-${announcement.signerAddress}`}
                            className="border-border rounded-md border p-4"
                        >
                            <div className="flex items-start justify-between">
                                <div className="flex-1 space-y-2">
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">Call Hash:</span>
                                        <code className="bg-accent text-accent-foreground rounded px-2 py-1 font-mono text-xs">
                                            {formatAddress(announcement.callHash, 8)}
                                        </code>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() =>
                                                copyToClipboard(
                                                    announcement.callHash,
                                                    announcement.callHash,
                                                    'callHash'
                                                )
                                            }
                                            className="h-6 w-6 p-0"
                                            title="Copy call hash"
                                        >
                                            {copiedItem?.hash === announcement.callHash &&
                                            copiedItem?.type === 'callHash' ? (
                                                <FiCheck size={14} />
                                            ) : (
                                                <FiCopy size={14} />
                                            )}
                                        </Button>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">Call Data:</span>
                                        <code className="bg-accent text-accent-foreground rounded px-2 py-1 font-mono text-xs">
                                            {formatAddress(announcement.callData, 12)}
                                        </code>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() =>
                                                copyToClipboard(
                                                    announcement.callData,
                                                    announcement.callHash,
                                                    'callData'
                                                )
                                            }
                                            className="h-6 w-6 p-0"
                                            title="Copy call data"
                                        >
                                            {copiedItem?.hash === announcement.callHash &&
                                            copiedItem?.type === 'callData' ? (
                                                <FiCheck size={14} />
                                            ) : (
                                                <FiCopy size={14} />
                                            )}
                                        </Button>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">For Account:</span>
                                        <code className="bg-accent text-accent-foreground rounded px-2 py-1 font-mono text-xs">
                                            {formatAddress(announcement.real, 6)}
                                        </code>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">End Block:</span>
                                        <code className="bg-accent text-accent-foreground rounded px-2 py-1 font-mono text-xs">
                                            {announcement.endBlock}
                                        </code>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() =>
                                                copyToClipboard(
                                                    announcement.endBlock.toString(),
                                                    announcement.callHash,
                                                    'endBlock'
                                                )
                                            }
                                            className="h-6 w-6 p-0"
                                            title="Copy end block"
                                        >
                                            {copiedItem?.hash === announcement.callHash &&
                                            copiedItem?.type === 'endBlock' ? (
                                                <FiCheck size={14} />
                                            ) : (
                                                <FiCopy size={14} />
                                            )}
                                        </Button>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">Status:</span>
                                        {announcement.canExecute ? (
                                            <span className="text-foreground flex items-center gap-1 text-sm">
                                                <FiCheck className="size-icon-sm" />
                                                Ready to execute
                                            </span>
                                        ) : (
                                            <span className="text-muted-foreground flex items-center gap-1 text-sm">
                                                <FiClock className="size-icon-sm" />
                                                Waiting ({announcement.blocksRemaining} blocks
                                                remaining)
                                            </span>
                                        )}
                                    </div>

                                    <div className="text-muted-foreground text-xs">
                                        Announced at block {announcement.blockNumber} •{' '}
                                        {new Date(announcement.timestamp).toLocaleString()}
                                    </div>

                                    {executionStatus &&
                                        executionStatus.hash === announcement.callHash && (
                                            <div
                                                className={`mt-2 rounded-md px-3 py-2 text-sm ${
                                                    executionStatus.status === 'error'
                                                        ? 'bg-red-500/10 text-red-500'
                                                        : executionStatus.status === 'finalized'
                                                          ? 'bg-green-500/10 text-green-500'
                                                          : 'bg-blue-500/10 text-blue-500'
                                                }`}
                                            >
                                                {executionStatus.message || executionStatus.status}
                                            </div>
                                        )}
                                </div>

                                <Button
                                    onClick={() => handleExecute(announcement)}
                                    disabled={
                                        !announcement.canExecute ||
                                        (!!announcement.gammaReceiptId && !!gammaReceiptIssue) ||
                                        executingHash === announcement.callHash
                                    }
                                    size="sm"
                                    className="ml-4"
                                >
                                    {executingHash === announcement.callHash ? (
                                        <>
                                            <FiRefreshCw className="size-icon-md mr-2 animate-spin" />
                                            Executing...
                                        </>
                                    ) : (
                                        'Execute'
                                    )}
                                </Button>
                            </div>
                        </div>
                    ))}
                </div>

                <div className="bg-accent/50 mt-4 flex items-center gap-2 rounded-md p-3">
                    <FiAlertCircle className="text-muted-foreground h-4 w-4 flex-shrink-0" />
                    <p className="text-muted-foreground text-xs">
                        These transactions were announced with a proxy delay. Once the delay period
                        has passed, you can execute them by clicking the "Execute" button.
                    </p>
                </div>
            </CardContent>
        </Card>
    );
}
