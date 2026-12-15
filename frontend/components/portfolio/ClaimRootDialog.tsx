'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { FiLoader, FiAlertCircle, FiCheckCircle } from 'react-icons/fi';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import {
    claimRoot,
    claimRootWithHotkey,
    getBetaPortfolio,
    getRootBasketPositions,
    getRootClaimableRao,
    type BasketPosition,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { Identicon } from '@polkadot/react-identicon';
import { formatAddress } from '@/lib/wallet-utils';

const RAO_PER_TAO = 1_000_000_000;

interface ClaimRootDialogProps {
    isOpen: boolean;
    onClose: () => void;
    /**
     * Scope the dialog to one validator's basket: only that position is listed,
     * the primary action redeems it, and "Claim All" is hidden (e.g. from
     * /baskets/<hotkey>).
     */
    hotkey?: string;
    /**
     * The scoped position as the opener already shows it (live or hourly
     * snapshot). Used only when the node cannot report positions, so Redeem is
     * not disabled behind a card that just displayed the same shares.
     */
    fallbackPosition?: { shares: bigint; payoutRao: bigint };
}

export function ClaimRootDialog({
    isOpen,
    onClose,
    hotkey: scopedHotkey,
    fallbackPosition,
}: ClaimRootDialogProps) {
    const {
        selectedAccount,
        accounts: walletAccounts,
        openModal: openConnectWalletModal,
    } = useWallet();
    const { api, isConnected } = useSubtensorApi();

    const [claimableRao, setClaimableRao] = useState<bigint | null>(null);
    const [positions, setPositions] = useState<BasketPosition[] | null>(null);
    const [isLoadingClaimable, setIsLoadingClaimable] = useState(false);
    const [isClaiming, setIsClaiming] = useState(false);
    const [claimingHotkey, setClaimingHotkey] = useState<string | null>(null);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState<string>('');

    const loadClaimable = useCallback(async () => {
        if (!api || !isConnected || !selectedAccount) {
            return;
        }
        setIsLoadingClaimable(true);
        try {
            const [owed, perValidator] = await Promise.all([
                getRootClaimableRao(api, selectedAccount.address),
                getRootBasketPositions(api, selectedAccount.address),
            ]);
            setClaimableRao(owed);
            // The per-validator breakdown comes from a custom RPC some nodes do
            // not expose. The runtime API (state_call) carries the same owed
            // shares and realizable payout, and the redeem extrinsic needs
            // neither, so fall back to it rather than leaving Redeem disabled.
            let resolved = perValidator;
            if (resolved === null) {
                // A thrown RPC failure means "unknown", the same as no runtime API.
                const portfolio = await getBetaPortfolio(api, selectedAccount.address).catch(
                    () => null
                );
                resolved =
                    portfolio
                        ?.filter(p => p.beta > BigInt(0))
                        .map(p => ({ hotkey: p.hotkey, shares: p.beta, payoutRao: p.valueRao }))
                        .sort((a, b) =>
                            b.payoutRao > a.payoutRao ? 1 : b.payoutRao < a.payoutRao ? -1 : 0
                        ) ?? null;
            }
            setPositions(resolved);
        } finally {
            setIsLoadingClaimable(false);
        }
    }, [api, isConnected, selectedAccount]);

    useEffect(() => {
        if (isOpen) {
            setClaimableRao(null);
            setPositions(null);
            loadClaimable();
        }
    }, [isOpen, loadClaimable]);

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) {
            setError(message);
        } else if (status === 'inBlock' || status === 'finalized') {
            setError('');
        }
    }

    // Pending 2s success-display timer. Tracked so a close or a new claim can
    // cancel it — a stale timer firing mid-flight would reset the new
    // attempt's status and in-flight flags.
    const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearSuccessTimer = useCallback(() => {
        if (successTimerRef.current !== null) {
            clearTimeout(successTimerRef.current);
            successTimerRef.current = null;
        }
    }, []);

    useEffect(() => clearSuccessTimer, [clearSuccessTimer]);

    function handleClose() {
        if ((isClaiming || claimingHotkey !== null) && txStatus !== 'finalized') {
            return;
        }
        // Reset the claim-in-flight flags too: closing right after a finalized
        // claim beats the 2s success-display timeout, and a reopen inside that
        // window would otherwise look like an unfinished claim and trap the
        // dialog's close controls until the timer fires.
        clearSuccessTimer();
        setIsClaiming(false);
        setClaimingHotkey(null);
        setError('');
        setTxStatus('idle');
        onClose();
    }

    async function handleClaimHotkey(hotkey: string) {
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }
        if (!selectedAccount) {
            setError('No wallet account selected. Please connect your wallet.');
            return;
        }

        clearSuccessTimer();
        setClaimingHotkey(hotkey);
        setError('');
        setTxStatus('preparing');

        try {
            await claimRootWithHotkey(api, hotkey, selectedAccount, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: handleStatusChange,
            });

            setTxStatus('finalized');
            loadClaimable();
            successTimerRef.current = setTimeout(() => {
                successTimerRef.current = null;
                setTxStatus('idle');
                setClaimingHotkey(null);
            }, 2000);
        } catch (err: any) {
            setError(err.message || 'Failed to claim for validator');
            setTxStatus('error');
            setClaimingHotkey(null);
        }
    }

    async function handleClaim() {
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }
        if (!selectedAccount) {
            setError('No wallet account selected. Please connect your wallet.');
            return;
        }

        clearSuccessTimer();
        setIsClaiming(true);
        setError('');
        setTxStatus('preparing');

        try {
            await claimRoot(api, selectedAccount, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: handleStatusChange,
            });

            setTxStatus('finalized');
            loadClaimable();
            successTimerRef.current = setTimeout(() => {
                successTimerRef.current = null;
                setTxStatus('idle');
                setIsClaiming(false);
            }, 2000);
        } catch (err: any) {
            setError(err.message || 'Failed to claim root rewards');
            setTxStatus('error');
            setIsClaiming(false);
        }
    }

    const isSuccess = txStatus === 'finalized';
    const visiblePositions =
        positions === null
            ? null
            : scopedHotkey
              ? positions.filter(p => p.hotkey === scopedHotkey)
              : positions;
    // A null chain answer (not an empty one) falls back to the opener's view;
    // an empty answer means there is nothing to redeem and stays disabled.
    const scopedPosition: BasketPosition | null = scopedHotkey
        ? (visiblePositions?.[0] ??
          (positions === null && fallbackPosition
              ? { hotkey: scopedHotkey, ...fallbackPosition }
              : null))
        : null;
    const claimableTao = scopedHotkey
        ? scopedPosition
            ? Number(scopedPosition.payoutRao) / RAO_PER_TAO
            : positions === null
              ? null
              : 0
        : claimableRao !== null
          ? Number(claimableRao) / RAO_PER_TAO
          : null;

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="max-w-[calc(100vw-2rem)] overflow-hidden sm:max-w-[480px]">
                <DialogHeader>
                    <DialogTitle className="text-lg sm:text-xl">
                        {scopedHotkey ? 'Sell Basket Shares' : 'Claim Basket Shares'}
                    </DialogTitle>
                    <DialogDescription className="text-sm">
                        {scopedHotkey
                            ? "Selling turns your shares of this validator's basket into TAO " +
                              'staked on the Root Subnet with the same validator — it does not ' +
                              'go to your free balance.'
                            : "Root dividends compound in your validators' beta baskets as fund " +
                              'shares. Selling turns shares into TAO staked on the Root Subnet ' +
                              '— per validator below, or every basket at once with Claim All.'}
                    </DialogDescription>
                </DialogHeader>

                <div className="min-w-0 space-y-3 sm:space-y-4">
                    {selectedAccount && (
                        <div className="bg-muted/30 border-border space-y-1.5 rounded-md border px-2.5 py-1.5 sm:space-y-2 sm:px-3 sm:py-2">
                            <div className="flex items-center gap-2">
                                <span className="text-muted-foreground text-xs sm:text-sm">
                                    Wallet:
                                </span>
                                <div className="flex items-center gap-2">
                                    <Identicon value={selectedAccount.address} size={16} />
                                    <span className="font-mono text-xs sm:text-sm">
                                        {formatAddress(selectedAccount.address)}
                                    </span>
                                </div>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="text-muted-foreground text-xs sm:text-sm">
                                    Claimable:
                                </span>
                                {isLoadingClaimable ? (
                                    <FiLoader className="h-3.5 w-3.5 animate-spin" />
                                ) : claimableTao !== null ? (
                                    <span className="text-xs font-medium sm:text-sm">
                                        {claimableTao.toLocaleString(undefined, {
                                            maximumFractionDigits: 9,
                                        })}{' '}
                                        TAO
                                    </span>
                                ) : (
                                    <span className="text-muted-foreground text-xs sm:text-sm">
                                        Unavailable
                                    </span>
                                )}
                            </div>
                            {visiblePositions !== null && visiblePositions.length > 0 && (
                                <div className="border-border/60 space-y-1 border-t pt-1.5 sm:pt-2">
                                    <span className="text-muted-foreground text-xs sm:text-sm">
                                        {scopedHotkey ? 'Position:' : 'By validator:'}
                                    </span>
                                    <div className="max-h-40 space-y-1 overflow-y-auto">
                                        {visiblePositions.map(position => (
                                            <div
                                                key={position.hotkey}
                                                className="flex items-center justify-between gap-2"
                                            >
                                                <div className="flex min-w-0 items-center gap-2">
                                                    <Identicon value={position.hotkey} size={14} />
                                                    <span className="truncate font-mono text-xs sm:text-sm">
                                                        {formatAddress(position.hotkey)}
                                                    </span>
                                                </div>
                                                <span className="shrink-0 text-xs font-medium sm:text-sm">
                                                    {(
                                                        Number(position.payoutRao) / RAO_PER_TAO
                                                    ).toLocaleString(undefined, {
                                                        maximumFractionDigits: 9,
                                                    })}{' '}
                                                    TAO
                                                </span>
                                                {/* Scoped mode redeems from the footer button instead */}
                                                {!scopedHotkey && (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="outline"
                                                        className="h-6 shrink-0 px-2 text-xs"
                                                        disabled={
                                                            isClaiming ||
                                                            claimingHotkey !== null ||
                                                            !isConnected
                                                        }
                                                        onClick={() =>
                                                            handleClaimHotkey(position.hotkey)
                                                        }
                                                    >
                                                        {claimingHotkey === position.hotkey ? (
                                                            <FiLoader className="size-icon-md animate-spin" />
                                                        ) : (
                                                            'Claim'
                                                        )}
                                                    </Button>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {error && (
                        <div className="bg-destructive/10 text-destructive border-destructive/20 flex items-start gap-2 rounded-lg border px-3 py-2 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiAlertCircle className="size-icon-sm sm:size-icon-lg mt-0.5 shrink-0 sm:mt-0" />
                            <span className="text-xs break-words sm:text-sm">{error}</span>
                        </div>
                    )}

                    {isSuccess && (
                        <div className="border-up/20 bg-up/10 text-up flex items-start gap-2 rounded-lg border px-3 py-2 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiCheckCircle className="size-icon-sm sm:size-icon-lg mt-0.5 shrink-0 sm:mt-0" />
                            <span className="m-0 text-xs sm:text-sm">
                                Success! Basket shares sold; the TAO is in your root stake.
                            </span>
                        </div>
                    )}
                </div>

                <DialogFooter className="gap-2 sm:gap-0">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={handleClose}
                        disabled={(isClaiming || claimingHotkey !== null) && !isSuccess}
                        className="w-full sm:w-auto"
                    >
                        {isSuccess ? 'Close' : 'Cancel'}
                    </Button>
                    {!selectedAccount ? (
                        <Button
                            type="button"
                            onClick={() => {
                                handleClose();
                                openConnectWalletModal();
                            }}
                            className="w-full sm:w-auto"
                        >
                            Connect Wallet
                        </Button>
                    ) : scopedHotkey ? (
                        <Button
                            type="button"
                            onClick={() => handleClaimHotkey(scopedHotkey)}
                            disabled={
                                isClaiming ||
                                claimingHotkey !== null ||
                                !isConnected ||
                                !scopedPosition
                            }
                            className="w-full sm:w-auto"
                        >
                            {claimingHotkey === scopedHotkey ? (
                                <>
                                    <FiLoader className="size-icon-md mr-2 animate-spin" />
                                    Selling...
                                </>
                            ) : (
                                'Sell'
                            )}
                        </Button>
                    ) : (
                        <Button
                            type="button"
                            onClick={handleClaim}
                            disabled={isClaiming || claimingHotkey !== null || !isConnected}
                            className="w-full sm:w-auto"
                        >
                            {isClaiming ? (
                                <>
                                    {txStatus === 'finalized' ? (
                                        <FiCheckCircle className="size-icon-md mr-2" />
                                    ) : (
                                        <FiLoader className="size-icon-md mr-2 animate-spin" />
                                    )}
                                    {txStatus === 'signing' && 'Signing...'}
                                    {txStatus === 'broadcasting' && 'Broadcasting...'}
                                    {txStatus === 'preparing' && 'Preparing...'}
                                    {txStatus === 'inBlock' && 'Finalizing...'}
                                    {txStatus === 'finalized' && 'Done!'}
                                </>
                            ) : (
                                'Claim All'
                            )}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
