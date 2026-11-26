'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { formatAddress, accountKey, resolveSourceKey } from '@/lib/wallet-utils';
import { KNOWN_EXTENSIONS } from '@/lib/wallet-extensions';
import { Button } from '@/components/ui/button';
import {
    Card,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
} from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
    FiCreditCard,
    FiCopy,
    FiCheck,
    FiPieChart,
    FiArrowRight,
    FiRefreshCw,
    FiX,
    FiPlus,
    FiAlertTriangle,
    FiLink,
    FiSlash,
} from 'react-icons/fi';
import { IoEyeOff } from 'react-icons/io5';
import { MdOutlineAddCard } from 'react-icons/md';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { AddProxyAccountModal } from '@/components/AddProxyAccountModal';
import { CreateProxyModal } from '@/components/CreateProxyModal';
import { RevokeProxyModal } from '@/components/RevokeProxyModal';
import { ProxyAnnouncements } from '@/components/ProxyAnnouncements';
import { TaoMetricsClient } from '@/components/TaoMetricsClient';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { useTransactionAlerts } from '@/components/liquidity/hooks/useTransactionAlerts';
import { Identicon } from '@polkadot/react-identicon';
import type { WalletAccount } from '@/types/wallet';

export default function WalletPage() {
    const {
        isConnected,
        accounts,
        selectedAccount,
        isLoading,
        error,
        connect,
        refreshConnection,
        selectAccount,
        disconnect,
        disconnectAccount,
        addProxyAccount,
        removeProxyDefinition,
        removeAllProxies,
        openModal,
    } = useWallet();
    const { api } = useSubtensorApi();
    const { alerts, showAlert, hideAlert } = useTransactionAlerts();

    const [copied, setCopied] = useState(false);
    const [signerCopied, setSignerCopied] = useState(false);
    const [urlCopied, setUrlCopied] = useState(false);
    const [isReconnecting, setIsReconnecting] = useState(false);
    const [isAddProxyModalOpen, setIsAddProxyModalOpen] = useState(false);
    const [isCreateProxyOpen, setIsCreateProxyOpen] = useState(false);
    const [isRemoveAllProxiesOpen, setIsRemoveAllProxiesOpen] = useState(false);
    const [isRevokeProxyOpen, setIsRevokeProxyOpen] = useState(false);
    const [revokeProxyPrefill, setRevokeProxyPrefill] = useState<{
        real?: string;
        proxy?: { delegate: string; proxyType: string; delay: number };
    }>({});
    const [activeTab, setActiveTab] = useState('connected');
    const [userSwitchedTab, setUserSwitchedTab] = useState(false);
    const [proxyOnChainStatus, setProxyOnChainStatus] = useState<Map<string, boolean | null>>(
        new Map()
    );
    const [verifyingProxies, setVerifyingProxies] = useState(false);
    const lastVerifiedRef = useRef(0);
    const staleAlertedKeyRef = useRef<string | null>(null);

    useEffect(() => {
        if (!userSwitchedTab && selectedAccount) {
            setActiveTab(selectedAccount.proxy ? 'proxy' : 'connected');
        }
    }, [selectedAccount, userSwitchedTab]);

    const handleTabChange = (tab: string) => {
        setUserSwitchedTab(true);
        setActiveTab(tab);
    };

    const copyToClipboard = async (text: string, setState: (value: boolean) => void) => {
        try {
            if (navigator.clipboard && window.isSecureContext) {
                // Modern API approach
                await navigator.clipboard.writeText(text);
            } else {
                // Fallback for older browsers and mobile
                const textArea = document.createElement('textarea');
                textArea.value = text;
                textArea.style.position = 'fixed';
                textArea.style.left = '-999999px';
                textArea.style.top = '-999999px';
                document.body.appendChild(textArea);
                textArea.focus();
                textArea.select();
                document.execCommand('copy');
                textArea.remove();
            }
            setState(true);
            setTimeout(() => setState(false), 2000);
        } catch (err) {
            console.error('Failed to copy text: ', err);
        }
    };

    const copyAddress = () => {
        if (selectedAccount) {
            copyToClipboard(selectedAccount.address, setCopied);
        }
    };

    const handleRefreshWallets = async () => {
        setIsReconnecting(true);
        try {
            await refreshConnection();
        } catch (e) {
            window.location.reload();
        } finally {
            setIsReconnecting(false);
        }
    };

    const handleAccountSelect = (account: WalletAccount) => {
        if (
            account.address !== selectedAccount?.address ||
            account.proxy !== selectedAccount?.proxy ||
            account.signer.address !== selectedAccount?.signer.address
        ) {
            selectAccount(account);
        }
    };

    const connectedAccounts = useMemo(() => {
        const seen = new Set<string>();
        return accounts.filter(a => {
            if (a.proxy) return false;
            if (seen.has(accountKey(a))) return false;
            seen.add(accountKey(a));
            return true;
        });
    }, [accounts]);

    const proxyAccounts = useMemo(() => {
        const seen = new Set<string>();
        return accounts.filter(a => {
            if (!a.proxy) return false;
            if (seen.has(accountKey(a))) return false;
            seen.add(accountKey(a));
            return true;
        });
    }, [accounts]);
    const proxySignature = useMemo(
        () => proxyAccounts.map(a => accountKey(a)).join(','),
        [proxyAccounts]
    );

    useEffect(() => {
        setProxyOnChainStatus(new Map());
        lastVerifiedRef.current = 0;
    }, [proxySignature]);

    useEffect(() => {
        if (activeTab !== 'proxy' || !api || proxyAccounts.length === 0) {
            setVerifyingProxies(false);
            return;
        }
        if (Date.now() - lastVerifiedRef.current < 30_000) return;

        let cancelled = false;

        const queryProxiesOrThrow = async (realAddress: string) => {
            const proxies = await api.query.proxy.proxies(realAddress);
            const defs = (proxies as any)[0];
            const results: Array<{ delegate: string; proxyType: string; delay: number }> = [];
            for (const d of defs) {
                results.push({
                    delegate: (d as any).delegate.toString(),
                    proxyType: (d as any).proxyType.toString(),
                    delay: (d as any).delay.toNumber(),
                });
            }
            return results;
        };

        const verify = async () => {
            setVerifyingProxies(true);

            const uniqueReals = Array.from(new Set(proxyAccounts.map(a => a.address)));
            const results = await Promise.allSettled(
                uniqueReals.map(async real => ({
                    real,
                    proxies: await queryProxiesOrThrow(real),
                }))
            );

            const chainIndex = new Map<string, Set<string>>();
            const failedReals = new Set<string>();

            results.forEach((result, index) => {
                const real = uniqueReals[index];
                if (!real) return;

                if (result.status === 'fulfilled') {
                    const set = new Set<string>();
                    for (const p of result.value.proxies) {
                        set.add(`${p.delegate}:${p.proxyType}:${p.delay}`);
                    }
                    chainIndex.set(real, set);
                } else {
                    failedReals.add(real);
                    console.warn('[proxy-verification]', result.reason);
                }
            });

            const statusMap = new Map<string, boolean | null>();
            for (const account of proxyAccounts) {
                const key = accountKey(account);
                if (failedReals.has(account.address)) {
                    statusMap.set(key, null);
                    continue;
                }

                const chainSet = chainIndex.get(account.address);
                if (!chainSet) {
                    statusMap.set(key, null);
                    continue;
                }

                const lookupKey = `${account.signer.address}:${account.proxy?.forceProxyType || 'Any'}:${account.proxy?.delay ?? 0}`;
                statusMap.set(key, chainSet.has(lookupKey));
            }

            if (!cancelled) {
                setProxyOnChainStatus(statusMap);
                lastVerifiedRef.current = Date.now();
                setVerifyingProxies(false);
            }
        };

        verify().catch(error => {
            if (!cancelled) {
                console.warn('[proxy-verification]', error);
                setVerifyingProxies(false);
            }
        });

        return () => {
            cancelled = true;
            setVerifyingProxies(false);
        };
    }, [activeTab, api, proxyAccounts, proxySignature]);

    useEffect(() => {
        if (!selectedAccount?.proxy) {
            staleAlertedKeyRef.current = null;
            return;
        }

        const key = accountKey(selectedAccount);
        const status = proxyOnChainStatus.get(key);
        if (status === false && staleAlertedKeyRef.current !== key) {
            showAlert(
                'warning',
                'Active proxy not found on-chain',
                'This proxy may have been revoked. Switch to another account.'
            );
            staleAlertedKeyRef.current = key;
            return;
        }

        if (status !== false && staleAlertedKeyRef.current === key) {
            staleAlertedKeyRef.current = null;
        }
    }, [proxyOnChainStatus, selectedAccount, showAlert]);

    const isAccountActive = (account: WalletAccount) =>
        account.address === selectedAccount?.address &&
        account.proxy?.forceProxyType === selectedAccount?.proxy?.forceProxyType &&
        account.proxy?.delay === selectedAccount?.proxy?.delay &&
        account.signer.address === selectedAccount?.signer.address;

    if (!isConnected || !selectedAccount) {
        return (
            <>
                <TaoMetricsClient />
                <div className="flex min-h-full items-center justify-center px-4">
                    <Card className="w-full max-w-md">
                        <CardHeader className="text-center">
                            <CardTitle>Connect Wallet</CardTitle>
                            <CardDescription className="hidden sm:block">
                                Connect your Polkadot-compatible wallet to interact with Bittensor.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="flex flex-col items-center justify-center py-8">
                            <Button
                                onClick={() => connect()}
                                disabled={isLoading}
                                className="font-mono"
                            >
                                <FiCreditCard className="mr-2" />
                                {isLoading ? 'Connecting...' : 'Connect Wallet'}
                            </Button>
                            {error && (
                                <p
                                    className="text-destructive mt-4 font-mono text-sm"
                                    dangerouslySetInnerHTML={{ __html: error }}
                                />
                            )}
                        </CardContent>
                    </Card>
                </div>
            </>
        );
    }

    return (
        <>
            <TaoMetricsClient />
            <div className="container mx-auto max-w-5xl px-1 py-3 sm:px-4 sm:py-8">
                <Card className="min-h-[calc(100vh-10rem)]">
                    <CardHeader className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-6">
                        <div>
                            <CardTitle>
                                {activeTab === 'connected' ? 'Manage Accounts' : 'Manage Proxies'}
                            </CardTitle>
                        </div>
                        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
                            {activeTab === 'connected' ? (
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={handleRefreshWallets}
                                                disabled={isReconnecting}
                                                className="flex h-8 w-full items-center justify-center gap-2 px-2 text-xs hover:border-green-500/10 hover:bg-green-500/10 hover:text-green-400 sm:w-auto sm:text-sm"
                                            >
                                                <FiRefreshCw
                                                    className={`h-4 w-4 ${isReconnecting ? 'animate-spin' : ''}`}
                                                />
                                                <span className="hidden sm:inline">
                                                    Refresh Wallets
                                                </span>
                                                <span className="sm:hidden">Refresh</span>
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom">
                                            Refresh available wallets
                                        </TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={openModal}
                                                className="flex h-8 w-full items-center justify-center gap-1 px-2 text-xs hover:border-blue-500/10 hover:bg-blue-500/10 hover:text-blue-400 sm:w-auto sm:text-sm"
                                            >
                                                <FiPlus className="h-4 w-4" />
                                                <span className="hidden sm:inline">Add Wallet</span>
                                                <span className="sm:hidden">Add</span>
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom">
                                            Connect wallet extension
                                        </TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={disconnect}
                                                className="flex h-8 w-full items-center justify-center gap-1 border-red-500/30 px-2 text-xs text-red-400 hover:border-red-500/10 hover:bg-red-500/10 hover:text-red-300 sm:w-auto sm:text-sm"
                                            >
                                                <FiX className="h-4 w-4" />
                                                <span className="hidden sm:inline">
                                                    Disconnect All
                                                </span>
                                                <span className="sm:hidden">Disconnect</span>
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom">
                                            Disconnect all wallets
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            ) : (
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => setIsCreateProxyOpen(true)}
                                                disabled={connectedAccounts.length === 0}
                                                className="flex h-8 w-full items-center justify-center gap-1 px-2 text-xs hover:border-green-500/10 hover:bg-green-500/10 hover:text-green-400 sm:w-auto sm:text-sm"
                                            >
                                                <FiLink className="h-4 w-4" />
                                                <span className="hidden sm:inline">
                                                    Create Proxy
                                                </span>
                                                <span className="sm:hidden">Create</span>
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom">
                                            Create on-chain proxy relationship
                                        </TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => setIsAddProxyModalOpen(true)}
                                                disabled={connectedAccounts.length === 0}
                                                className="flex h-8 w-full items-center justify-center gap-1 px-2 text-xs hover:border-blue-500/10 hover:bg-blue-500/10 hover:text-blue-400 sm:w-auto sm:text-sm"
                                            >
                                                <FiPlus className="h-4 w-4" />
                                                <span className="hidden sm:inline">Add Proxy</span>
                                                <span className="sm:hidden">Add</span>
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom">
                                            Add existing proxy account
                                        </TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => {
                                                    setRevokeProxyPrefill({});
                                                    setIsRevokeProxyOpen(true);
                                                }}
                                                disabled={connectedAccounts.length === 0}
                                                className="flex h-8 w-full items-center justify-center gap-1 px-2 text-xs hover:border-orange-500/10 hover:bg-orange-500/10 hover:text-orange-400 sm:w-auto sm:text-sm"
                                            >
                                                <FiSlash className="h-4 w-4" />
                                                <span className="hidden sm:inline">
                                                    Revoke Proxy
                                                </span>
                                                <span className="sm:hidden">Revoke</span>
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom">
                                            Revoke on-chain proxy relationships
                                        </TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => setIsRemoveAllProxiesOpen(true)}
                                                disabled={proxyAccounts.length === 0}
                                                className="flex h-8 w-full items-center justify-center gap-1 border-red-500/30 px-2 text-xs text-red-400 hover:border-red-500/10 hover:bg-red-500/10 hover:text-red-300 sm:w-auto sm:text-sm"
                                            >
                                                <FiX className="h-4 w-4" />
                                                <span className="hidden sm:inline">Forget All</span>
                                                <span className="sm:hidden">Forget</span>
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="bottom">
                                            Forget all proxy accounts from app
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            )}
                        </div>
                    </CardHeader>

                    <CardContent className="px-4 pb-4 sm:px-6 sm:pb-6">
                        <div className="space-y-4">
                            <div className="border-border/50 space-y-3 border-b pb-3">
                                <div>
                                    <h3 className="mb-1 text-sm font-medium text-green-700 dark:text-green-400">
                                        Active Account
                                    </h3>
                                    <p className="text-primary text-lg font-semibold">
                                        {selectedAccount.name || 'Unnamed Account'}
                                    </p>
                                </div>
                                {selectedAccount.proxy ? (
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4">
                                        <div>
                                            <h3 className="text-muted-foreground mb-1 text-sm font-medium">
                                                Real Account Address
                                            </h3>
                                            <div className="flex items-center gap-2">
                                                <Identicon
                                                    value={selectedAccount.address}
                                                    size={28}
                                                />
                                                <p className="min-w-0 flex-1 overflow-hidden font-mono text-sm text-ellipsis">
                                                    {formatAddress(selectedAccount.address, 6)}
                                                </p>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    onClick={copyAddress}
                                                    className="h-6 w-6 shrink-0 p-0"
                                                    title="Copy address"
                                                >
                                                    {copied ? (
                                                        <FiCheck size={14} />
                                                    ) : (
                                                        <FiCopy size={14} />
                                                    )}
                                                </Button>
                                            </div>
                                        </div>
                                        <div>
                                            <h3 className="text-muted-foreground mb-1 text-sm font-medium">
                                                Signer
                                            </h3>
                                            <div className="flex items-center gap-2">
                                                <Identicon
                                                    value={selectedAccount.signer.address}
                                                    size={28}
                                                />
                                                <p className="min-w-0 flex-1 overflow-hidden font-mono text-sm text-ellipsis">
                                                    {formatAddress(
                                                        selectedAccount.signer.address,
                                                        6
                                                    )}
                                                </p>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    onClick={() =>
                                                        copyToClipboard(
                                                            selectedAccount.signer.address,
                                                            setSignerCopied
                                                        )
                                                    }
                                                    className="h-6 w-6 shrink-0 p-0"
                                                    title="Copy signer address"
                                                >
                                                    {signerCopied ? (
                                                        <FiCheck size={14} />
                                                    ) : (
                                                        <FiCopy size={14} />
                                                    )}
                                                </Button>
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <div>
                                        <h3 className="text-muted-foreground mb-1 text-sm font-medium">
                                            Address
                                        </h3>
                                        <div className="flex items-center gap-2">
                                            <Identicon value={selectedAccount.address} size={28} />
                                            <p className="min-w-0 flex-1 overflow-hidden font-mono text-sm text-ellipsis">
                                                {formatAddress(selectedAccount.address, 6)}
                                            </p>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={copyAddress}
                                                className="h-6 w-6 shrink-0 p-0"
                                                title="Copy address"
                                            >
                                                {copied ? (
                                                    <FiCheck size={14} />
                                                ) : (
                                                    <FiCopy size={14} />
                                                )}
                                            </Button>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Accounts Tabs */}
                            <Tabs
                                value={activeTab}
                                onValueChange={handleTabChange}
                                className="w-full"
                            >
                                <TooltipProvider delayDuration={0}>
                                    <TabsList className="w-full">
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <span className="flex flex-1">
                                                    <TabsTrigger
                                                        value="connected"
                                                        className="flex-1 gap-1.5"
                                                    >
                                                        Connected Accounts
                                                        <span className="bg-muted-foreground/20 rounded-full px-1.5 py-0.5 text-[10px] leading-none">
                                                            {connectedAccounts.length}
                                                        </span>
                                                    </TabsTrigger>
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent side="bottom">
                                                Wallets connected via browser extensions
                                            </TooltipContent>
                                        </Tooltip>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <span className="flex flex-1">
                                                    <TabsTrigger
                                                        value="proxy"
                                                        className="flex-1 gap-1.5"
                                                    >
                                                        Added Proxies
                                                        <span className="bg-muted-foreground/20 rounded-full px-1.5 py-0.5 text-[10px] leading-none">
                                                            {proxyAccounts.length}
                                                        </span>
                                                    </TabsTrigger>
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent side="bottom">
                                                Proxy accounts saved locally on this device
                                            </TooltipContent>
                                        </Tooltip>
                                    </TabsList>
                                </TooltipProvider>

                                {/* Connected Accounts Tab */}
                                <TabsContent value="connected">
                                    <div className="max-h-80 space-y-2 overflow-y-auto pr-2">
                                        {connectedAccounts.length > 0 ? (
                                            connectedAccounts.map(account => {
                                                const isActive = isAccountActive(account);
                                                const providerMeta = KNOWN_EXTENSIONS.find(
                                                    m => m.key === account.source
                                                );
                                                const providerLabel = providerMeta?.name
                                                    ? providerMeta.name
                                                    : account.source
                                                      ? resolveSourceKey(account.source)
                                                      : 'unknown source';
                                                return (
                                                    <div
                                                        key={accountKey(account)}
                                                        className={`group hover:bg-accent/50 cursor-pointer rounded-md border p-3 transition-colors ${
                                                            isActive
                                                                ? 'border-primary bg-primary/10'
                                                                : 'border-white/10'
                                                        }`}
                                                        onClick={() => handleAccountSelect(account)}
                                                    >
                                                        <div className="flex items-center gap-3">
                                                            <Identicon
                                                                value={account.address}
                                                                size={32}
                                                            />
                                                            <div className="flex min-w-0 flex-1 flex-col">
                                                                <span className="truncate text-sm font-medium">
                                                                    {account.name ||
                                                                        'Unnamed Account'}
                                                                </span>
                                                                <div className="text-muted-foreground font-mono text-xs">
                                                                    {formatAddress(
                                                                        account.address,
                                                                        6
                                                                    )}
                                                                </div>
                                                                {providerLabel && (
                                                                    <TooltipProvider
                                                                        delayDuration={0}
                                                                    >
                                                                        <Tooltip>
                                                                            <TooltipTrigger asChild>
                                                                                <span className="mt-1 inline-flex w-fit cursor-default rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-400 sm:hidden">
                                                                                    {providerLabel}
                                                                                </span>
                                                                            </TooltipTrigger>
                                                                            <TooltipContent side="bottom">
                                                                                Connected via{' '}
                                                                                {providerLabel}{' '}
                                                                                browser extension
                                                                            </TooltipContent>
                                                                        </Tooltip>
                                                                    </TooltipProvider>
                                                                )}
                                                            </div>
                                                            {providerLabel && (
                                                                <TooltipProvider delayDuration={0}>
                                                                    <Tooltip>
                                                                        <TooltipTrigger asChild>
                                                                            <span className="hidden shrink-0 cursor-default rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-400 sm:inline-flex">
                                                                                {providerLabel}
                                                                            </span>
                                                                        </TooltipTrigger>
                                                                        <TooltipContent side="top">
                                                                            Connected via{' '}
                                                                            {providerLabel} browser
                                                                            extension
                                                                        </TooltipContent>
                                                                    </Tooltip>
                                                                </TooltipProvider>
                                                            )}
                                                            <TooltipProvider delayDuration={0}>
                                                                <Tooltip>
                                                                    <TooltipTrigger asChild>
                                                                        <Button
                                                                            variant="ghost"
                                                                            size="icon"
                                                                            className="text-foreground/70 hover:text-destructive h-6 w-6 shrink-0 transition-colors"
                                                                            onClick={e => {
                                                                                e.stopPropagation();
                                                                                disconnectAccount(
                                                                                    account
                                                                                );
                                                                                showAlert(
                                                                                    'success',
                                                                                    'Account hidden',
                                                                                    `${
                                                                                        account.name ||
                                                                                        formatAddress(
                                                                                            account.address,
                                                                                            6
                                                                                        )
                                                                                    } set to hidden. Toggle account visibility in Manage Wallets.`
                                                                                );
                                                                            }}
                                                                        >
                                                                            <IoEyeOff className="h-3.5 w-3.5" />
                                                                        </Button>
                                                                    </TooltipTrigger>
                                                                    <TooltipContent side="top">
                                                                        Hide account
                                                                    </TooltipContent>
                                                                </Tooltip>
                                                            </TooltipProvider>
                                                        </div>
                                                    </div>
                                                );
                                            })
                                        ) : (
                                            <div className="text-muted-foreground p-4 text-center text-sm">
                                                No accounts connected. Click &quot;Add Wallet&quot;
                                                to connect an extension.
                                            </div>
                                        )}
                                    </div>
                                </TabsContent>

                                {/* Proxy Accounts Tab */}
                                <TabsContent value="proxy">
                                    {verifyingProxies && (
                                        <div className="text-muted-foreground mb-2 flex items-center gap-2 text-xs">
                                            <FiRefreshCw className="h-3 w-3 animate-spin" />
                                            Verifying proxies on-chain...
                                        </div>
                                    )}
                                    <div className="max-h-80 space-y-2 overflow-y-auto pr-2">
                                        {proxyAccounts.length > 0 ? (
                                            proxyAccounts.map(account => {
                                                const isActive = isAccountActive(account);
                                                const signerConnected = accounts.some(
                                                    a =>
                                                        !a.proxy &&
                                                        a.address === account.signer.address
                                                );
                                                const verificationKey = accountKey(account);
                                                const chainStatus =
                                                    proxyOnChainStatus.get(verificationKey);
                                                const isStale = chainStatus === false;
                                                return (
                                                    <div
                                                        key={accountKey(account)}
                                                        className={`group rounded-md border border-l-2 border-l-blue-500/60 p-3 transition-colors ${
                                                            isActive
                                                                ? 'border-primary bg-primary/10'
                                                                : 'border-white/10'
                                                        } ${
                                                            isStale
                                                                ? 'opacity-50'
                                                                : signerConnected
                                                                  ? 'hover:bg-accent/50 cursor-pointer'
                                                                  : 'opacity-60'
                                                        }`}
                                                        onClick={() =>
                                                            !isStale &&
                                                            signerConnected &&
                                                            handleAccountSelect(account)
                                                        }
                                                    >
                                                        <div className="flex flex-wrap items-start gap-3 sm:items-center">
                                                            <Identicon
                                                                value={account.address}
                                                                size={32}
                                                            />
                                                            <div className="flex min-w-0 flex-1 flex-col">
                                                                <span className="truncate text-sm font-medium">
                                                                    {account.name ||
                                                                        'Unnamed Account'}
                                                                </span>
                                                                <div className="text-muted-foreground font-mono text-xs">
                                                                    {formatAddress(
                                                                        account.address,
                                                                        6
                                                                    )}
                                                                    <span className="ml-2 opacity-60">
                                                                        via{' '}
                                                                        {formatAddress(
                                                                            account.signer.address,
                                                                            4
                                                                        )}
                                                                    </span>
                                                                </div>
                                                                {!signerConnected && !isStale && (
                                                                    <div className="mt-1.5 flex items-center gap-1.5">
                                                                        <FiAlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />
                                                                        <span className="text-xs text-amber-500">
                                                                            Connect{' '}
                                                                            {formatAddress(
                                                                                account.signer
                                                                                    .address,
                                                                                4
                                                                            )}{' '}
                                                                            to use —{' '}
                                                                            <button
                                                                                type="button"
                                                                                className="cursor-pointer underline hover:text-amber-400"
                                                                                onClick={e => {
                                                                                    e.stopPropagation();
                                                                                    openModal();
                                                                                }}
                                                                            >
                                                                                Connect
                                                                            </button>
                                                                        </span>
                                                                    </div>
                                                                )}
                                                                {isStale && (
                                                                    <div className="mt-1.5 flex items-center gap-1.5">
                                                                        <FiAlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />
                                                                        <span className="text-xs text-amber-500">
                                                                            Not found on-chain. This
                                                                            proxy may have been
                                                                            revoked.
                                                                        </span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                            <div className="order-3 mt-1 flex w-full flex-wrap items-center gap-2 sm:order-none sm:mt-0 sm:w-auto sm:shrink-0 sm:gap-2">
                                                                <TooltipProvider delayDuration={0}>
                                                                    <Tooltip>
                                                                        <TooltipTrigger asChild>
                                                                            <span className="cursor-default rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-medium text-blue-400">
                                                                                {account.proxy
                                                                                    ?.forceProxyType ||
                                                                                    'Any'}
                                                                            </span>
                                                                        </TooltipTrigger>
                                                                        <TooltipContent side="top">
                                                                            Proxy Type
                                                                        </TooltipContent>
                                                                    </Tooltip>
                                                                </TooltipProvider>
                                                                <TooltipProvider delayDuration={0}>
                                                                    <Tooltip>
                                                                        <TooltipTrigger asChild>
                                                                            <span className="text-muted-foreground cursor-default rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-medium">
                                                                                {account.proxy
                                                                                    ?.delay ??
                                                                                    0}{' '}
                                                                                blocks
                                                                            </span>
                                                                        </TooltipTrigger>
                                                                        <TooltipContent side="top">
                                                                            Delay
                                                                        </TooltipContent>
                                                                    </Tooltip>
                                                                </TooltipProvider>
                                                            </div>
                                                            <TooltipProvider delayDuration={0}>
                                                                {!isStale &&
                                                                    (() => {
                                                                        const realConnected =
                                                                            connectedAccounts.some(
                                                                                a =>
                                                                                    a.address ===
                                                                                    account.address
                                                                            );
                                                                        return (
                                                                            <Tooltip>
                                                                                <TooltipTrigger
                                                                                    asChild
                                                                                >
                                                                                    <Button
                                                                                        variant="ghost"
                                                                                        size="icon"
                                                                                        className="text-muted-foreground/90 h-6 w-6 shrink-0 transition-colors hover:text-orange-400"
                                                                                        disabled={
                                                                                            !realConnected
                                                                                        }
                                                                                        onClick={e => {
                                                                                            e.stopPropagation();
                                                                                            if (
                                                                                                account.proxy
                                                                                            ) {
                                                                                                setRevokeProxyPrefill(
                                                                                                    {
                                                                                                        real: account.address,
                                                                                                        proxy: {
                                                                                                            delegate:
                                                                                                                account
                                                                                                                    .signer
                                                                                                                    .address,
                                                                                                            proxyType:
                                                                                                                account
                                                                                                                    .proxy
                                                                                                                    .forceProxyType ||
                                                                                                                'Any',
                                                                                                            delay:
                                                                                                                account
                                                                                                                    .proxy
                                                                                                                    .delay ??
                                                                                                                0,
                                                                                                        },
                                                                                                    }
                                                                                                );
                                                                                                setIsRevokeProxyOpen(
                                                                                                    true
                                                                                                );
                                                                                            }
                                                                                        }}
                                                                                    >
                                                                                        <FiSlash className="h-3.5 w-3.5" />
                                                                                    </Button>
                                                                                </TooltipTrigger>
                                                                                <TooltipContent
                                                                                    side="top"
                                                                                    className="max-w-[220px] text-center"
                                                                                >
                                                                                    {realConnected
                                                                                        ? 'Revoke this proxy on-chain. The real account will sign to remove delegate access.'
                                                                                        : `Connect ${formatAddress(account.address, 4)} to revoke this proxy on-chain`}
                                                                                </TooltipContent>
                                                                            </Tooltip>
                                                                        );
                                                                    })()}
                                                                <Tooltip>
                                                                    <TooltipTrigger asChild>
                                                                        <Button
                                                                            variant="ghost"
                                                                            size="icon"
                                                                            className="text-muted-foreground/90 hover:text-destructive h-6 w-6 shrink-0 transition-colors"
                                                                            onClick={e => {
                                                                                e.stopPropagation();
                                                                                if (account.proxy) {
                                                                                    removeProxyDefinition(
                                                                                        account.address,
                                                                                        account
                                                                                            .signer
                                                                                            .address,
                                                                                        account
                                                                                            .proxy
                                                                                            .forceProxyType ||
                                                                                            'Any',
                                                                                        account
                                                                                            .proxy
                                                                                            .delay ??
                                                                                            0
                                                                                    );
                                                                                }
                                                                                showAlert(
                                                                                    'success',
                                                                                    'Proxy forgotten',
                                                                                    account.name ||
                                                                                        formatAddress(
                                                                                            account.address,
                                                                                            6
                                                                                        )
                                                                                );
                                                                            }}
                                                                        >
                                                                            <FiX className="h-3.5 w-3.5" />
                                                                        </Button>
                                                                    </TooltipTrigger>
                                                                    <TooltipContent
                                                                        side="top"
                                                                        className="max-w-[220px] text-center"
                                                                    >
                                                                        {isStale
                                                                            ? 'Remove stale proxy from your local list'
                                                                            : 'Forget this proxy locally. On-chain relationships are not affected. You can add it back later.'}
                                                                    </TooltipContent>
                                                                </Tooltip>
                                                            </TooltipProvider>
                                                        </div>
                                                    </div>
                                                );
                                            })
                                        ) : (
                                            <div className="text-muted-foreground p-4 text-center text-sm">
                                                No proxy accounts added. Click &quot;Add Proxy&quot;
                                                to create one.
                                            </div>
                                        )}
                                    </div>
                                    {selectedAccount?.proxy && (
                                        <div className="mt-4">
                                            <ProxyAnnouncements account={selectedAccount} />
                                        </div>
                                    )}
                                </TabsContent>
                            </Tabs>

                            {/* Portfolio Link */}
                            <div className="border-border bg-accent/10 mt-6 rounded-md border p-4">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center">
                                        <FiPieChart className="text-primary mr-2" size={18} />
                                        <h3 className="text-sm font-medium">
                                            Portfolio of {selectedAccount.name || 'Unnamed Account'}
                                        </h3>
                                    </div>
                                    <Link
                                        href={`/portfolio/${selectedAccount.address}`}
                                        className="text-primary flex items-center text-sm hover:underline"
                                    >
                                        View
                                        <FiArrowRight className="ml-1" size={14} />
                                    </Link>
                                </div>
                                <p className="text-muted-foreground mt-1 text-xs">
                                    View your token holdings and stake in the Bittensor network
                                </p>
                            </div>
                        </div>
                    </CardContent>

                    <CardFooter className="flex flex-col justify-center px-4 pb-4 sm:px-6 sm:pb-6">
                        <p className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                            <span>See hidden accounts in </span>
                            <span
                                onClick={() => openModal()}
                                className="text-primary hover:text-primary/80 flex cursor-pointer items-center gap-1 underline"
                            >
                                <MdOutlineAddCard className="inline-block h-3 w-3" />{' '}
                                <span>Manage Wallets</span>
                            </span>
                        </p>
                        <p className="text-muted-foreground text-xs">
                            Please manage permissions in your wallet extension
                        </p>
                    </CardFooter>
                </Card>

                <CreateProxyModal
                    isOpen={isCreateProxyOpen}
                    accounts={accounts}
                    onClose={() => setIsCreateProxyOpen(false)}
                    onSuccess={created => {
                        if (!created) return;
                        const signer = connectedAccounts.find(a => a.address === created.delegate);
                        if (signer) {
                            addProxyAccount({
                                address: created.realAddress,
                                name: `${signer.name || 'Proxy'} (${created.proxyType})`,
                                proxy: { delay: created.delay, forceProxyType: created.proxyType },
                                signer: signer.signer,
                                source: signer.source,
                            });
                            showAlert(
                                'success',
                                'Proxy saved',
                                'Proxy account added to your wallet automatically'
                            );
                        }
                    }}
                />

                <AddProxyAccountModal
                    isOpen={isAddProxyModalOpen}
                    accounts={accounts}
                    onClose={() => setIsAddProxyModalOpen(false)}
                    onAddProxyAccount={addProxyAccount}
                />

                <RevokeProxyModal
                    isOpen={isRevokeProxyOpen}
                    accounts={accounts}
                    onClose={() => {
                        setIsRevokeProxyOpen(false);
                        setRevokeProxyPrefill({});
                    }}
                    onSuccess={(revoked, realAddress) => {
                        for (const p of revoked) {
                            removeProxyDefinition(realAddress, p.delegate, p.proxyType, p.delay);
                        }
                        showAlert(
                            'success',
                            'Proxy revoked',
                            `${revoked.length} proxy relationship(s) revoked on-chain`
                        );
                    }}
                    prefillReal={revokeProxyPrefill.real}
                    prefillProxy={revokeProxyPrefill.proxy}
                />

                {/* Forget All Proxies Confirmation */}
                <Dialog open={isRemoveAllProxiesOpen} onOpenChange={setIsRemoveAllProxiesOpen}>
                    <DialogContent className="sm:max-w-2xl">
                        <DialogHeader>
                            <div className="flex items-center gap-2">
                                <FiAlertTriangle className="h-5 w-5 shrink-0 text-red-400" />
                                <DialogTitle>Forget All Proxy Accounts</DialogTitle>
                            </div>
                            <DialogDescription className="pt-2">
                                All proxy accounts will be forgotten from this app. On-chain proxy
                                relationships are not affected. You can re-add them later through
                                &quot;Add Proxy&quot;.
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button
                                variant="outline"
                                onClick={() => setIsRemoveAllProxiesOpen(false)}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="destructive"
                                onClick={() => {
                                    const count = proxyAccounts.length;
                                    removeAllProxies();
                                    setIsRemoveAllProxiesOpen(false);
                                    setActiveTab('connected');
                                    showAlert(
                                        'success',
                                        'All proxies forgotten',
                                        `${count} proxy account(s) forgotten from app`
                                    );
                                }}
                            >
                                Forget All
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>

            {/* Toast notifications */}
            <div className="fixed top-4 right-8 z-50 flex w-80 flex-col gap-2">
                {alerts.map(alert => (
                    <TransactionAlert
                        key={alert.id}
                        type={alert.type}
                        title={alert.title}
                        message={alert.message}
                        isVisible={alert.isVisible}
                        onClose={() => hideAlert(alert.id)}
                    />
                ))}
            </div>
        </>
    );
}
