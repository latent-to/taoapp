'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Popover, PopoverContent, PopoverAnchor } from '@/components/ui/popover';
import { FiLoader, FiCheck, FiAlertCircle, FiMinus, FiPlus } from 'react-icons/fi';
import { Identicon } from '@polkadot/react-identicon';
import { formatAddress, isValidSS58 } from '@/lib/wallet-utils';
import { sanitizeErrorMessage } from '@/lib/utils';
import {
    getColdkeyBalance,
    addProxyRelationship,
    estimateAddProxyFee,
    queryProxyRelationships,
    raoToTao,
    type OnChainProxy,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import type { WalletAccount } from '@/types/wallet';
const PROXY_TYPES = [
    'Any',
    'NonTransfer',
    'Governance',
    'Staking',
    'Registration',
    'RootClaim',
    'SenateVote',
    'Transfer',
] as const;

interface CreateProxyModalProps {
    isOpen: boolean;
    accounts: WalletAccount[];
    onClose: () => void;
    onSuccess?: (created?: {
        realAddress: string;
        delegate: string;
        proxyType: string;
        delay: number;
    }) => void;
    prefillReal?: string;
    prefillDelegate?: string;
}

type ModalStatus = 'idle' | 'submitting' | 'success' | 'error';
type PairCheckStatus = 'idle' | 'checking' | 'ready';

export function CreateProxyModal({
    isOpen,
    accounts,
    onClose,
    onSuccess,
    prefillReal,
    prefillDelegate,
}: CreateProxyModalProps) {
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
    const [delegateInput, setDelegateInput] = useState('');
    const [proxyType, setProxyType] = useState<string>('Staking');
    const [delay, setDelay] = useState(0);

    const [balance, setBalance] = useState<number | null>(null);
    const [balanceLoading, setBalanceLoading] = useState(false);
    const [feeEstimate, setFeeEstimate] = useState<{ fee: bigint; deposit: bigint } | null>(null);

    const [status, setStatus] = useState<ModalStatus>('idle');
    const [statusMessage, setStatusMessage] = useState('');
    const [error, setError] = useState('');
    const [delegateInputFocused, setDelegateInputFocused] = useState(false);
    const [pairCheckStatus, setPairCheckStatus] = useState<PairCheckStatus>('idle');
    const [directMatches, setDirectMatches] = useState<OnChainProxy[]>([]);
    const [reverseMatches, setReverseMatches] = useState<OnChainProxy[]>([]);

    const realAccount = useMemo(
        () => connectedAccounts.find(a => a.address === realAccountKey),
        [connectedAccounts, realAccountKey]
    );

    const delegateSuggestions = useMemo(() => {
        const q = delegateInput.trim().toLowerCase();
        return connectedAccounts
            .filter(a => {
                if (realAccount && a.address === realAccount.address) return false;
                if (!q) return true;
                return (
                    a.address.toLowerCase().includes(q) ||
                    (a.name && a.name.toLowerCase().includes(q))
                );
            })
            .slice(0, 6);
    }, [connectedAccounts, delegateInput, realAccount]);

    useEffect(() => {
        if (!isOpen) return;
        if (prefillReal) {
            const match = connectedAccounts.find(a => a.address === prefillReal);
            if (match) setRealAccountKey(match.address);
        }
        if (prefillDelegate) setDelegateInput(prefillDelegate);
    }, [isOpen, prefillReal, prefillDelegate, connectedAccounts]);

    useEffect(() => {
        if (isOpen) return;
        setRealAccountKey('');
        setDelegateInput('');
        setProxyType('Staking');
        setDelay(0);
        setBalance(null);
        setFeeEstimate(null);
        setStatus('idle');
        setStatusMessage('');
        setError('');
        setPairCheckStatus('idle');
        setDirectMatches([]);
        setReverseMatches([]);
    }, [isOpen]);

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

    const delegateAddress = delegateInput.trim();
    const isDelegateValid = delegateAddress.length >= 48 && isValidSS58(delegateAddress);
    const isSameAddress = realAccount && delegateAddress === realAccount.address;
    const hasDirectRelation = directMatches.length > 0;
    const hasMutualRelation = reverseMatches.length > 0;
    const hasExactDirectRelation = directMatches.some(
        rel => rel.proxyType === proxyType && rel.delay === delay
    );
    const pairReadyForConfig = pairCheckStatus === 'ready';

    const existingProxyTypes = useMemo(
        () => new Set(directMatches.map(rel => rel.proxyType)),
        [directMatches]
    );

    useEffect(() => {
        if (!api || !realAccount?.address || !isOpen) {
            setPairCheckStatus('idle');
            setDirectMatches([]);
            setReverseMatches([]);
            return;
        }
        if (!delegateAddress || !isDelegateValid || isSameAddress) {
            setPairCheckStatus('idle');
            setDirectMatches([]);
            setReverseMatches([]);
            return;
        }
        let cancelled = false;
        setPairCheckStatus('checking');
        Promise.all([
            queryProxyRelationships(api, realAccount.address, delegateAddress),
            queryProxyRelationships(api, delegateAddress, realAccount.address),
        ]).then(([direct, reverse]) => {
            if (cancelled) return;
            setDirectMatches(direct);
            setReverseMatches(reverse);
            setPairCheckStatus('ready');
        });
        return () => {
            cancelled = true;
        };
    }, [api, delegateAddress, isDelegateValid, isOpen, isSameAddress, realAccount?.address]);

    useEffect(() => {
        if (existingProxyTypes.has(proxyType)) {
            const available = PROXY_TYPES.find(t => !existingProxyTypes.has(t));
            if (available) setProxyType(available);
        }
    }, [existingProxyTypes, proxyType]);

    useEffect(() => {
        if (!api || !realAccount?.address || !pairReadyForConfig) {
            setFeeEstimate(null);
            return;
        }
        let cancelled = false;
        estimateAddProxyFee(api, realAccount.address, delegateAddress, proxyType, delay)
            .then(result => {
                if (!cancelled) setFeeEstimate(result);
            })
            .catch(() => {
                if (!cancelled) setFeeEstimate(null);
            });
        return () => {
            cancelled = true;
        };
    }, [api, delay, delegateAddress, pairReadyForConfig, proxyType, realAccount?.address]);

    const totalCost = feeEstimate ? raoToTao(Number(feeEstimate.fee + feeEstimate.deposit)) : null;
    const hasInsufficientBalance = balance !== null && totalCost !== null && balance < totalCost;

    const canSubmit =
        (status === 'idle' || status === 'error') &&
        !!api &&
        !!realAccount &&
        pairReadyForConfig &&
        !hasExactDirectRelation &&
        !hasInsufficientBalance &&
        !balanceLoading;

    const handleTransactionStatus = useCallback((txStatus: TransactionStatus, message?: string) => {
        const messages: Partial<Record<TransactionStatus, string>> = {
            preparing: 'Preparing transaction...',
            signing: 'Please approve in your wallet extension',
            broadcasting: 'Sent to network — confirming in ~12 seconds...',
            inBlock: 'In a block — waiting for finalization...',
            finalized: 'Proxy relationship created successfully!',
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
            await addProxyRelationship(api, delegateAddress, proxyType, delay, {
                account: realAccount,
                allAccounts: accounts,
                onStatusChange: handleTransactionStatus,
            });

            setStatus('success');
            setStatusMessage('Proxy relationship created successfully!');
            onSuccess?.({
                realAddress: realAccount.address,
                delegate: delegateAddress,
                proxyType,
                delay,
            });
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

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="sm:max-w-[520px]" overlayClassName="backdrop-blur-sm">
                <DialogHeader>
                    <DialogTitle>Create Proxy Relationship</DialogTitle>
                    <DialogDescription>
                        Create an on-chain proxy relationship. The real account will authorize the
                        delegate to act on its behalf.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    <div className="space-y-2">
                        <Label className="text-sm font-medium">
                            Real Account <span className="text-destructive">*</span>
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
                                    <SelectValue placeholder="Select the account that will sign" />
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
                            <div className="flex flex-wrap items-center gap-x-4 text-xs">
                                <span>
                                    <span className="text-muted-foreground">Balance: </span>
                                    <span className="text-foreground/80">
                                        {balanceLoading
                                            ? '...'
                                            : balance !== null
                                              ? `${balance.toFixed(4)} TAO`
                                              : '—'}
                                    </span>
                                </span>
                                {feeEstimate && (
                                    <>
                                        <span>
                                            <span className="text-muted-foreground">Fee: </span>
                                            <span className="text-foreground/80">
                                                ~{raoToTao(Number(feeEstimate.fee)).toFixed(6)} TAO
                                            </span>
                                        </span>
                                        <span>
                                            <span className="text-muted-foreground">Deposit: </span>
                                            <span className="text-foreground/80">
                                                ~{raoToTao(Number(feeEstimate.deposit)).toFixed(4)}{' '}
                                                TAO
                                            </span>
                                        </span>
                                    </>
                                )}
                            </div>
                        )}
                        {connectedAccounts.length > 0 && (
                            <p className="text-muted-foreground text-xs">
                                The account that authorizes the proxy. Will sign this transaction.
                            </p>
                        )}
                        {connectedAccounts.length === 0 && (
                            <p className="text-muted-foreground text-sm">
                                No accounts available. Connect your wallet first.
                            </p>
                        )}
                    </div>

                    <div className="space-y-2">
                        <Label className="text-sm font-medium">
                            Delegate Account <span className="text-destructive">*</span>
                        </Label>
                        <Popover
                            open={
                                delegateInputFocused &&
                                delegateSuggestions.length > 0 &&
                                delegateInput.trim().length < 48
                            }
                            onOpenChange={() => {}}
                        >
                            <PopoverAnchor asChild>
                                <div className="relative">
                                    <Input
                                        id="delegate-input"
                                        value={delegateInput}
                                        onChange={e => setDelegateInput(e.target.value)}
                                        onFocus={() => setDelegateInputFocused(true)}
                                        onBlur={() =>
                                            setTimeout(() => setDelegateInputFocused(false), 150)
                                        }
                                        className={`font-mono ${delegateInput ? 'pr-8' : ''} ${isSameAddress ? 'border-amber-500 focus-visible:ring-amber-500' : delegateInput.length >= 48 && !isDelegateValid ? 'border-destructive' : ''}`}
                                        placeholder="5... or pick from connected accounts"
                                        autoComplete="off"
                                        disabled={status === 'submitting'}
                                    />
                                    {delegateInput && status !== 'submitting' && (
                                        <button
                                            type="button"
                                            className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer p-0.5"
                                            onMouseDown={e => {
                                                e.preventDefault();
                                                setDelegateInput('');
                                                setDelegateInputFocused(true);
                                                document.getElementById('delegate-input')?.focus();
                                            }}
                                        >
                                            <svg
                                                width="14"
                                                height="14"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                            >
                                                <line x1="18" y1="6" x2="6" y2="18" />
                                                <line x1="6" y1="6" x2="18" y2="18" />
                                            </svg>
                                        </button>
                                    )}
                                </div>
                            </PopoverAnchor>
                            <PopoverContent
                                className="border-border bg-muted w-[var(--radix-popover-trigger-width)] p-0 shadow-lg"
                                align="start"
                                sideOffset={4}
                                onOpenAutoFocus={e => e.preventDefault()}
                            >
                                <div className="max-h-48 overflow-y-auto py-1">
                                    {delegateSuggestions.map(account => (
                                        <button
                                            key={account.address}
                                            type="button"
                                            className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm hover:bg-white/10"
                                            onMouseDown={e => {
                                                e.preventDefault();
                                                setDelegateInput(account.address);
                                                setDelegateInputFocused(false);
                                            }}
                                        >
                                            <Identicon value={account.address} size={20} />
                                            <span className="truncate text-sm font-medium">
                                                {account.name || 'Unnamed'}
                                            </span>
                                            <span className="text-muted-foreground ml-auto shrink-0 font-mono text-xs">
                                                {formatAddress(account.address)}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </PopoverContent>
                        </Popover>
                        <p className="text-muted-foreground text-xs">
                            This account will act as proxy for the real account
                        </p>
                        {isSameAddress && (
                            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
                                <p className="text-sm font-medium text-amber-600 dark:text-amber-400">
                                    Delegate cannot be the same as real account
                                </p>
                            </div>
                        )}
                        {delegateInput.length >= 48 && !isDelegateValid && !isSameAddress && (
                            <p className="text-destructive text-xs font-medium">
                                Invalid SS58 address format
                            </p>
                        )}
                        {pairCheckStatus === 'checking' && (
                            <p className="text-muted-foreground text-xs">
                                Checking existing on-chain relationships...
                            </p>
                        )}
                        {hasDirectRelation && realAccount && (
                            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
                                <p className="mb-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                                    Existing relationship(s) for{' '}
                                    <span className="font-mono">
                                        {formatAddress(realAccount.address)}
                                    </span>
                                    {' → '}
                                    <span className="font-mono">
                                        {formatAddress(delegateAddress)}
                                    </span>
                                    {':'}
                                </p>
                                <ul className="ml-3 list-disc space-y-0.5">
                                    {directMatches.map((rel, i) => (
                                        <li
                                            key={i}
                                            className="text-xs text-amber-600 dark:text-amber-400"
                                        >
                                            {rel.proxyType} / {rel.delay} blocks
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {hasExactDirectRelation && realAccount && (
                            <div className="rounded-md border border-red-500/30 bg-red-500/5 p-2">
                                <p className="text-xs font-medium text-red-600 dark:text-red-400">
                                    Exact match already exists and is blocked:{' '}
                                    <span className="font-mono">
                                        {formatAddress(realAccount.address)}
                                    </span>
                                    {' -> '}
                                    <span className="font-mono">
                                        {formatAddress(delegateAddress)}
                                    </span>{' '}
                                    with {proxyType} / {delay} blocks.
                                </p>
                            </div>
                        )}
                        {hasMutualRelation && !hasDirectRelation && realAccount && (
                            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
                                <p className="mb-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                                    Mutual proxy detected:{' '}
                                    <span className="font-mono">
                                        {formatAddress(delegateAddress)}
                                    </span>
                                    {' → '}
                                    <span className="font-mono">
                                        {formatAddress(realAccount.address)}
                                    </span>{' '}
                                    already exists:
                                </p>
                                <ul className="ml-3 list-disc space-y-0.5">
                                    {reverseMatches.map((rel, i) => (
                                        <li
                                            key={i}
                                            className="text-xs text-amber-600 dark:text-amber-400"
                                        >
                                            {rel.proxyType} / {rel.delay} blocks
                                        </li>
                                    ))}
                                </ul>
                                <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                                    You can still create this relationship, but it will form a
                                    bi-directional proxy loop.
                                </p>
                            </div>
                        )}
                    </div>

                    <div
                        className={`grid grid-cols-2 gap-4 ${pairReadyForConfig ? '' : 'opacity-60'}`}
                    >
                        <div className="space-y-2">
                            <Label className="text-sm font-medium">Proxy Type</Label>
                            <Select
                                value={proxyType}
                                onValueChange={setProxyType}
                                disabled={status === 'submitting' || !pairReadyForConfig}
                            >
                                <SelectTrigger className="cursor-pointer">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent className="border-border bg-muted shadow-lg">
                                    {PROXY_TYPES.map(type => {
                                        const taken = existingProxyTypes.has(type);
                                        return (
                                            <SelectItem
                                                key={type}
                                                value={type}
                                                disabled={taken}
                                                className={
                                                    taken
                                                        ? 'cursor-not-allowed opacity-40'
                                                        : 'cursor-pointer focus:bg-white/10'
                                                }
                                            >
                                                {type}
                                                {taken ? ' (exists)' : ''}
                                            </SelectItem>
                                        );
                                    })}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-2">
                            <Label className="text-sm font-medium">Delay (blocks)</Label>
                            <div className="flex items-center gap-1">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    className="h-9 w-9 shrink-0 cursor-pointer"
                                    onClick={() => setDelay(d => Math.max(0, d - 1))}
                                    disabled={
                                        delay <= 0 || status === 'submitting' || !pairReadyForConfig
                                    }
                                >
                                    <FiMinus className="h-3 w-3" />
                                </Button>
                                <Input
                                    type="number"
                                    min={0}
                                    value={delay}
                                    onChange={e => {
                                        const v = parseInt(e.target.value, 10);
                                        setDelay(Number.isNaN(v) || v < 0 ? 0 : v);
                                    }}
                                    className="[appearance:textfield] text-center [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                    disabled={status === 'submitting' || !pairReadyForConfig}
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    className="h-9 w-9 shrink-0 cursor-pointer"
                                    onClick={() => setDelay(d => d + 1)}
                                    disabled={status === 'submitting' || !pairReadyForConfig}
                                >
                                    <FiPlus className="h-3 w-3" />
                                </Button>
                            </div>
                        </div>
                    </div>
                    {!pairReadyForConfig && (
                        <p className="text-muted-foreground text-xs">
                            Proxy Type and Delay unlock after the real/delegate pair is validated
                            on-chain.
                        </p>
                    )}

                    {hasInsufficientBalance && (
                        <div className="rounded-md border border-amber-500/20 bg-amber-500/5 p-3">
                            <div className="flex items-start">
                                <FiAlertCircle className="mt-0.5 mr-2 h-4 w-4 shrink-0 text-amber-500" />
                                <span className="text-xs text-amber-600 dark:text-amber-400">
                                    Insufficient balance. At least ~{totalCost?.toFixed(4)} TAO is
                                    needed (fee + refundable deposit).
                                </span>
                            </div>
                        </div>
                    )}

                    {feeEstimate && !hasInsufficientBalance && (
                        <p className="text-muted-foreground text-xs">
                            {`A refundable deposit of ~${raoToTao(Number(feeEstimate.deposit)).toFixed(4)} TAO is reserved by the chain and returned when the proxy is removed.`}
                        </p>
                    )}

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
                            <Button onClick={handleSubmit} disabled={!canSubmit}>
                                {status === 'submitting' ? (
                                    <>
                                        <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                        Creating...
                                    </>
                                ) : status === 'error' ? (
                                    'Retry'
                                ) : (
                                    'Create Proxy'
                                )}
                            </Button>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
