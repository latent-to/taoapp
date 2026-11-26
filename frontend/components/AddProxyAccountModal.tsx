'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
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
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverAnchor } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { formatAddress, isValidSS58 } from '@/lib/wallet-utils';
import type { WalletAccount } from '@/types/wallet';
import { Identicon } from '@polkadot/react-identicon';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useWallet } from '@/context/wallet-context';
import { queryProxyRelationships, type OnChainProxy } from '@/lib/subtensor-utils';
import { CreateProxyModal } from './CreateProxyModal';
import { CopyButton } from './CopyButton';

interface AddProxyAccountModalProps {
    isOpen: boolean;
    accounts: WalletAccount[];
    onClose: () => void;
    onAddProxyAccount: (newAccount: WalletAccount) => void;
}

type ProxyVerificationStatus = 'idle' | 'no_api' | 'verifying' | 'verified' | 'not_found';

export function AddProxyAccountModal({
    isOpen,
    accounts,
    onClose,
    onAddProxyAccount,
}: AddProxyAccountModalProps) {
    const { api } = useSubtensorApi();
    const { openModal: openConnectWallet } = useWallet();

    const getAccountSelectionKey = (account: WalletAccount): string =>
        `${account.address}:${account.source ?? ''}:${account.signer.address}:${account.proxy?.forceProxyType ?? ''}:${account.proxy?.delay ?? ''}`;

    const [formData, setFormData] = useState({
        real: '',
        proxyAccount: '',
    });
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [isSubmitting, setIsSubmitting] = useState(false);

    const [proxyStatus, setProxyStatus] = useState<ProxyVerificationStatus>('idle');
    const [onChainProxies, setOnChainProxies] = useState<OnChainProxy[]>([]);
    const verifyGenRef = useRef(0);
    const [realInputFocused, setRealInputFocused] = useState(false);
    const [createProxyOpen, setCreateProxyOpen] = useState(false);

    // Per-proxy selection (checkboxes) and names
    const [checkedIndices, setCheckedIndices] = useState<Set<number>>(new Set());
    const [proxyNames, setProxyNames] = useState<Record<number, string>>({});

    const availableAccounts = useMemo(() => {
        const seen = new Set<string>();
        return accounts.filter(account => {
            if (account.proxy) return false;
            if (seen.has(account.address)) return false;
            seen.add(account.address);
            return true;
        });
    }, [accounts]);
    const selectedProxyAccount = availableAccounts.find(
        acc => getAccountSelectionKey(acc) === formData.proxyAccount
    );

    const realSuggestions = useMemo(() => {
        const q = formData.real.trim().toLowerCase();
        const seen = new Set<string>();
        return accounts
            .filter(a => {
                if (seen.has(a.address)) return false;
                seen.add(a.address);
                if (selectedProxyAccount && a.address === selectedProxyAccount.address)
                    return false;
                if (!q) return true;
                return (
                    a.address.toLowerCase().includes(q) ||
                    (a.name && a.name.toLowerCase().includes(q))
                );
            })
            .slice(0, 6);
    }, [accounts, formData.real, selectedProxyAccount]);

    const existingNames = useMemo(() => {
        const set = new Set<string>();
        for (const a of accounts) {
            if (a.name) set.add(a.name.toLowerCase());
        }
        return set;
    }, [accounts]);

    // Detect which on-chain proxies are already added (by real+signer+type+delay, source-agnostic)
    const alreadyAddedIndices = useMemo(() => {
        const set = new Set<number>();
        if (proxyStatus !== 'verified' || !selectedProxyAccount) return set;
        const realAddress = formData.real.trim();
        const signerAddr = selectedProxyAccount.signer.address;
        for (let i = 0; i < onChainProxies.length; i++) {
            const p = onChainProxies[i];
            const exists = accounts.some(
                a =>
                    a.proxy &&
                    a.address === realAddress &&
                    a.proxy.delay === p.delay &&
                    (a.proxy.forceProxyType || 'Any') === p.proxyType &&
                    a.signer.address === signerAddr
            );
            if (exists) set.add(i);
        }
        return set;
    }, [proxyStatus, onChainProxies, accounts, formData.real, selectedProxyAccount]);

    // Auto-fill names and check only non-duplicate proxies when on-chain results arrive
    useEffect(() => {
        if (proxyStatus !== 'verified' || onChainProxies.length === 0) return;
        const signerName = selectedProxyAccount?.name || 'Unnamed Account';
        const names: Record<number, string> = {};
        const indices = new Set<number>();
        for (let i = 0; i < onChainProxies.length; i++) {
            names[i] = `${signerName} (${onChainProxies[i].proxyType})`;
            if (!alreadyAddedIndices.has(i)) indices.add(i);
        }
        setProxyNames(names);
        setCheckedIndices(indices);
    }, [proxyStatus, onChainProxies, selectedProxyAccount?.name, alreadyAddedIndices]);

    // Name duplicate detection across all checked proxies
    const nameDuplicates = useMemo(() => {
        const dupes: Record<number, string> = {};
        const namesInBatch = new Map<string, number>();
        const checked = Array.from(checkedIndices);
        for (const idx of checked) {
            const name = (proxyNames[idx] ?? '').trim().toLowerCase();
            if (!name) continue;

            if (existingNames.has(name)) {
                dupes[idx] = 'Name already used by another account';
            } else if (namesInBatch.has(name)) {
                const firstIdx = namesInBatch.get(name)!;
                dupes[idx] = 'Duplicate name within this batch';
                dupes[firstIdx] = 'Duplicate name within this batch';
            } else {
                namesInBatch.set(name, idx);
            }
        }
        return dupes;
    }, [checkedIndices, proxyNames, existingNames]);

    const hasDuplicateNames = Object.keys(nameDuplicates).length > 0;

    useEffect(() => {
        if (!isOpen) return;

        const realAddress = formData.real.trim();
        const delegateAddress = selectedProxyAccount?.address;
        const gen = ++verifyGenRef.current;

        setOnChainProxies([]);
        setCheckedIndices(new Set());
        setProxyNames({});

        if (!realAddress) {
            setProxyStatus('idle');
            setErrors(prev => {
                const { real, ...rest } = prev;
                return rest;
            });
            return;
        }

        if (realAddress.length >= 48 && !isValidSS58(realAddress)) {
            setProxyStatus('idle');
            setErrors(prev => ({ ...prev, real: 'Invalid SS58 address format' }));
            return;
        }

        if (!isValidSS58(realAddress)) {
            setProxyStatus('idle');
            setErrors(prev => {
                const { real, ...rest } = prev;
                return rest;
            });
            return;
        }

        if (!delegateAddress) {
            setProxyStatus('idle');
            setErrors(prev => {
                const { real, ...rest } = prev;
                return rest;
            });
            return;
        }

        if (realAddress === delegateAddress) {
            setProxyStatus('idle');
            setErrors(prev => ({ ...prev, real: 'Real address cannot be the same as signer' }));
            return;
        }

        if (!api) {
            setProxyStatus('no_api');
            return;
        }

        setProxyStatus('verifying');
        setErrors(prev => {
            const { real, ...rest } = prev;
            return rest;
        });

        queryProxyRelationships(api, realAddress, delegateAddress).then(results => {
            if (gen !== verifyGenRef.current) return;
            if (results.length > 0) {
                setOnChainProxies(results);
                setProxyStatus('verified');
            } else {
                setProxyStatus('not_found');
            }
        });
    }, [isOpen, api, formData.real, formData.proxyAccount, selectedProxyAccount?.address]);

    const checkForDuplicates = (
        real: string,
        signer: string,
        delay: number,
        forceProxyType: string
    ) => {
        return accounts.some(account => {
            if (!account.proxy) return false;
            return (
                account.address === real &&
                account.proxy.delay === delay &&
                (account.proxy.forceProxyType || 'Any') === forceProxyType &&
                account.signer.address === signer
            );
        });
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        const newErrors: Record<string, string> = {};

        if (!formData.real.trim()) {
            newErrors.real = 'Real account address is required';
        } else if (!isValidSS58(formData.real.trim())) {
            newErrors.real = 'Invalid address format';
        }

        if (!formData.proxyAccount) {
            newErrors.proxyAccount = 'Please select a proxy account';
        }

        if (Object.keys(newErrors).length > 0) {
            setErrors(newErrors);
            return;
        }

        if (proxyStatus !== 'verified' || checkedIndices.size === 0) {
            setErrors({ real: 'Select at least one proxy type' });
            return;
        }

        // Validate all names are non-empty
        for (const idx of Array.from(checkedIndices)) {
            const name = (proxyNames[idx] ?? '').trim();
            if (!name) {
                setErrors({ submit: 'All selected proxies must have a name' });
                return;
            }
        }

        if (hasDuplicateNames) {
            setErrors({ submit: 'Fix duplicate names before adding' });
            return;
        }

        setIsSubmitting(true);

        try {
            const selectedAccount = selectedProxyAccount;
            if (!selectedAccount) {
                setErrors({ proxyAccount: 'Selected account not found' });
                return;
            }

            const realAddress = formData.real.trim();
            const skipped: string[] = [];
            const toAdd: WalletAccount[] = [];

            for (const idx of Array.from(checkedIndices).sort()) {
                const proxy = onChainProxies[idx];
                if (!proxy) continue;

                if (
                    checkForDuplicates(
                        realAddress,
                        selectedAccount.signer.address,
                        proxy.delay,
                        proxy.proxyType
                    )
                ) {
                    skipped.push(proxy.proxyType);
                    continue;
                }

                toAdd.push({
                    address: realAddress,
                    proxy: { delay: proxy.delay, forceProxyType: proxy.proxyType },
                    name: (proxyNames[idx] ?? '').trim(),
                    signer: selectedAccount.signer,
                    source: selectedAccount.source,
                });
            }

            if (toAdd.length === 0 && skipped.length > 0) {
                setErrors({ real: 'All selected proxy types already exist' });
                return;
            }

            for (const account of toAdd) {
                onAddProxyAccount(account);
            }

            setFormData({ real: '', proxyAccount: '' });
            setErrors({});
            setProxyStatus('idle');
            setOnChainProxies([]);
            setCheckedIndices(new Set());
            setProxyNames({});
            onClose();
        } catch (error) {
            console.error('Error adding proxy account:', error);
            setErrors({ submit: 'Failed to add proxy account' });
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleClose = () => {
        setFormData({ real: '', proxyAccount: '' });
        setErrors({});
        setProxyStatus('idle');
        setOnChainProxies([]);
        setCheckedIndices(new Set());
        setProxyNames({});
        onClose();
    };

    const toggleProxy = (idx: number) => {
        if (alreadyAddedIndices.has(idx)) return;
        setCheckedIndices(prev => {
            const next = new Set(prev);
            if (next.has(idx)) next.delete(idx);
            else next.add(idx);
            return next;
        });
    };

    const addableCount = onChainProxies.length - alreadyAddedIndices.size;

    const toggleAll = () => {
        const allAddableChecked = checkedIndices.size === addableCount;
        if (allAddableChecked) {
            setCheckedIndices(new Set());
        } else {
            const next = new Set<number>();
            for (let i = 0; i < onChainProxies.length; i++) {
                if (!alreadyAddedIndices.has(i)) next.add(i);
            }
            setCheckedIndices(next);
        }
    };

    const reverifyProxy = useCallback(() => {
        const realAddress = formData.real.trim();
        const delegateAddress = selectedProxyAccount?.address;
        if (!api || !realAddress || !delegateAddress || !isValidSS58(realAddress)) return;

        const gen = ++verifyGenRef.current;
        setProxyStatus('verifying');
        setOnChainProxies([]);
        setCheckedIndices(new Set());
        setProxyNames({});

        queryProxyRelationships(api, realAddress, delegateAddress).then(results => {
            if (gen !== verifyGenRef.current) return;
            if (results.length > 0) {
                setOnChainProxies(results);
                setProxyStatus('verified');
            } else {
                setProxyStatus('not_found');
            }
        });
    }, [api, formData.real, selectedProxyAccount?.address]);

    const isRealAccountConnected = useMemo(() => {
        const realAddress = formData.real.trim();
        if (!realAddress || !isValidSS58(realAddress)) return false;
        return availableAccounts.some(a => a.address === realAddress);
    }, [formData.real, availableAccounts]);

    const proxyStatusIndicator = () => {
        switch (proxyStatus) {
            case 'no_api':
                return <p className="text-muted-foreground text-xs">Connecting to network...</p>;
            case 'verifying':
                return <p className="text-muted-foreground text-xs">Verifying on-chain...</p>;
            case 'verified':
                return (
                    <p className="text-xs text-green-600">
                        {`${onChainProxies.length} proxy relationship${onChainProxies.length !== 1 ? 's' : ''} found on-chain`}
                    </p>
                );
            case 'not_found': {
                const realAddr = formData.real.trim();
                const delegateAddr = selectedProxyAccount?.address || '';
                const btcliCmd = `btcli proxy add --delegate ${delegateAddr || '<delegate>'} --proxy-type Staking --delay 0`;

                return (
                    <div className="space-y-3">
                        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
                            <p className="text-sm font-medium text-amber-600 dark:text-amber-400">
                                No proxy relationship found on-chain
                            </p>
                            <p className="text-muted-foreground mt-1 text-xs">
                                The signing account must be registered as a proxy for the real
                                account before it can be added here.
                            </p>
                        </div>

                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <span className="block">
                                        <Button
                                            type="button"
                                            size="sm"
                                            className="w-full cursor-pointer"
                                            disabled={!isRealAccountConnected}
                                            onClick={() => setCreateProxyOpen(true)}
                                        >
                                            Create Proxy Relationship
                                        </Button>
                                    </span>
                                </TooltipTrigger>
                                {!isRealAccountConnected && (
                                    <TooltipContent
                                        side="bottom"
                                        className="max-w-[280px] text-center"
                                    >
                                        <p>
                                            The real account must be connected to sign.{' '}
                                            <button
                                                type="button"
                                                className="cursor-pointer underline"
                                                onClick={openConnectWallet}
                                            >
                                                Connect wallet
                                            </button>
                                        </p>
                                    </TooltipContent>
                                )}
                            </Tooltip>
                        </TooltipProvider>

                        <p className="text-muted-foreground text-left text-xs">
                            or via btcli command:
                        </p>

                        <div className="relative w-full">
                            <code className="text-muted-foreground block w-full overflow-x-auto rounded bg-black/5 py-1.5 pr-9 pl-2 font-mono text-[11px] leading-tight dark:bg-white/5">
                                {btcliCmd}
                            </code>
                            <div className="absolute top-1/2 right-1 -translate-y-1/2">
                                <CopyButton value={btcliCmd} />
                            </div>
                        </div>

                        <p className="text-muted-foreground text-xs">
                            See{' '}
                            <a
                                href="https://docs.learnbittensor.org/keys/proxies/create-proxy"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="cursor-pointer underline hover:text-amber-600 dark:hover:text-amber-400"
                            >
                                proxy documentation
                            </a>{' '}
                            for details.
                        </p>
                    </div>
                );
            }
            default:
                return null;
        }
    };

    const canSubmit =
        proxyStatus === 'verified' &&
        !isSubmitting &&
        availableAccounts.length > 0 &&
        !!formData.proxyAccount &&
        !!formData.real.trim() &&
        checkedIndices.size > 0 &&
        !hasDuplicateNames;

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="sm:max-w-[500px]" overlayClassName="backdrop-blur-sm">
                <DialogHeader>
                    <DialogTitle>Add Proxy Account</DialogTitle>
                    <DialogDescription>
                        Add an existing on-chain proxy relationship. Select the signing account and
                        enter the real account address to verify the proxy on-chain.
                    </DialogDescription>
                </DialogHeader>

                <form onSubmit={handleSubmit} className="space-y-4">
                    {/* Signing Account Selection */}
                    <div className="space-y-2">
                        <Label htmlFor="proxyAccount" className="text-sm font-medium">
                            Signing Account <span className="text-destructive">*</span>
                        </Label>
                        <Select
                            value={formData.proxyAccount}
                            onValueChange={value =>
                                setFormData(prev => ({ ...prev, proxyAccount: value }))
                            }
                            required
                        >
                            <SelectTrigger
                                className={`cursor-pointer ${errors.proxyAccount ? 'border-destructive' : ''}`}
                            >
                                {formData.proxyAccount ? (
                                    <div className="flex items-center gap-2">
                                        <Identicon
                                            value={selectedProxyAccount?.address || ''}
                                            size={24}
                                        />
                                        <span className="truncate text-sm font-medium">
                                            {selectedProxyAccount?.name || 'Unnamed Account'}
                                        </span>
                                        <span className="text-muted-foreground ml-auto shrink-0 font-mono text-xs">
                                            {selectedProxyAccount
                                                ? formatAddress(selectedProxyAccount.address)
                                                : ''}
                                        </span>
                                    </div>
                                ) : (
                                    <SelectValue placeholder="Select the account that will sign" />
                                )}
                            </SelectTrigger>
                            <SelectContent className="border-border bg-muted shadow-lg">
                                {availableAccounts.map(account => (
                                    <SelectItem
                                        key={getAccountSelectionKey(account)}
                                        value={getAccountSelectionKey(account)}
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
                        <p className="text-muted-foreground text-xs">
                            This account will act as proxy for the real account
                        </p>
                        {errors.proxyAccount && (
                            <p className="text-destructive text-sm font-medium">
                                {errors.proxyAccount}
                            </p>
                        )}
                        {availableAccounts.length === 0 && (
                            <p className="text-muted-foreground text-sm">
                                No accounts available. Connect your wallet first.
                            </p>
                        )}
                    </div>

                    {/* Real Account Address with autocomplete */}
                    <div className="space-y-2">
                        <Label htmlFor="real" className="text-sm font-medium">
                            Real Account Address <span className="text-destructive">*</span>
                        </Label>
                        <Popover
                            open={
                                realInputFocused &&
                                realSuggestions.length > 0 &&
                                formData.real.trim().length < 48
                            }
                            onOpenChange={() => {}}
                        >
                            <PopoverAnchor asChild>
                                <div className="relative">
                                    <Input
                                        id="real"
                                        value={formData.real}
                                        onChange={e =>
                                            setFormData(prev => ({ ...prev, real: e.target.value }))
                                        }
                                        onFocus={() => setRealInputFocused(true)}
                                        onBlur={() =>
                                            setTimeout(() => setRealInputFocused(false), 150)
                                        }
                                        className={`font-mono ${formData.real ? 'pr-8' : ''} ${errors.real ? 'border-destructive focus-visible:ring-destructive' : ''}`}
                                        placeholder="5... or start typing to pick from connected"
                                        autoComplete="off"
                                        required
                                    />
                                    {formData.real && (
                                        <button
                                            type="button"
                                            className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer p-0.5"
                                            onMouseDown={e => {
                                                e.preventDefault();
                                                setFormData(prev => ({ ...prev, real: '' }));
                                                setRealInputFocused(true);
                                                document.getElementById('real')?.focus();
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
                                    {realSuggestions.map(account => (
                                        <button
                                            key={account.address}
                                            type="button"
                                            className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm hover:bg-white/10"
                                            onMouseDown={e => {
                                                e.preventDefault();
                                                setFormData(prev => ({
                                                    ...prev,
                                                    real: account.address,
                                                }));
                                                setRealInputFocused(false);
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
                        {proxyStatusIndicator()}
                        {errors.real && (
                            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
                                <p className="text-sm font-medium text-amber-600 dark:text-amber-400">
                                    {errors.real}
                                </p>
                            </div>
                        )}
                    </div>

                    {/* On-chain proxy details with checkboxes and per-proxy names */}
                    {proxyStatus === 'verified' && onChainProxies.length > 0 && (
                        <div className="space-y-3 rounded-md border p-3">
                            <div className="flex items-center justify-between">
                                <p className="text-sm font-medium">
                                    Proxy Relationships ({onChainProxies.length})
                                    {addableCount === 0 && (
                                        <span className="ml-2 text-xs font-normal text-green-600">
                                            — all already added
                                        </span>
                                    )}
                                </p>
                                {addableCount > 1 && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 cursor-pointer px-2 text-xs"
                                        onClick={toggleAll}
                                    >
                                        {checkedIndices.size === addableCount
                                            ? 'Deselect All'
                                            : 'Select All'}
                                    </Button>
                                )}
                            </div>

                            <div className="space-y-3">
                                {onChainProxies.map((proxy, i) => {
                                    const isAlreadyAdded = alreadyAddedIndices.has(i);
                                    const isChecked = checkedIndices.has(i);
                                    const nameError = nameDuplicates[i];
                                    return (
                                        <div
                                            key={`${proxy.proxyType}-${proxy.delay}`}
                                            className={`rounded-md border p-3 transition-colors ${
                                                isAlreadyAdded
                                                    ? 'border-border opacity-50'
                                                    : isChecked
                                                      ? 'border-primary/30 bg-primary/5'
                                                      : 'border-border opacity-60'
                                            }`}
                                        >
                                            <div className="flex items-start gap-3">
                                                <Checkbox
                                                    checked={isAlreadyAdded || isChecked}
                                                    onCheckedChange={() => toggleProxy(i)}
                                                    disabled={isAlreadyAdded}
                                                    className="mt-0.5 cursor-pointer"
                                                />
                                                <div className="min-w-0 flex-1 space-y-2">
                                                    <div className="flex items-center gap-3 text-sm">
                                                        <span className="font-medium">
                                                            {proxy.proxyType}
                                                        </span>
                                                        <span className="text-muted-foreground text-xs">
                                                            {`delay: ${proxy.delay} block${proxy.delay !== 1 ? 's' : ''}`}
                                                        </span>
                                                        {isAlreadyAdded && (
                                                            <span className="text-xs text-green-600">
                                                                Already added
                                                            </span>
                                                        )}
                                                    </div>
                                                    {isChecked && !isAlreadyAdded && (
                                                        <div className="space-y-1">
                                                            <Input
                                                                value={proxyNames[i] ?? ''}
                                                                onChange={e =>
                                                                    setProxyNames(prev => ({
                                                                        ...prev,
                                                                        [i]: e.target.value,
                                                                    }))
                                                                }
                                                                placeholder="Account name"
                                                                className={`h-8 text-sm ${nameError ? 'border-amber-500 focus-visible:ring-amber-500' : ''}`}
                                                            />
                                                            {nameError && (
                                                                <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
                                                                    {nameError}
                                                                </p>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {errors.submit && <p className="text-destructive text-sm">{errors.submit}</p>}

                    <div className="flex justify-end space-x-2 pt-4">
                        <Button
                            type="button"
                            variant="outline"
                            onClick={handleClose}
                            disabled={isSubmitting}
                        >
                            Cancel
                        </Button>
                        {proxyStatus === 'verified' && isRealAccountConnected && (
                            <Button
                                type="button"
                                variant="outline"
                                className="hover:border-green-500/10 hover:bg-green-500/10 hover:text-green-400"
                                onClick={() => setCreateProxyOpen(true)}
                                disabled={isSubmitting}
                            >
                                Create Proxy
                            </Button>
                        )}
                        <Button type="submit" disabled={!canSubmit}>
                            {isSubmitting
                                ? 'Adding...'
                                : checkedIndices.size > 1
                                  ? `Add ${checkedIndices.size} Proxy Accounts`
                                  : 'Add Proxy Account'}
                        </Button>
                    </div>
                </form>
            </DialogContent>

            <CreateProxyModal
                isOpen={createProxyOpen}
                accounts={accounts}
                onClose={() => setCreateProxyOpen(false)}
                onSuccess={() => {
                    setCreateProxyOpen(false);
                    reverifyProxy();
                }}
                prefillReal={formData.real.trim()}
                prefillDelegate={selectedProxyAccount?.address}
            />
        </Dialog>
    );
}
