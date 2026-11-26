'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { FiLoader, FiCheck, FiAlertCircle, FiAlertTriangle } from 'react-icons/fi';
import { Identicon } from '@polkadot/react-identicon';
import { formatAddress } from '@/lib/wallet-utils';
import { sanitizeErrorMessage } from '@/lib/utils';
import {
    getColdkeyBalance,
    queryAllProxiesForAccount,
    revokeProxiesBatch,
    estimateRevokeProxyFee,
    raoToTao,
    type OnChainProxyFull,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import type { WalletAccount } from '@/types/wallet';

interface RevokeProxyModalProps {
    isOpen: boolean;
    accounts: WalletAccount[];
    onClose: () => void;
    onSuccess?: (revoked: OnChainProxyFull[], realAddress: string) => void;
    prefillReal?: string;
    prefillProxy?: { delegate: string; proxyType: string; delay: number };
}

type ModalStatus = 'idle' | 'submitting' | 'success' | 'error';

interface ProxyGroup {
    delegate: string;
    proxies: (OnChainProxyFull & { globalIndex: number })[];
}

export function RevokeProxyModal({
    isOpen,
    accounts,
    onClose,
    onSuccess,
    prefillReal,
    prefillProxy,
}: RevokeProxyModalProps) {
    const { api } = useSubtensorApi();

    const connectedAccounts = useMemo(() => {
        const seen = new Set<string>();
        return accounts.filter(a => {
            if (a.proxy) return false;
            if (seen.has(a.address)) return false;
            seen.add(a.address);
            return true;
        });
    }, [accounts]);

    const [realAccountKey, setRealAccountKey] = useState('');
    const [allProxies, setAllProxies] = useState<OnChainProxyFull[]>([]);
    const [loading, setLoading] = useState(false);
    const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());

    const [balance, setBalance] = useState<number | null>(null);
    const [balanceLoading, setBalanceLoading] = useState(false);
    const [feeEstimate, setFeeEstimate] = useState<{ fee: bigint; depositRefund: bigint } | null>(
        null
    );

    const [status, setStatus] = useState<ModalStatus>('idle');
    const [statusMessage, setStatusMessage] = useState('');
    const [error, setError] = useState('');
    const [confirmOpen, setConfirmOpen] = useState(false);

    const realAccount = useMemo(
        () => connectedAccounts.find(a => a.address === realAccountKey),
        [connectedAccounts, realAccountKey]
    );

    const groupedProxies = useMemo<ProxyGroup[]>(() => {
        const map = new Map<string, ProxyGroup>();
        allProxies.forEach((p, i) => {
            let group = map.get(p.delegate);
            if (!group) {
                group = { delegate: p.delegate, proxies: [] };
                map.set(p.delegate, group);
            }
            group.proxies.push({ ...p, globalIndex: i });
        });
        return Array.from(map.values());
    }, [allProxies]);

    const selectedProxies = useMemo(
        () => allProxies.filter((_, i) => selectedIndices.has(i)),
        [allProxies, selectedIndices]
    );

    // Prefill real account
    useEffect(() => {
        if (!isOpen) return;
        if (prefillReal) {
            const match = connectedAccounts.find(a => a.address === prefillReal);
            if (match) setRealAccountKey(match.address);
        }
    }, [isOpen, prefillReal, connectedAccounts]);

    // Reset on close
    useEffect(() => {
        if (isOpen) return;
        setRealAccountKey('');
        setAllProxies([]);
        setSelectedIndices(new Set());
        setBalance(null);
        setFeeEstimate(null);
        setStatus('idle');
        setStatusMessage('');
        setError('');
        setConfirmOpen(false);
        setLoading(false);
        setBalanceLoading(false);
    }, [isOpen]);

    // Load all proxies when real account changes
    useEffect(() => {
        if (!api || !realAccount?.address || !isOpen) {
            setAllProxies([]);
            setSelectedIndices(new Set());
            return;
        }
        let cancelled = false;
        setLoading(true);
        queryAllProxiesForAccount(api, realAccount.address).then(results => {
            if (cancelled) return;
            setAllProxies(results);
            setLoading(false);

            // Auto-select prefilled proxy
            if (prefillProxy) {
                const idx = results.findIndex(
                    p =>
                        p.delegate === prefillProxy.delegate &&
                        p.proxyType === prefillProxy.proxyType &&
                        p.delay === prefillProxy.delay
                );
                if (idx >= 0) setSelectedIndices(new Set([idx]));
            }
        });
        return () => {
            cancelled = true;
        };
    }, [api, realAccount?.address, isOpen, prefillProxy]);

    // Load balance
    useEffect(() => {
        if (!realAccount?.address || !api) {
            setBalance(null);
            return;
        }
        setBalanceLoading(true);
        getColdkeyBalance(api, realAccount.address)
            .then(b => setBalance(b))
            .catch(() => setBalance(null))
            .finally(() => setBalanceLoading(false));
    }, [realAccount?.address, api]);

    // Estimate fee when selection changes
    useEffect(() => {
        if (!api || !realAccount?.address || selectedProxies.length === 0) {
            setFeeEstimate(null);
            return;
        }
        let cancelled = false;
        estimateRevokeProxyFee(api, realAccount.address, selectedProxies, allProxies.length)
            .then(result => {
                if (!cancelled) setFeeEstimate(result);
            })
            .catch(() => {
                if (!cancelled) setFeeEstimate(null);
            });
        return () => {
            cancelled = true;
        };
    }, [api, realAccount?.address, selectedProxies, allProxies.length]);

    const totalFee = feeEstimate ? raoToTao(Number(feeEstimate.fee)) : null;
    const depositRefund = feeEstimate ? raoToTao(Number(feeEstimate.depositRefund)) : null;
    const hasInsufficientBalance = balance !== null && totalFee !== null && balance < totalFee;

    const canSubmit =
        (status === 'idle' || status === 'error') &&
        !!api &&
        !!realAccount &&
        selectedProxies.length > 0 &&
        !hasInsufficientBalance &&
        !balanceLoading &&
        !loading;

    const toggleProxy = (index: number) => {
        setSelectedIndices(prev => {
            const next = new Set(prev);
            if (next.has(index)) next.delete(index);
            else next.add(index);
            return next;
        });
    };

    const toggleAll = () => {
        if (selectedIndices.size === allProxies.length) {
            setSelectedIndices(new Set());
        } else {
            setSelectedIndices(new Set(allProxies.map((_, i) => i)));
        }
    };

    const handleTransactionStatus = useCallback((txStatus: TransactionStatus, message?: string) => {
        const messages: Partial<Record<TransactionStatus, string>> = {
            preparing: 'Preparing transaction...',
            signing: 'Please approve in your wallet extension',
            broadcasting: 'Sent to network — confirming in ~12 seconds...',
            inBlock: 'In a block — waiting for finalization...',
            finalized: 'Proxy relationship(s) revoked successfully!',
            error: message ? sanitizeErrorMessage(message) : 'Transaction failed',
        };
        setStatusMessage(messages[txStatus] || message || '');
    }, []);

    const handleSubmit = async () => {
        if (!canSubmit || !realAccount || !api) return;

        setStatus('submitting');
        setError('');
        setStatusMessage('');

        try {
            await revokeProxiesBatch(api, selectedProxies, {
                account: realAccount,
                allAccounts: accounts,
                onStatusChange: handleTransactionStatus,
            });

            setStatus('success');
            setStatusMessage(
                selectedProxies.length === 1
                    ? 'Proxy revoked successfully!'
                    : `${selectedProxies.length} proxies revoked successfully!`
            );
            onSuccess?.(selectedProxies, realAccount.address);
        } catch (err: any) {
            setStatus('error');
            setError(sanitizeErrorMessage(err));
            setStatusMessage('');
        }
    };

    const handleClose = () => {
        if (status === 'submitting') return;
        onClose();
    };

    const removingAll = selectedProxies.length === allProxies.length && allProxies.length > 0;

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent
                className="sm:max-h-[85vh] sm:max-w-[560px]"
                overlayClassName="backdrop-blur-sm"
            >
                <DialogHeader>
                    <DialogTitle>Revoke Proxy Relationships</DialogTitle>
                    <DialogDescription>
                        Remove on-chain proxy access. The real account signs to revoke delegate
                        permissions. Deposits are refunded.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    {/* Real Account selector */}
                    <div className="space-y-2">
                        <Label className="text-sm font-medium">
                            Real Account (signer) <span className="text-destructive">*</span>
                        </Label>
                        <Select
                            value={realAccountKey}
                            onValueChange={setRealAccountKey}
                            disabled={status === 'submitting'}
                        >
                            <SelectTrigger className="cursor-pointer">
                                {realAccount ? (
                                    <div className="flex items-center gap-2">
                                        <Identicon value={realAccount.address} size={24} />
                                        <span className="truncate text-sm font-medium">
                                            {realAccount.name || 'Unnamed Account'}
                                        </span>
                                        <span className="text-muted-foreground ml-auto shrink-0 font-mono text-xs">
                                            {formatAddress(realAccount.address)}
                                        </span>
                                    </div>
                                ) : (
                                    <SelectValue placeholder="Select the real account" />
                                )}
                            </SelectTrigger>
                            <SelectContent className="border-border bg-muted shadow-lg">
                                {connectedAccounts.map(account => (
                                    <SelectItem
                                        key={account.address}
                                        value={account.address}
                                        className="cursor-pointer focus:bg-white/10"
                                    >
                                        <div className="flex w-full items-center gap-3 py-1">
                                            <div className="shrink-0">
                                                <Identicon value={account.address} size={24} />
                                            </div>
                                            <span className="truncate text-sm font-medium">
                                                {account.name || 'Unnamed Account'}
                                            </span>
                                            <span className="text-muted-foreground ml-auto shrink-0 font-mono text-xs">
                                                {formatAddress(account.address)}
                                            </span>
                                        </div>
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {realAccount && (
                            <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 text-xs">
                                <span>
                                    Balance:{' '}
                                    {balanceLoading
                                        ? '...'
                                        : balance !== null
                                          ? `${balance.toFixed(4)} TAO`
                                          : '—'}
                                </span>
                            </div>
                        )}
                        {connectedAccounts.length === 0 && (
                            <p className="text-muted-foreground text-sm">
                                No accounts available. Connect your wallet first.
                            </p>
                        )}
                    </div>

                    {/* Proxy list */}
                    {realAccount && (
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <Label className="text-sm font-medium">
                                    On-chain Proxies
                                    {!loading && allProxies.length > 0 && (
                                        <span className="text-muted-foreground ml-1 font-normal">
                                            ({allProxies.length})
                                        </span>
                                    )}
                                </Label>
                                {allProxies.length > 1 && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 cursor-pointer px-2 text-xs"
                                        onClick={toggleAll}
                                        disabled={status === 'submitting'}
                                    >
                                        {selectedIndices.size === allProxies.length
                                            ? 'Deselect All'
                                            : 'Select All'}
                                    </Button>
                                )}
                            </div>

                            {loading && (
                                <div className="text-muted-foreground flex items-center gap-2 py-4 text-sm">
                                    <FiLoader className="h-4 w-4 animate-spin" />
                                    Loading proxies...
                                </div>
                            )}

                            {!loading && allProxies.length === 0 && (
                                <div className="text-muted-foreground rounded-md border p-4 text-center text-sm">
                                    No on-chain proxies found for this account.
                                </div>
                            )}

                            {!loading && groupedProxies.length > 0 && (
                                <div className="max-h-80 space-y-3 overflow-y-auto sm:max-h-96">
                                    {groupedProxies.map(group => (
                                        <div
                                            key={group.delegate}
                                            className="rounded-md border border-white/10 p-3"
                                        >
                                            <div className="mb-2 flex items-center gap-2">
                                                <Identicon value={group.delegate} size={20} />
                                                <span className="text-muted-foreground font-mono text-xs">
                                                    {formatAddress(group.delegate, 8)}
                                                </span>
                                                {group.proxies.length > 1 && (
                                                    <span className="text-muted-foreground text-xs">
                                                        ({group.proxies.length} proxies)
                                                    </span>
                                                )}
                                            </div>
                                            <div className="space-y-2">
                                                {group.proxies.map(proxy => {
                                                    const checked = selectedIndices.has(
                                                        proxy.globalIndex
                                                    );
                                                    return (
                                                        <label
                                                            key={`${proxy.proxyType}-${proxy.delay}`}
                                                            className={`flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 transition-colors ${
                                                                checked
                                                                    ? 'bg-red-500/10'
                                                                    : 'hover:bg-white/5'
                                                            }`}
                                                        >
                                                            <Checkbox
                                                                checked={checked}
                                                                onCheckedChange={() =>
                                                                    toggleProxy(proxy.globalIndex)
                                                                }
                                                                disabled={status === 'submitting'}
                                                                className="cursor-pointer"
                                                            />
                                                            <span className="rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-medium text-blue-400">
                                                                {proxy.proxyType}
                                                            </span>
                                                            <span className="text-muted-foreground text-xs">
                                                                {`${proxy.delay} block${proxy.delay !== 1 ? 's' : ''}`}
                                                            </span>
                                                        </label>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Fee & deposit info */}
                    {feeEstimate && selectedProxies.length > 0 && (
                        <div className="space-y-1 text-xs">
                            <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">Estimated fee:</span>
                                <span className="text-foreground/80">
                                    ~{totalFee?.toFixed(6)} TAO
                                </span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">Deposit refund:</span>
                                <span className="font-medium text-green-500">
                                    +{depositRefund?.toFixed(4)} TAO
                                </span>
                            </div>
                            {removingAll && (
                                <p className="text-xs text-green-600 dark:text-green-400">
                                    Removing all proxies — full deposit (base + per-proxy) will be
                                    refunded.
                                </p>
                            )}
                            {selectedProxies.length > 1 && (
                                <p className="text-muted-foreground text-xs">
                                    {selectedProxies.length} removals batched in a single
                                    transaction.
                                </p>
                            )}
                        </div>
                    )}

                    {hasInsufficientBalance && (
                        <div className="rounded-md border border-amber-500/20 bg-amber-500/5 p-3">
                            <div className="flex items-start">
                                <FiAlertCircle className="mt-0.5 mr-2 h-4 w-4 shrink-0 text-amber-500" />
                                <span className="text-xs text-amber-600 dark:text-amber-400">
                                    Insufficient balance to cover the transaction fee.
                                </span>
                            </div>
                        </div>
                    )}

                    {/* Status messages */}
                    {status === 'submitting' && statusMessage && (
                        <div className="flex items-center text-blue-500">
                            <FiLoader className="mr-2 h-3 w-3 animate-spin" />
                            <span className="text-xs">{statusMessage}</span>
                        </div>
                    )}

                    {status === 'success' && (
                        <div className="flex items-center text-green-600">
                            <FiCheck className="mr-2 h-4 w-4" />
                            <span className="text-sm font-medium">{statusMessage}</span>
                        </div>
                    )}

                    {status === 'error' && error && (
                        <div className="rounded-md border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-950">
                            <div className="flex items-start">
                                <FiAlertCircle className="mt-0.5 mr-2 h-4 w-4 shrink-0 text-red-500" />
                                <span className="text-xs text-red-700 dark:text-red-300">
                                    {error}
                                </span>
                            </div>
                        </div>
                    )}

                    {/* Action buttons */}
                    <div className="flex justify-end gap-2 pt-2">
                        <Button
                            type="button"
                            variant="outline"
                            onClick={handleClose}
                            disabled={status === 'submitting'}
                        >
                            {status === 'success' ? 'Close' : 'Cancel'}
                        </Button>
                        {status !== 'success' && (
                            <Button
                                variant="destructive"
                                onClick={() =>
                                    status === 'error' ? handleSubmit() : setConfirmOpen(true)
                                }
                                disabled={!canSubmit}
                            >
                                {status === 'submitting' ? (
                                    <>
                                        <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                        Revoking...
                                    </>
                                ) : status === 'error' ? (
                                    'Retry'
                                ) : selectedProxies.length > 0 ? (
                                    `Revoke Selected (${selectedProxies.length})`
                                ) : (
                                    'Revoke Selected'
                                )}
                            </Button>
                        )}
                    </div>
                </div>
            </DialogContent>

            {/* Confirmation dialog */}
            <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <div className="flex items-center gap-2">
                            <FiAlertTriangle className="h-5 w-5 shrink-0 text-red-400" />
                            <DialogTitle>Confirm Revoke</DialogTitle>
                        </div>
                        <DialogDescription asChild className="pt-2">
                            <div className="space-y-2">
                                <p>
                                    {selectedProxies.length === 1
                                        ? 'This will permanently remove the selected proxy relationship from the chain. The action cannot be undone.'
                                        : `This will permanently remove ${selectedProxies.length} proxy relationships from the chain. The action cannot be undone.`}
                                </p>
                                {feeEstimate && (
                                    <div className="text-muted-foreground space-y-1 text-xs">
                                        <p>
                                            Transaction fee:{' '}
                                            <span className="text-foreground font-medium">
                                                ~{raoToTao(Number(feeEstimate.fee)).toFixed(6)} TAO
                                            </span>
                                        </p>
                                        <p>
                                            Deposit refund:{' '}
                                            <span className="font-medium text-green-500">
                                                {`+${raoToTao(Number(feeEstimate.depositRefund)).toFixed(4)} TAO`}
                                            </span>
                                            {removingAll ? ' (full deposit returned)' : ''}
                                        </p>
                                    </div>
                                )}
                            </div>
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setConfirmOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={() => {
                                setConfirmOpen(false);
                                handleSubmit();
                            }}
                        >
                            Revoke{' '}
                            {selectedProxies.length > 1
                                ? `${selectedProxies.length} Proxies`
                                : 'Proxy'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Dialog>
    );
}
