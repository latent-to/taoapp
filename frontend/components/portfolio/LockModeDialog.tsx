'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FiAlertCircle, FiAlertTriangle, FiCheckCircle, FiLoader } from 'react-icons/fi';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useLockRates } from '@/hooks/subtensor';
import { setPerpetualLock, type TransactionStatus } from '@/lib/subtensor-utils';
import { friendlyLockError, type ColdkeyLockRow } from '@/lib/subtensor-locks';
import { formatNumber } from '@/lib/data-utils';

const BLOCK_SECONDS = 12;

interface LockModeDialogProps {
    isOpen: boolean;
    onClose: () => void;
    lock: ColdkeyLockRow;
    /** Coldkey the lock belongs to — only this account may sign the switch. */
    coldkey: string;
}

export function LockModeDialog({ isOpen, onClose, lock, coldkey }: LockModeDialogProps) {
    const { selectedAccount, accounts: walletAccounts } = useWallet();
    const { api, isConnected } = useSubtensorApi();
    const { data: rates } = useLockRates();
    const queryClient = useQueryClient();

    const [isSubmitting, setIsSubmitting] = useState(false);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState('');
    const [decayAcknowledged, setDecayAcknowledged] = useState(false);

    // enabled=true switches to perpetual; enabled=false resumes decay.
    const targetPerpetual = lock.mode === 'decaying';

    // The displayed lock belongs to `coldkey`; if the connected wallet
    // changes mid-dialog, signing would emit PerpetualLockUpdated for a
    // DIFFERENT coldkey's lock on this subnet — refuse to sign instead.
    const accountMatchesLock = !!selectedAccount && selectedAccount.address === coldkey;

    // Auto-close timer after a successful mode switch. Cleared on reopen,
    // manual close, and unmount so a stale timer can never close a later
    // dialog session or leave isSubmitting stuck.
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const clearCloseTimer = useCallback(() => {
        if (closeTimerRef.current !== null) {
            clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }, []);
    useEffect(() => clearCloseTimer, [clearCloseTimer]);

    useEffect(() => {
        if (isOpen) {
            clearCloseTimer();
            setError('');
            setTxStatus('idle');
            setDecayAcknowledged(false);
            setIsSubmitting(false);
        }
    }, [isOpen, clearCloseTimer]);

    // Governance-settable rates are never hardcoded: until the live values
    // load, the day figures are simply omitted from the copy.
    const maturityDays = rates ? Math.round((rates.maturityRate * BLOCK_SECONDS) / 86_400) : null;
    // Rounded from raw blocks so 3τ shows ~130, not 3 × 43 = 129.
    const maturity3Days = rates
        ? Math.round((rates.maturityRate * 3 * BLOCK_SECONDS) / 86_400)
        : null;
    const unlockDays = rates ? Math.round((rates.unlockRate * BLOCK_SECONDS) / 86_400) : null;

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) {
            setError(friendlyLockError(message));
        } else if (status === 'inBlock' || status === 'finalized') {
            setError('');
        }
    }

    function handleClose() {
        if (isSubmitting && txStatus !== 'finalized') return;
        clearCloseTimer();
        setIsSubmitting(false);
        setTxStatus('idle');
        onClose();
    }

    async function handleConfirm() {
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }
        if (!selectedAccount || !accountMatchesLock) {
            setError('The connected wallet does not match the coldkey that owns this lock.');
            return;
        }

        setIsSubmitting(true);
        setError('');
        setTxStatus('preparing');

        try {
            await setPerpetualLock(api, lock.netuid, targetPerpetual, selectedAccount, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: handleStatusChange,
            });

            setTxStatus('finalized');
            queryClient.invalidateQueries({
                queryKey: ['coldkey-locks', selectedAccount.address],
            });
            closeTimerRef.current = setTimeout(() => {
                closeTimerRef.current = null;
                setTxStatus('idle');
                setIsSubmitting(false);
                onClose();
            }, 2000);
        } catch (err: any) {
            setError(friendlyLockError(err.message || 'Failed to update lock mode'));
            setTxStatus('error');
            setIsSubmitting(false);
        }
    }

    const isSuccess = txStatus === 'finalized';
    const canSubmit =
        !isSubmitting &&
        isConnected &&
        accountMatchesLock &&
        (targetPerpetual || decayAcknowledged);

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="max-w-[calc(100vw-2rem)] overflow-hidden sm:max-w-[480px]">
                <DialogHeader>
                    <DialogTitle className="text-lg sm:text-xl">
                        {targetPerpetual ? 'Switch to Perpetual' : 'Switch to Decaying'}
                    </DialogTitle>
                    <DialogDescription className="text-sm">
                        Subnet {lock.netuid} — {formatNumber(lock.lockedMass, 4)} α locked,{' '}
                        {formatNumber(lock.conviction, 4)} α conviction.
                    </DialogDescription>
                </DialogHeader>

                <div className="min-w-0 space-y-3 sm:space-y-4">
                    {targetPerpetual ? (
                        <div className="bg-muted/30 border-border space-y-1 rounded-md border px-3 py-2 text-xs text-zinc-400">
                            <p>• Your locked mass stops decaying.</p>
                            <p>
                                • Conviction grows toward the full locked amount
                                {maturityDays != null && (
                                    <>
                                        {' '}
                                        (~63% after ~{maturityDays} days, ~95% after ~
                                        {maturity3Days} days)
                                    </>
                                )}
                                .
                            </p>
                            <p>
                                • You can switch back to decaying at any time, but switching back is
                                a public on-chain signal and restarts the decay.
                            </p>
                        </div>
                    ) : (
                        <>
                            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-300 sm:gap-3 sm:px-4 sm:py-3">
                                <FiAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 sm:h-5 sm:w-5" />
                                <div className="space-y-1 text-xs sm:text-sm">
                                    <p>
                                        This is a public, on-chain exit signal: the
                                        PerpetualLockUpdated event is emitted immediately and other
                                        participants can see the decay begin.
                                    </p>
                                    <p>
                                        Your locked mass begins exponential decay
                                        {unlockDays != null && (
                                            <> (~{unlockDays}-day time constant)</>
                                        )}
                                        , gradually freeing your alpha for unstaking.
                                    </p>
                                </div>
                            </div>
                            <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-300 sm:text-sm">
                                <Checkbox
                                    checked={decayAcknowledged}
                                    onCheckedChange={checked =>
                                        setDecayAcknowledged(checked === true)
                                    }
                                    disabled={isSubmitting}
                                    className="mt-0.5"
                                />
                                <span>
                                    I understand this publicly signals an exit and starts the decay
                                    of my locked alpha.
                                </span>
                            </label>
                        </>
                    )}

                    {!accountMatchesLock && (
                        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300 sm:text-sm">
                            <FiAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            <span>
                                The connected wallet no longer matches the coldkey that owns this
                                lock. Switch back to that wallet to change its lock mode.
                            </span>
                        </div>
                    )}

                    {error && (
                        <div className="bg-destructive/10 text-destructive border-destructive/20 flex items-start gap-2 rounded-lg border px-3 py-2 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiAlertCircle className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0 sm:h-5 sm:w-5" />
                            <span className="text-xs break-words sm:text-sm">{error}</span>
                        </div>
                    )}

                    {isSuccess && (
                        <div className="flex items-start gap-2 rounded-lg border border-green-500/20 bg-green-500/10 px-3 py-2 text-green-500 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiCheckCircle className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0 sm:h-5 sm:w-5" />
                            <span className="m-0 text-xs sm:text-sm">
                                Success! Lock is now {targetPerpetual ? 'perpetual' : 'decaying'}.
                            </span>
                        </div>
                    )}
                </div>

                <DialogFooter className="gap-2 sm:gap-0">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={handleClose}
                        disabled={isSubmitting && !isSuccess}
                        className="w-full sm:w-auto"
                    >
                        {isSuccess ? 'Close' : 'Cancel'}
                    </Button>
                    <Button
                        type="button"
                        onClick={handleConfirm}
                        disabled={!canSubmit}
                        variant={targetPerpetual ? 'default' : 'destructive'}
                        className="w-full sm:w-auto"
                    >
                        {isSubmitting ? (
                            <>
                                {txStatus === 'finalized' ? (
                                    <FiCheckCircle className="mr-2 h-4 w-4" />
                                ) : (
                                    <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                )}
                                {txStatus === 'signing' && 'Signing...'}
                                {txStatus === 'broadcasting' && 'Broadcasting...'}
                                {txStatus === 'preparing' && 'Preparing...'}
                                {txStatus === 'inBlock' && 'Finalizing...'}
                                {txStatus === 'finalized' && 'Done!'}
                            </>
                        ) : targetPerpetual ? (
                            'Make Perpetual'
                        ) : (
                            'Start Decay'
                        )}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
