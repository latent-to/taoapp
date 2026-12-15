'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FiAlertCircle, FiCheckCircle, FiLoader } from 'react-icons/fi';
import Identicon from '@polkadot/react-identicon';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { useWallet } from '@/context/wallet-context';
import { useSubnetContext } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import {
    burnedRegister,
    getRegistrationInfo,
    raoToTao,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { friendlyRegisterError } from '@/lib/subtensor-validator';
import { formatAddress } from '@/lib/wallet-utils';
import { formatNumber } from '@/lib/data-utils';

interface RegisterHotkeyDialogProps {
    isOpen: boolean;
    onClose: () => void;
    /** Hotkey to register (owned by the connected coldkey). */
    hotkey: string;
    /** Subnets the hotkey is already registered on (excluded from the picker). */
    registeredNetuids: number[];
}

export function RegisterHotkeyDialog({
    isOpen,
    onClose,
    hotkey,
    registeredNetuids,
}: RegisterHotkeyDialogProps) {
    const {
        selectedAccount,
        accounts: walletAccounts,
        openModal: openConnectWalletModal,
    } = useWallet();
    const { api, isConnected } = useSubtensorApi();
    const {
        subnetScreenerItems,
        loadError: screenerLoadError,
        refreshSubnets,
    } = useSubnetContext();
    const queryClient = useQueryClient();

    const [selectedNetuid, setSelectedNetuid] = useState<number | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState('');

    // Auto-close timer after success; cleared on reopen/close/unmount.
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const clearCloseTimer = () => {
        if (closeTimerRef.current !== null) {
            clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    };
    useEffect(() => clearCloseTimer, []);

    // The account the form was built for: block submission after a mid-form
    // wallet switch instead of signing another wallet's registration.
    const formAccountRef = useRef<string | null>(null);
    const formMatchesAccount = formAccountRef.current === (selectedAccount?.address ?? null);

    useEffect(() => {
        if (isOpen) {
            if (isSubmitting && txStatus !== 'finalized') return;
            clearCloseTimer();
            formAccountRef.current = selectedAccount?.address ?? null;
            setSelectedNetuid(null);
            setError('');
            setTxStatus('idle');
            setIsSubmitting(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, hotkey, selectedAccount?.address]);

    const subnetOptions = useMemo(
        () =>
            subnetScreenerItems
                .filter(s => s.netuid !== 0 && !registeredNetuids.includes(s.netuid))
                .sort((a, b) => a.netuid - b.netuid),
        [subnetScreenerItems, registeredNetuids]
    );

    const registrationInfoQuery = useQuery({
        queryKey: ['registration-info', selectedNetuid],
        queryFn: () => getRegistrationInfo(api!, selectedNetuid!),
        enabled: isOpen && selectedNetuid !== null && !!api && isConnected,
        // The burn cost adjusts with demand — keep it fresh.
        staleTime: 30_000,
        refetchInterval: 30_000,
    });
    const registrationInfo = registrationInfoQuery.data;
    const burnTao = registrationInfo ? raoToTao(registrationInfo.burnRao.toString()) : null;
    const registrationClosed = registrationInfo ? !registrationInfo.registrationAllowed : false;

    const canSubmit =
        !isSubmitting &&
        isConnected &&
        formMatchesAccount &&
        selectedNetuid !== null &&
        !!registrationInfo &&
        !registrationClosed;

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) {
            setError(friendlyRegisterError(message));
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

    async function handleRegister() {
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }
        if (!selectedAccount || selectedNetuid === null) return;
        if (formAccountRef.current !== selectedAccount.address) {
            setError('The connected wallet changed — the form has been rebuilt for it.');
            return;
        }

        setIsSubmitting(true);
        setError('');
        setTxStatus('preparing');

        try {
            await burnedRegister(api, selectedNetuid, hotkey, selectedAccount, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: handleStatusChange,
            });

            setTxStatus('finalized');
            queryClient.invalidateQueries({ queryKey: ['my-validators-details'] });
            queryClient.invalidateQueries({ queryKey: ['owned-hotkeys'] });
            closeTimerRef.current = setTimeout(() => {
                closeTimerRef.current = null;
                setTxStatus('idle');
                setIsSubmitting(false);
                onClose();
            }, 2000);
        } catch (err: any) {
            setError(friendlyRegisterError(err.message || 'Failed to register hotkey'));
            setTxStatus('error');
            setIsSubmitting(false);
        }
    }

    const isSuccess = txStatus === 'finalized';

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="max-w-[calc(100vw-2rem)] overflow-hidden sm:max-w-[520px]">
                <DialogHeader>
                    <DialogTitle className="text-lg sm:text-xl">Register on Subnet</DialogTitle>
                    <DialogDescription className="text-sm">
                        Registers this hotkey as a neuron on the selected subnet by burning TAO from
                        your coldkey's free balance. The burned amount is recycled and cannot be
                        recovered.
                    </DialogDescription>
                </DialogHeader>

                <div className="min-w-0 space-y-3 sm:space-y-4">
                    <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs sm:text-sm">Hotkey</label>
                        <div className="bg-muted/30 border-border flex items-center gap-2 rounded-md border px-3 py-2">
                            <Identicon value={hotkey} size={16} />
                            <span className="font-mono text-xs sm:text-sm">
                                {formatAddress(hotkey)}
                            </span>
                        </div>
                    </div>

                    <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs sm:text-sm">Subnet</label>
                        <Select
                            value={selectedNetuid !== null ? String(selectedNetuid) : ''}
                            onValueChange={value => setSelectedNetuid(Number(value))}
                            disabled={isSubmitting}
                        >
                            <SelectTrigger>
                                <SelectValue
                                    placeholder={
                                        // An empty screener means the subnet list
                                        // failed to load (or is still loading) —
                                        // only a populated screener with no
                                        // remaining options means the hotkey is
                                        // registered everywhere.
                                        subnetScreenerItems.length === 0
                                            ? screenerLoadError
                                                ? 'Failed to load the subnet list'
                                                : 'Loading subnets...'
                                            : subnetOptions.length === 0
                                              ? 'Already registered on all listed subnets'
                                              : 'Select subnet'
                                    }
                                />
                            </SelectTrigger>
                            <SelectContent>
                                {subnetOptions.map(subnet => (
                                    <SelectItem key={subnet.netuid} value={String(subnet.netuid)}>
                                        {subnet.netuid}{' '}
                                        {subnet.subnet_name || `Subnet ${subnet.netuid}`}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {subnetScreenerItems.length === 0 && screenerLoadError && (
                            <p className="text-muted-foreground text-xs">
                                Could not load the subnet list.{' '}
                                <button
                                    type="button"
                                    className="text-primary hover:underline"
                                    onClick={() => void refreshSubnets()}
                                >
                                    Retry
                                </button>
                            </p>
                        )}
                    </div>

                    {selectedNetuid !== null && (
                        <div className="bg-muted/30 border-border space-y-1 rounded-md border px-3 py-2 text-xs text-zinc-400">
                            {registrationInfoQuery.isError ? (
                                <p className="text-destructive">
                                    Could not load the registration cost.{' '}
                                    <button
                                        type="button"
                                        className="text-primary hover:underline"
                                        onClick={() => registrationInfoQuery.refetch()}
                                    >
                                        Retry
                                    </button>
                                </p>
                            ) : burnTao === null ? (
                                <p>Loading registration cost…</p>
                            ) : (
                                <>
                                    <p>
                                        • Current registration cost:{' '}
                                        <span className="text-foreground font-medium">
                                            {formatNumber(burnTao, 4)} τ
                                        </span>{' '}
                                        (burned, non-refundable)
                                    </p>
                                    <p>
                                        • The cost adjusts dynamically with registration demand —
                                        the amount charged at execution can differ slightly.
                                    </p>
                                    <p>
                                        • Registration slots per interval are limited; the chain
                                        rejects the transaction when the subnet's limit is hit.
                                    </p>
                                </>
                            )}
                        </div>
                    )}

                    {registrationClosed && (
                        <div className="bg-destructive/10 text-destructive border-destructive/20 flex items-start gap-2 rounded-lg border px-3 py-2 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiAlertCircle className="size-icon-sm sm:size-icon-lg mt-0.5 shrink-0 sm:mt-0" />
                            <span className="text-xs break-words sm:text-sm">
                                Registration is currently disabled on this subnet.
                            </span>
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
                                Success! Your hotkey is registered.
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
                    ) : (
                        <Button
                            type="button"
                            onClick={handleRegister}
                            disabled={!canSubmit}
                            className="w-full sm:w-auto"
                        >
                            {isSubmitting ? (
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
                            ) : burnTao !== null ? (
                                `Register — burn ${formatNumber(burnTao, 4)} τ`
                            ) : (
                                'Register'
                            )}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
