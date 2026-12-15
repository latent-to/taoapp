'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FiAlertCircle, FiCheckCircle, FiLoader, FiTrash2 } from 'react-icons/fi';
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
import { Input } from '@/components/ui/input';
import { useWallet } from '@/context/wallet-context';
import { useSubnetContext } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import {
    CHILD_SHARE_U64_MAX,
    encodeChildShareU64,
    getChildKeysDetailed,
    getCurrentBlockNumber,
    getPendingChildKeys,
    setChildren,
    type ChildShareInput,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { friendlyChildkeyError } from '@/lib/subtensor-validator';
import { formatAddress } from '@/lib/wallet-utils';

const SS58_REGEX = /^5[a-zA-Z0-9]{47}$/;
const BLOCK_SECONDS = 12;

interface ChildRow {
    hotkey: string;
    /** Percentage string as typed (0-100). */
    percent: string;
    /**
     * The on-chain share this row was loaded from. While the row stays
     * untouched its exact u64 is resubmitted, since the 2-decimal display
     * percent is lossy.
     */
    original?: { hotkey: string; percent: string; rawU64: string };
}

function isUntouched(row: ChildRow): boolean {
    return (
        row.original !== undefined &&
        row.original.hotkey === row.hotkey &&
        row.original.percent === row.percent
    );
}

/** The share exactly as it will be submitted: exact u64 if untouched, else the typed percent. */
function toShareInput(row: ChildRow): ChildShareInput {
    return isUntouched(row)
        ? { child: row.hotkey, rawU64: row.original!.rawU64 }
        : { child: row.hotkey.trim(), proportion: parseFloat(row.percent) / 100 };
}

interface SetChildkeysDialogProps {
    isOpen: boolean;
    onClose: () => void;
    /** Parent hotkey (owned by the connected coldkey). */
    hotkey: string;
    /** Subnets the hotkey is registered on (childkeys are set per subnet). */
    registeredNetuids: number[];
}

export function SetChildkeysDialog({
    isOpen,
    onClose,
    hotkey,
    registeredNetuids,
}: SetChildkeysDialogProps) {
    const {
        selectedAccount,
        accounts: walletAccounts,
        openModal: openConnectWalletModal,
    } = useWallet();
    const { api, isConnected } = useSubtensorApi();
    const { subnetScreenerItems } = useSubnetContext();
    const queryClient = useQueryClient();

    const [selectedNetuid, setSelectedNetuid] = useState<number | null>(null);
    // null = current children not loaded yet for the selected subnet.
    const [childRows, setChildRows] = useState<ChildRow[] | null>(null);
    const [childLoadFailed, setChildLoadFailed] = useState(false);
    // Set when a staged set_children update has not been applied yet: the
    // form is prefilled from it, and the banner shows when it lands.
    const [pendingInfo, setPendingInfo] = useState<{
        cooldownBlock: number;
        /** null when the header read failed — only the "~N min" label needs it. */
        currentBlock: number | null;
    } | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState('');

    // Generation guard: a slow children load for a previously selected subnet
    // (or hotkey) can never overwrite the currently edited rows.
    const childLoadGenRef = useRef(0);

    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const clearCloseTimer = () => {
        if (closeTimerRef.current !== null) {
            clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    };
    useEffect(() => clearCloseTimer, []);

    const formAccountRef = useRef<string | null>(null);
    const formMatchesAccount = formAccountRef.current === (selectedAccount?.address ?? null);

    useEffect(() => {
        if (isOpen) {
            if (isSubmitting && txStatus !== 'finalized') return;
            clearCloseTimer();
            formAccountRef.current = selectedAccount?.address ?? null;
            childLoadGenRef.current++;
            setSelectedNetuid(registeredNetuids.length === 1 ? registeredNetuids[0] : null);
            setChildRows(null);
            setChildLoadFailed(false);
            setPendingInfo(null);
            setError('');
            setTxStatus('idle');
            setIsSubmitting(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, hotkey, selectedAccount?.address]);

    // Load the on-chain children whenever the subnet changes. A staged
    // set_children update (PendingChildKeys) supersedes the applied set:
    // editing must start from it, or submitting would silently replace the
    // pending update with the stale applied list.
    useEffect(() => {
        if (!isOpen || selectedNetuid === null || !api || !isConnected) {
            // Invalidate any in-flight load: without a valid target (e.g. a
            // reopen briefly running with the previous subnet still in
            // state), a late result must not populate the editor.
            childLoadGenRef.current++;
            return;
        }
        const generation = ++childLoadGenRef.current;
        setChildRows(null);
        setChildLoadFailed(false);
        setPendingInfo(null);
        Promise.all([
            getChildKeysDetailed(api, hotkey, selectedNetuid),
            getPendingChildKeys(api, hotkey, selectedNetuid),
            // Best-effort: only the "~N min" label needs the block; pending
            // vs applied is decided without it, so a header failure must
            // not block editing.
            getCurrentBlockNumber(api).catch((): null => null),
        ])
            .then(([applied, pending, currentBlock]) => {
                if (generation !== childLoadGenRef.current) return;
                const children = pending ? pending.children : applied;
                setChildRows(
                    children.map(share => {
                        const percent = (share.proportion * 100).toFixed(2).replace(/\.?0+$/, '');
                        return {
                            hotkey: share.child,
                            percent,
                            original: { hotkey: share.child, percent, rawU64: share.rawU64 },
                        };
                    })
                );
                setPendingInfo(
                    pending ? { cooldownBlock: pending.cooldownBlock, currentBlock } : null
                );
            })
            .catch(() => {
                if (generation !== childLoadGenRef.current) return;
                // Editing must start from the REAL effective child set (the
                // applied or pending read unknown blocks the form): without
                // it, submitting would silently replace unknown children.
                setChildLoadFailed(true);
            });
    }, [isOpen, selectedNetuid, api, isConnected, hotkey]);

    const getSubnetName = (netuid: number) =>
        subnetScreenerItems.find(s => s.netuid === netuid)?.subnet_name || `Subnet ${netuid}`;

    // Total from the exact u64s that will be submitted, not from the 2-decimal
    // display percents: an equal split that is 100% on chain shows as 99.99%
    // per-row, which would otherwise invite a remainder share that fails the
    // u64 cap (or block a set that is already valid). Rows that cannot be
    // encoded yet (blank, out of range) count as zero; rowsValid rejects them.
    const totalU64 = useMemo(
        () =>
            (childRows ?? []).reduce((sum, row) => {
                try {
                    return sum + encodeChildShareU64(toShareInput(row));
                } catch {
                    return sum;
                }
            }, BigInt(0)),
        [childRows]
    );
    const totalPercent =
        Number(
            (totalU64 * BigInt(10_000) + CHILD_SHARE_U64_MAX / BigInt(2)) / CHILD_SHARE_U64_MAX
        ) / 100;
    const rowsValid = useMemo(() => {
        if (!childRows) return false;
        const seen = new Set<string>();
        for (const row of childRows) {
            const percent = parseFloat(row.percent);
            if (!SS58_REGEX.test(row.hotkey)) return false;
            if (row.hotkey === hotkey) return false;
            if (seen.has(row.hotkey)) return false;
            // An untouched row resubmits its exact u64, so its (possibly
            // rounded-to-0) display percent need not validate.
            if (!isUntouched(row) && (Number.isNaN(percent) || percent <= 0 || percent > 100)) {
                return false;
            }
            seen.add(row.hotkey);
        }
        return totalU64 <= CHILD_SHARE_U64_MAX;
    }, [childRows, hotkey, totalU64]);

    const canSubmit =
        !isSubmitting &&
        isConnected &&
        formMatchesAccount &&
        selectedNetuid !== null &&
        childRows !== null &&
        rowsValid;

    function updateRow(index: number, patch: Partial<ChildRow>) {
        setChildRows(rows =>
            rows ? rows.map((row, i) => (i === index ? { ...row, ...patch } : row)) : rows
        );
    }

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) {
            setError(friendlyChildkeyError(message));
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

    async function handleSubmit() {
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }
        if (!selectedAccount || selectedNetuid === null || childRows === null) return;
        if (formAccountRef.current !== selectedAccount.address) {
            setError('The connected wallet changed — the form has been rebuilt for it.');
            return;
        }

        setIsSubmitting(true);
        setError('');
        setTxStatus('preparing');

        try {
            await setChildren(
                api,
                hotkey,
                selectedNetuid,
                childRows.map(toShareInput),
                selectedAccount,
                {
                    account: selectedAccount,
                    allAccounts: walletAccounts,
                    onStatusChange: handleStatusChange,
                }
            );

            setTxStatus('finalized');
            queryClient.invalidateQueries({ queryKey: ['my-validators-details'] });
            closeTimerRef.current = setTimeout(() => {
                closeTimerRef.current = null;
                setTxStatus('idle');
                setIsSubmitting(false);
                onClose();
            }, 2000);
        } catch (err: any) {
            setError(friendlyChildkeyError(err.message || 'Failed to set child hotkeys'));
            setTxStatus('error');
            setIsSubmitting(false);
        }
    }

    const isSuccess = txStatus === 'finalized';

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="max-w-[calc(100vw-2rem)] overflow-hidden sm:max-w-[560px]">
                <DialogHeader>
                    <DialogTitle className="text-lg sm:text-xl">Set Child Hotkeys</DialogTitle>
                    <DialogDescription className="text-sm">
                        Delegates a share of this hotkey's stake weight on a subnet to child
                        hotkeys. Submitting replaces the subnet's entire child set; an empty list
                        removes all children.
                    </DialogDescription>
                </DialogHeader>

                <div className="min-w-0 space-y-3 sm:space-y-4">
                    <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs sm:text-sm">
                            Parent hotkey
                        </label>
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
                                        registeredNetuids.length === 0
                                            ? 'Hotkey is not registered on any subnet'
                                            : 'Select subnet'
                                    }
                                />
                            </SelectTrigger>
                            <SelectContent>
                                {registeredNetuids.map(netuid => (
                                    <SelectItem key={netuid} value={String(netuid)}>
                                        {netuid} {getSubnetName(netuid)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {selectedNetuid !== null && childRows === null && !childLoadFailed && (
                        <div className="text-muted-foreground flex items-center gap-2 text-xs">
                            <FiLoader className="size-icon-sm shrink-0 animate-spin" />
                            <span>Loading current child hotkeys…</span>
                        </div>
                    )}
                    {childLoadFailed && (
                        <div className="text-muted-foreground flex items-center gap-2 text-xs">
                            <FiAlertCircle className="size-icon-sm shrink-0" />
                            <span>
                                Could not load the current child set.{' '}
                                <button
                                    type="button"
                                    className="text-primary hover:underline"
                                    onClick={() => {
                                        // Re-trigger the load effect.
                                        const netuid = selectedNetuid;
                                        setSelectedNetuid(null);
                                        setTimeout(() => setSelectedNetuid(netuid), 0);
                                    }}
                                >
                                    Retry
                                </button>
                            </span>
                        </div>
                    )}

                    {childRows !== null && pendingInfo !== null && (
                        <div className="border-warning/20 bg-warning/10 text-warning flex items-start gap-2 rounded-lg border px-3 py-2 sm:gap-3 sm:px-4 sm:py-3">
                            <FiAlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                            <span className="text-xs break-words sm:text-sm">
                                A previous update is still pending and applies around block{' '}
                                {pendingInfo.cooldownBlock.toLocaleString()}
                                {pendingInfo.currentBlock != null &&
                                    pendingInfo.cooldownBlock > pendingInfo.currentBlock &&
                                    ` (~${Math.ceil(
                                        ((pendingInfo.cooldownBlock - pendingInfo.currentBlock) *
                                            BLOCK_SECONDS) /
                                            60
                                    )} min)`}
                                . The list below shows that pending set; submitting replaces it.
                            </span>
                        </div>
                    )}

                    {childRows !== null && (
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <label className="text-muted-foreground text-xs sm:text-sm">
                                    Child hotkeys
                                </label>
                                <span
                                    className={
                                        totalU64 > CHILD_SHARE_U64_MAX
                                            ? 'text-destructive text-xs'
                                            : 'text-xs text-zinc-400'
                                    }
                                >
                                    Total: {totalPercent.toFixed(2)}%
                                </span>
                            </div>
                            {childRows.length === 0 && (
                                <p className="text-muted-foreground text-xs">
                                    No child hotkeys. Add one below, or submit an empty list to
                                    clear existing children.
                                </p>
                            )}
                            {childRows.map((row, index) => (
                                <div key={index} className="flex items-center gap-2">
                                    <Input
                                        placeholder="Child hotkey (SS58 address)"
                                        value={row.hotkey}
                                        onChange={e => updateRow(index, { hotkey: e.target.value })}
                                        disabled={isSubmitting}
                                        className="font-mono text-xs"
                                    />
                                    <Input
                                        type="number"
                                        min="0"
                                        max="100"
                                        step="any"
                                        placeholder="%"
                                        value={row.percent}
                                        onChange={e =>
                                            updateRow(index, { percent: e.target.value })
                                        }
                                        disabled={isSubmitting}
                                        className="w-24 text-right"
                                    />
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        onClick={() =>
                                            setChildRows(rows =>
                                                rows ? rows.filter((_, i) => i !== index) : rows
                                            )
                                        }
                                        disabled={isSubmitting}
                                        aria-label="Remove child hotkey"
                                    >
                                        <FiTrash2 size={14} />
                                    </Button>
                                </div>
                            ))}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                    setChildRows(rows => [
                                        ...(rows ?? []),
                                        { hotkey: '', percent: '' },
                                    ])
                                }
                                disabled={isSubmitting}
                            >
                                Add child hotkey
                            </Button>
                            {childRows.length > 0 && !rowsValid && (
                                <p className="text-destructive text-xs">
                                    Each row needs a valid SS58 address (distinct from the parent
                                    and from each other) and a share between 0 and 100%; shares must
                                    sum to at most 100%.
                                </p>
                            )}
                        </div>
                    )}

                    <div className="bg-surface text-muted-foreground space-y-1 rounded-md border px-3 py-2 text-xs">
                        <p>
                            • Changes take effect after a chain-enforced cooldown, and successive
                            updates are rate-limited.
                        </p>
                        <p>
                            • A child hotkey validates with the delegated share of the parent's
                            stake weight; emissions on that share flow through the child (minus its
                            childkey take).
                        </p>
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
                                Success! Child hotkeys submitted — they apply after the chain
                                cooldown.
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
                            onClick={handleSubmit}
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
                            ) : childRows !== null && childRows.length === 0 ? (
                                'Clear child hotkeys'
                            ) : (
                                'Set child hotkeys'
                            )}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
