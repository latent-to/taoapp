'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FiAlertCircle, FiCheckCircle, FiLoader } from 'react-icons/fi';
import { Identicon } from '@polkadot/react-identicon';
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
import { Input } from '@/components/ui/input';
import { useWallet } from '@/context/wallet-context';
import { useSubnetContext } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useColdkeyLocks, useLockRates } from '@/hooks/subtensor';
import {
    getStakeInfoForColdkey,
    lockStake,
    taoToRao,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { friendlyLockError, getSubnetOwnerHotkey } from '@/lib/subtensor-locks';
import { Checkbox } from '@/components/ui/checkbox';
import { formatAddress } from '@/lib/wallet-utils';
import { formatNumber } from '@/lib/data-utils';

const OTHER_HOTKEY = '__other__';
const SS58_REGEX = /^5[a-zA-Z0-9]{47}$/;
const BLOCK_SECONDS = 12;

interface StakeRow {
    netuid: number;
    stake: number;
    validator: string;
}

interface LockAlphaDialogProps {
    isOpen: boolean;
    onClose: () => void;
    prefill?: { netuid: number; hotkey: string };
}

export function LockAlphaDialog({ isOpen, onClose, prefill }: LockAlphaDialogProps) {
    const {
        selectedAccount,
        accounts: walletAccounts,
        openModal: openConnectWalletModal,
    } = useWallet();
    const { api, isConnected } = useSubtensorApi();
    const { subnetScreenerItems } = useSubnetContext();
    const { data: rates } = useLockRates();
    // Locks of the SIGNING account (not the viewed portfolio coldkey), so
    // top-up detection and the max always match the wallet that will sign.
    const existingLocksQuery = useColdkeyLocks(selectedAccount?.address);
    const existingLocks = existingLocksQuery.data;
    // Undefined means UNKNOWN (query in flight or failed), not "no lock" —
    // submitting in that state could pin the wrong hotkey or over-max the
    // amount, so submission is gated until the lock status is known.
    const lockStatusKnown = existingLocks !== undefined;
    const queryClient = useQueryClient();

    const [stakeRows, setStakeRows] = useState<StakeRow[] | null>(null);
    const [stakeLoadFailed, setStakeLoadFailed] = useState(false);
    const [selectedNetuid, setSelectedNetuid] = useState<number | null>(prefill?.netuid ?? null);
    const [selectedHotkey, setSelectedHotkey] = useState<string>(prefill?.hotkey ?? '');
    const [customHotkey, setCustomHotkey] = useState('');
    const [amount, setAmount] = useState('');
    const [lockPerpetual, setLockPerpetual] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState('');

    // Generation guard: every form reset invalidates in-flight stake fetches,
    // so a slow response for a previous signing account can never overwrite
    // the rows (or error state) of the current one.
    const stakeLoadGenRef = useRef(0);
    const loadStakeInfo = useCallback(async () => {
        if (!api || !isConnected || !selectedAccount) return;
        const generation = ++stakeLoadGenRef.current;
        setStakeLoadFailed(false);
        // Clear the previous load's error banner when a retry starts; stake
        // loads only run while the form is fresh (stakeRows === null), so no
        // transaction error can be on screen to clobber.
        setError('');
        try {
            const rows = await getStakeInfoForColdkey(api, selectedAccount.address);
            if (generation === stakeLoadGenRef.current) {
                setStakeRows(rows);
            }
        } catch (err: any) {
            if (generation === stakeLoadGenRef.current) {
                // Distinguish a FAILED load from an in-flight one: stakeRows
                // stays null in both, so the flag drives the placeholder and
                // an inline retry.
                setStakeLoadFailed(true);
                setError(err.message || 'Failed to load stake info');
            }
        }
    }, [api, isConnected, selectedAccount]);

    // Auto-close timer after a successful lock. Cleared on reopen, manual
    // close, and unmount so a stale timer can never close a later dialog
    // session or leave isSubmitting stuck.
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const clearCloseTimer = useCallback(() => {
        if (closeTimerRef.current !== null) {
            clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }, []);
    useEffect(() => clearCloseTimer, [clearCloseTimer]);

    // The account the current form state was built for. When it stops
    // matching the connected account (possible while a submission blocks the
    // reset below), submission is disabled rather than signing another
    // wallet's transaction with this form's subnet/hotkey/amount.
    const formAccountRef = useRef<string | null>(null);
    const formMatchesAccount = formAccountRef.current === (selectedAccount?.address ?? null);

    // Reset the form when the dialog (re)opens — and when the connected
    // account changes while it is open, since the stake list, max, and
    // top-up detection all belong to the signing account. A separate effect
    // loads stake info so a late API connection does not wipe user input.
    useEffect(() => {
        if (isOpen) {
            // Never reset mid-submission: clearing isSubmitting while a
            // signed extrinsic is in flight would allow a second submission.
            // The form-account mismatch above keeps the stale form unusable.
            if (isSubmitting && txStatus !== 'finalized') return;
            clearCloseTimer();
            formAccountRef.current = selectedAccount?.address ?? null;
            stakeLoadGenRef.current++;
            setStakeRows(null);
            setStakeLoadFailed(false);
            setSelectedNetuid(prefill?.netuid ?? null);
            setSelectedHotkey(prefill?.hotkey ?? '');
            setCustomHotkey('');
            setAmount('');
            setLockPerpetual(false);
            setError('');
            setTxStatus('idle');
            setIsSubmitting(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, prefill?.netuid, prefill?.hotkey, selectedAccount?.address, clearCloseTimer]);

    useEffect(() => {
        if (isOpen && stakeRows === null) {
            loadStakeInfo();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, stakeRows === null, loadStakeInfo]);

    // Subnets where the coldkey has alpha staked (root excluded: root stake
    // is TAO, not alpha, and cannot be conviction-locked).
    const stakedSubnets = useMemo(() => {
        if (!stakeRows) return [];
        const byNetuid = new Map<number, number>();
        for (const row of stakeRows) {
            if (row.netuid === 0) continue;
            byNetuid.set(row.netuid, (byNetuid.get(row.netuid) ?? 0) + row.stake);
        }
        return [...byNetuid.entries()]
            .map(([netuid, stake]) => ({ netuid, stake }))
            .sort((a, b) => b.stake - a.stake);
    }, [stakeRows]);

    const existingLock = useMemo(
        () => existingLocks?.find(lock => lock.netuid === selectedNetuid) ?? null,
        [existingLocks, selectedNetuid]
    );
    const isTopUp = !!existingLock;

    const stakedHotkeys = useMemo(() => {
        if (!stakeRows || selectedNetuid === null) return [];
        return stakeRows
            .filter(row => row.netuid === selectedNetuid)
            .sort((a, b) => b.stake - a.stake);
    }, [stakeRows, selectedNetuid]);

    // Subnet owner hotkey for the selected subnet: locks targeting it get
    // instant full conviction (pinned to mass), so it is the suggested
    // default for a new lock.
    const { data: ownerHotkey, isFetched: ownerHotkeyFetched } = useQuery({
        queryKey: ['subnet-owner-hotkey', selectedNetuid],
        queryFn: async () => {
            if (!api) throw new Error('API not connected');
            return await getSubnetOwnerHotkey(api, selectedNetuid!);
        },
        enabled: selectedNetuid !== null && !!api && api.stats?.active !== undefined,
        staleTime: 60 * 60 * 1000,
    });

    const hotkeyOptions = useMemo(() => {
        const options: Array<{ address: string; stake: number | null; isOwner: boolean }> = [];
        if (ownerHotkey) {
            const ownStake = stakedHotkeys.find(row => row.validator === ownerHotkey);
            options.push({ address: ownerHotkey, stake: ownStake?.stake ?? null, isOwner: true });
        }
        for (const row of stakedHotkeys) {
            if (row.validator === ownerHotkey) continue;
            options.push({ address: row.validator, stake: row.stake, isOwner: false });
        }
        return options;
    }, [ownerHotkey, stakedHotkeys]);

    // Default the hotkey when the subnet changes: the existing lock's hotkey
    // (chain rejects any other for top-ups); otherwise clear it so the
    // default effect below picks one exactly once, without overriding a
    // user's later choice.
    useEffect(() => {
        if (selectedNetuid === null) return;
        if (existingLock) {
            setSelectedHotkey(existingLock.hotkey);
        } else if (!prefill) {
            setSelectedHotkey('');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedNetuid, existingLock?.hotkey]);

    // Suggested default for a new lock: the subnet owner hotkey (instant
    // conviction), falling back to the largest-stake hotkey.
    useEffect(() => {
        if (selectedNetuid === null || existingLock || prefill) return;
        if (selectedHotkey !== '' || !ownerHotkeyFetched) return;
        const suggested = ownerHotkey ?? stakedHotkeys[0]?.validator;
        if (suggested) {
            setSelectedHotkey(suggested);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        selectedNetuid,
        existingLock,
        selectedHotkey,
        ownerHotkeyFetched,
        ownerHotkey,
        stakedHotkeys,
    ]);

    const totalStakeOnSubnet = useMemo(
        () => stakedHotkeys.reduce((sum, row) => sum + row.stake, 0),
        [stakedHotkeys]
    );
    // The chain caps the lock at the coldkey's total alpha staked on the
    // subnet; existing locked mass already counts toward that total.
    const maxLockable = Math.max(0, totalStakeOnSubnet - (existingLock?.lockedMass ?? 0));

    const effectiveHotkey = selectedHotkey === OTHER_HOTKEY ? customHotkey.trim() : selectedHotkey;
    const amountNum = parseFloat(amount);
    const amountValid = !Number.isNaN(amountNum) && amountNum > 0 && amountNum <= maxLockable;
    const hotkeyValid = SS58_REGEX.test(effectiveHotkey);
    const canSubmit =
        !isSubmitting &&
        isConnected &&
        formMatchesAccount &&
        lockStatusKnown &&
        selectedNetuid !== null &&
        hotkeyValid &&
        amountValid;

    // Each milestone is rounded from raw blocks (not from rounded days) so
    // e.g. 3τ = 129.8 d displays as ~130, not 3 × 43 = 129.
    const maturityDays = rates ? Math.round((rates.maturityRate * BLOCK_SECONDS) / 86_400) : null;
    const maturityHalfDays = rates
        ? Math.round((rates.maturityRate * Math.LN2 * BLOCK_SECONDS) / 86_400)
        : null;
    const maturity3Days = rates
        ? Math.round((rates.maturityRate * 3 * BLOCK_SECONDS) / 86_400)
        : null;

    const getSubnetName = (netuid: number) =>
        subnetScreenerItems.find(s => s.netuid === netuid)?.subnet_name || `Subnet ${netuid}`;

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

    async function handleLock() {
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
            await lockStake(
                api,
                effectiveHotkey,
                selectedNetuid,
                BigInt(taoToRao(amountNum)),
                lockPerpetual && !isTopUp,
                selectedAccount,
                {
                    account: selectedAccount,
                    allAccounts: walletAccounts,
                    onStatusChange: handleStatusChange,
                }
            );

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
            setError(friendlyLockError(err.message || 'Failed to lock stake'));
            setTxStatus('error');
            setIsSubmitting(false);
        }
    }

    const isSuccess = txStatus === 'finalized';

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="max-w-[calc(100vw-2rem)] overflow-hidden sm:max-w-[520px]">
                <DialogHeader>
                    <DialogTitle className="text-lg sm:text-xl">
                        {isTopUp ? 'Top Up Lock' : 'Lock Alpha'}
                    </DialogTitle>
                    <DialogDescription className="text-sm">
                        Locking alpha to a conviction hotkey builds conviction, a public on-chain
                        signal of commitment. Locked alpha keeps earning rewards, but your stake on
                        the subnet cannot drop below the locked amount.
                    </DialogDescription>
                </DialogHeader>

                <div className="min-w-0 space-y-3 sm:space-y-4">
                    {/* Subnet */}
                    <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs sm:text-sm">Subnet</label>
                        {prefill ? (
                            <div className="bg-surface rounded-md border px-3 py-2 text-sm">
                                {selectedNetuid} {getSubnetName(selectedNetuid!)}
                            </div>
                        ) : (
                            <Select
                                value={selectedNetuid !== null ? String(selectedNetuid) : ''}
                                onValueChange={value => setSelectedNetuid(Number(value))}
                                disabled={stakeRows === null || isSubmitting}
                            >
                                <SelectTrigger>
                                    <SelectValue
                                        placeholder={
                                            // stakeRows === null means "not
                                            // loaded yet" (also while the
                                            // chain API is still connecting)
                                            // — only a loaded empty result
                                            // means no stake.
                                            stakeLoadFailed
                                                ? 'Failed to load staked subnets'
                                                : stakeRows === null
                                                  ? 'Loading staked subnets...'
                                                  : stakedSubnets.length === 0
                                                    ? 'No alpha stake found'
                                                    : 'Select subnet'
                                        }
                                    />
                                </SelectTrigger>
                                <SelectContent>
                                    {stakedSubnets.map(({ netuid, stake }) => (
                                        <SelectItem key={netuid} value={String(netuid)}>
                                            {netuid} {getSubnetName(netuid)} —{' '}
                                            {formatNumber(stake, 2)} α staked
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                        {stakeLoadFailed && (
                            <p className="text-muted-foreground text-xs">
                                Could not load your staked subnets.{' '}
                                <button
                                    type="button"
                                    className="text-foreground hover:underline"
                                    onClick={() => loadStakeInfo()}
                                >
                                    Retry
                                </button>
                            </p>
                        )}
                    </div>

                    {/* Hotkey */}
                    {selectedNetuid !== null && (
                        <div className="space-y-1.5">
                            <label className="text-muted-foreground text-xs sm:text-sm">
                                Conviction hotkey
                            </label>
                            {isTopUp ? (
                                <>
                                    <div className="bg-muted/30 border-border flex items-center gap-2 rounded-md border px-3 py-2">
                                        <Identicon value={existingLock!.hotkey} size={16} />
                                        <span className="font-mono text-xs sm:text-sm">
                                            {formatAddress(existingLock!.hotkey)}
                                        </span>
                                    </div>
                                    <p className="text-xs text-zinc-500">
                                        Top-ups must go to your existing conviction hotkey. Current
                                        lock: {formatNumber(existingLock!.lockedMass, 4)} α.
                                    </p>
                                </>
                            ) : (
                                <>
                                    <Select
                                        value={selectedHotkey}
                                        onValueChange={setSelectedHotkey}
                                        disabled={isSubmitting}
                                    >
                                        <SelectTrigger>
                                            <SelectValue placeholder="Select hotkey" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {hotkeyOptions.map(option => (
                                                <SelectItem
                                                    key={option.address}
                                                    value={option.address}
                                                >
                                                    {formatAddress(option.address)}
                                                    {option.isOwner && ' — Subnet owner'}
                                                    {option.stake !== null &&
                                                        ` — ${formatNumber(option.stake, 2)} α staked`}
                                                </SelectItem>
                                            ))}
                                            <SelectItem value={OTHER_HOTKEY}>
                                                Other hotkey…
                                            </SelectItem>
                                        </SelectContent>
                                    </Select>
                                    {selectedHotkey === OTHER_HOTKEY && (
                                        <Input
                                            placeholder="Conviction hotkey (SS58 address)"
                                            value={customHotkey}
                                            onChange={e => setCustomHotkey(e.target.value)}
                                            disabled={isSubmitting}
                                            className="font-mono text-xs"
                                        />
                                    )}
                                    {selectedHotkey === OTHER_HOTKEY &&
                                        customHotkey.trim() !== '' &&
                                        !hotkeyValid && (
                                            <p className="text-destructive text-xs">
                                                Invalid SS58 address.
                                            </p>
                                        )}
                                    {selectedHotkey === ownerHotkey && (
                                        <p className="text-xs text-zinc-500">
                                            Locks to the subnet owner's hotkey reach full conviction
                                            instantly.
                                        </p>
                                    )}
                                </>
                            )}
                        </div>
                    )}

                    {/* Amount */}
                    {selectedNetuid !== null && (
                        <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                                <label className="text-muted-foreground text-xs sm:text-sm">
                                    Amount (α)
                                </label>
                                <button
                                    type="button"
                                    className="text-primary text-xs hover:underline"
                                    onClick={() => setAmount(String(maxLockable))}
                                    disabled={isSubmitting}
                                >
                                    Max: {formatNumber(maxLockable, 4)} α
                                </button>
                            </div>
                            <Input
                                type="number"
                                min="0"
                                step="any"
                                placeholder="0.0"
                                value={amount}
                                onChange={e => setAmount(e.target.value)}
                                disabled={isSubmitting}
                            />
                            {amount !== '' && !amountValid && (
                                <p className="text-destructive text-xs">
                                    Amount must be between 0 and {formatNumber(maxLockable, 4)} α
                                    (your unlocked alpha staked on this subnet).
                                </p>
                            )}
                            {isTopUp && amountValid && (
                                <p className="text-xs text-zinc-500">
                                    New locked total:{' '}
                                    {formatNumber(existingLock!.lockedMass + amountNum, 4)} α
                                </p>
                            )}
                        </div>
                    )}

                    {/* Mode (new locks only; existing locks switch mode from the Locks table) */}
                    {selectedNetuid !== null && !isTopUp && (
                        <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-300 sm:text-sm">
                            <Checkbox
                                checked={lockPerpetual}
                                onCheckedChange={checked => setLockPerpetual(checked === true)}
                                disabled={isSubmitting}
                                className="mt-0.5"
                            />
                            <span>
                                Lock perpetually — the locked mass will not decay until you switch
                                the lock back to decaying (one signature, batched on-chain).
                            </span>
                        </label>
                    )}

                    {selectedAccount && !lockStatusKnown && (
                        <div className="text-muted-foreground flex items-center gap-2 text-xs">
                            {existingLocksQuery.isError ? (
                                <>
                                    <FiAlertCircle className="size-icon-sm shrink-0" />
                                    <span>
                                        Could not check your existing lock status.{' '}
                                        <button
                                            type="button"
                                            className="text-foreground hover:underline"
                                            onClick={() => existingLocksQuery.refetch()}
                                        >
                                            Retry
                                        </button>
                                    </span>
                                </>
                            ) : (
                                <>
                                    <FiLoader className="size-icon-sm shrink-0 animate-spin" />
                                    <span>Checking your existing lock status…</span>
                                </>
                            )}
                        </div>
                    )}

                    <div className="bg-muted/30 border-border space-y-1 rounded-md border px-3 py-2 text-xs text-zinc-400">
                        {lockPerpetual && !isTopUp ? (
                            <p>
                                • This lock starts perpetual: it will not decay until you switch it
                                to decaying (a public on-chain signal).
                            </p>
                        ) : (
                            <p>• New locks start in decaying mode; you can switch to perpetual.</p>
                        )}
                        <p>• Locked alpha continues to earn staking rewards.</p>
                        <p>
                            • Your stake on this subnet cannot be unstaked below the locked amount.
                        </p>
                        {maturityDays != null && (
                            <p>
                                • Conviction grows toward the locked amount: ~50% after ~
                                {maturityHalfDays} days, ~63% after ~{maturityDays} days, ~95% after
                                ~{maturity3Days} days.
                            </p>
                        )}
                    </div>

                    {error && (
                        <div className="bg-destructive/10 text-destructive border-destructive/20 flex items-start gap-2 rounded-lg border px-3 py-2 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiAlertCircle className="size-icon-sm sm:size-icon-lg mt-0.5 shrink-0 sm:mt-0" />
                            <span className="text-xs break-words sm:text-sm">{error}</span>
                        </div>
                    )}

                    {isSuccess && (
                        <div className="flex items-start gap-2 rounded-lg border border-green-500/20 bg-green-500/10 px-3 py-2 text-green-500 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiCheckCircle className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0 sm:h-5 sm:w-5" />
                            <span className="m-0 text-xs sm:text-sm">
                                Success! Your alpha is locked.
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
                            onClick={handleLock}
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
                            ) : isTopUp ? (
                                'Top Up Lock'
                            ) : (
                                'Lock Alpha'
                            )}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
