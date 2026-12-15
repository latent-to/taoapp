'use client';

import React, { useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ui/accordion';
import { Button } from '@/components/ui/button';
import { getAccountSelectionKey } from '@/context/wallet-context-utils';
import { NOVA_WALLET_APP_LINK } from '@/lib/constants';
import { isRecommendedExtension } from '@/lib/wallet-extensions';
import { sortAccountsByName } from '@/lib/wallet-utils';
import { cn } from '@/lib/utils';
import type { ConnectedWalletAccount, WalletAccount, WalletExtensionStatus } from '@/types/wallet';
import { Identicon } from '@polkadot/react-identicon';
import Image from 'next/image';
import { FiAlertCircle, FiBox, FiCheck, FiLoader, FiRefreshCw, FiX } from 'react-icons/fi';
import { IoEye, IoEyeOff } from 'react-icons/io5';

const WALLET_PROVIDER_LOGOS: Record<string, string> = {
    'taoapp-wallet': '/icons/icon-192x192.png',
    'polkadot-js': '/other-logos/polkadot-js.png',
    talisman: '/other-logos/talisman.png',
    'bittensor-wallet': '/other-logos/tao-com-wallet.png',
    // crucible: '/other-logos/crucible.png', // TODO: re-enable with extension
    taoxyz: '/other-logos/taoxyz.png',
    'subwallet-js': '/other-logos/subwallet.png',
};

const MODAL_HEADING_WEIGHT_CLASS = 'font-light!';

function truncate(address: string): string {
    return address ? `${address.slice(0, 8)}...${address.slice(-6)}` : '';
}

function extensionDisplayName(source: string, extensions: WalletExtensionStatus[]): string {
    return extensions.find(extension => extension.key === source)?.name ?? source;
}

interface WalletRowProps {
    extension: WalletExtensionStatus;
    connecting: boolean;
    connectingKey: string | null;
    disconnectingKey: string | null;
    onConnect: (key: string) => void;
    onDisconnect: (key: string) => void;
    primary?: boolean;
    showDescription?: boolean;
}

function WalletRow({
    extension,
    connecting,
    connectingKey,
    disconnectingKey,
    onConnect,
    onDisconnect,
    primary = false,
    showDescription = true,
}: WalletRowProps) {
    const isConnecting = connectingKey === extension.key;
    const isDisconnecting = disconnectingKey === extension.key;
    const disabled =
        !extension.detected ||
        (connecting && !isConnecting) ||
        (!!disconnectingKey && !isDisconnecting);
    const logo = WALLET_PROVIDER_LOGOS[extension.key];

    return (
        <div
            data-testid={`wallet-row-${extension.key}`}
            className={cn(
                'group bg-muted/40 hover:bg-accent active:bg-accent/80 flex min-w-0 items-center justify-between gap-3 rounded-xl p-3 transition-colors motion-reduce:transition-none md:min-h-[53px] md:py-[7px]',
                extension.connected
                    ? 'bg-green-500/10 hover:bg-green-500/15'
                    : primary
                      ? 'bg-primary/5 hover:bg-primary/10 shadow-xs'
                      : undefined
            )}
        >
            <div className="flex min-w-0 items-center gap-3">
                <div
                    className={cn(
                        'flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full md:h-8 md:w-8',
                        extension.key !== 'taoapp-wallet' && 'bg-muted'
                    )}
                >
                    {logo ? (
                        <Image
                            src={logo}
                            alt={extension.name}
                            width={30}
                            height={30}
                            className="rounded-full object-cover"
                        />
                    ) : (
                        <FiBox aria-hidden="true" className="size-icon-lg text-muted-foreground" />
                    )}
                </div>
                <div className="min-w-0 flex-1 overflow-hidden">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <span
                            className={cn(
                                'min-w-0 truncate text-sm font-medium',
                                primary && 'text-wallet-action'
                            )}
                        >
                            {extension.name}
                        </span>
                        {extension.connected && (
                            <span
                                aria-label="Connected"
                                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-green-500 text-white"
                            >
                                <FiCheck aria-hidden="true" className="h-2.5 w-2.5" />
                            </span>
                        )}
                    </div>
                    {showDescription && (
                        <div className="text-muted-foreground text-xs leading-relaxed">
                            {extension.description}
                        </div>
                    )}
                </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
                {(isConnecting || isDisconnecting) && (
                    <FiLoader
                        aria-label="Loading"
                        className="text-primary h-4 w-4 animate-spin motion-reduce:animate-none"
                    />
                )}
                {extension.connected && (
                    <div className="flex items-center gap-1">
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Refresh ${extension.name}`}
                            className="h-11 min-w-11 gap-1.5 px-0 text-xs text-green-700 hover:bg-green-500/15 sm:h-8 sm:min-w-0 sm:px-2.5 dark:text-green-400"
                            onClick={() => onConnect(extension.key)}
                            disabled={disabled || isDisconnecting}
                        >
                            <FiRefreshCw aria-hidden="true" className="size-icon-md" />
                            <span className="sr-only sm:not-sr-only">Refresh</span>
                        </Button>
                        <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Disconnect ${extension.name}`}
                            onClick={() => onDisconnect(extension.key)}
                            disabled={disconnectingKey !== null}
                            className="hover:bg-destructive/10 size-11 rounded-full p-1 sm:size-8"
                        >
                            <FiX aria-hidden="true" className="size-3" />
                        </Button>
                    </div>
                )}
                {!extension.connected && extension.detected && extension.connectable && (
                    <Button
                        size="sm"
                        className="h-11 px-3 text-xs sm:h-8"
                        onClick={() => onConnect(extension.key)}
                        disabled={
                            (connecting && !isConnecting) ||
                            (!!disconnectingKey && !isDisconnecting)
                        }
                    >
                        Connect
                    </Button>
                )}
                {!extension.connected && extension.detected && !extension.connectable && (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-11 px-3 text-xs sm:h-8"
                        onClick={() => onConnect(extension.key)}
                        disabled={
                            (connecting && !isConnecting) ||
                            (!!disconnectingKey && !isDisconnecting)
                        }
                    >
                        Activate
                    </Button>
                )}
                {!extension.detected && extension.installUrl && (
                    <Button asChild size="sm" variant="ghost" className="h-11 px-3 text-xs sm:h-8">
                        <a href={extension.installUrl} target="_blank" rel="noopener noreferrer">
                            Install
                        </a>
                    </Button>
                )}
                {!extension.detected && !extension.installUrl && (
                    <span className="text-muted-foreground text-xs">Not Found</span>
                )}
            </div>
        </div>
    );
}

interface AccountRowProps {
    account: ConnectedWalletAccount;
    active: boolean;
    selectable: boolean;
    extensions: WalletExtensionStatus[];
    onSelectAccount: (account: WalletAccount) => void;
    toggleAccountVisibility: (account: WalletAccount) => void;
}

function AccountRow({
    account,
    active,
    selectable,
    extensions,
    onSelectAccount,
    toggleAccountVisibility,
}: AccountRowProps) {
    const label = account.name || truncate(account.address);
    const hidden = account.visible === false;
    const sourceName = account.source ? extensionDisplayName(account.source, extensions) : null;
    return (
        <div
            className={cn(
                'group bg-muted/40 hover:bg-accent active:bg-accent/80 flex min-w-0 items-center gap-2.5 rounded-lg px-3 py-2.5 transition-colors motion-reduce:transition-none',
                active && 'shadow-xs'
            )}
        >
            <button
                type="button"
                className="focus-visible:ring-ring/50 min-h-11 min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-[3px] sm:min-h-0"
                onClick={() => onSelectAccount(account)}
                disabled={!selectable}
            >
                <div className="flex min-w-0 items-center gap-2.5">
                    {active ? (
                        <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-green-500">
                            <FiCheck aria-hidden="true" className="h-3 w-3 text-white" />
                        </div>
                    ) : (
                        <Identicon value={account.address} size={20} className="shrink-0" />
                    )}
                    <div className="flex min-w-0 flex-1 flex-col">
                        <span className="block truncate text-sm leading-tight font-normal">
                            {label}
                        </span>
                        <span className="text-muted-foreground block truncate font-mono text-xs leading-tight">
                            {truncate(account.address)}
                        </span>
                    </div>
                </div>
            </button>
            <div className="flex shrink-0 items-center gap-2.5">
                {sourceName && (
                    <span
                        title={sourceName}
                        className="bg-wallet-popover-hover text-wallet-popover-accent hidden max-w-28 min-w-0 truncate rounded px-1.5 py-0.5 text-xs font-medium sm:block"
                    >
                        {sourceName}
                    </span>
                )}
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${hidden ? 'Show' : 'Hide'} ${label}`}
                    className={cn(
                        'text-foreground/70 size-11 shrink-0 transition-colors sm:size-8',
                        hidden ? 'hover:text-primary' : 'hover:text-destructive'
                    )}
                    onClick={() => toggleAccountVisibility(account)}
                >
                    {hidden ? (
                        <IoEye aria-hidden="true" className="size-icon-md" />
                    ) : (
                        <IoEyeOff aria-hidden="true" className="size-icon-md" />
                    )}
                </Button>
            </div>
        </div>
    );
}

export interface ConnectWalletModalProps {
    open: boolean;
    onClose: () => void;
    extensions: WalletExtensionStatus[];
    connecting: boolean;
    onConnect: (extensionKey: string) => void | Promise<void>;
    accounts: ConnectedWalletAccount[];
    activeAccount: ConnectedWalletAccount | null;
    onSelectAccount: (account: WalletAccount) => void;
    toggleAccountVisibility: (account: WalletAccount) => void;
    onDisconnectAll: () => void;
    error: string | null;
    successMsg: string | null;
    onDisconnectExtension: (extensionKey: string) => void | Promise<void>;
}

export function ConnectWalletModal({
    open,
    onClose,
    extensions,
    connecting,
    onConnect,
    accounts,
    activeAccount,
    onSelectAccount,
    toggleAccountVisibility,
    onDisconnectAll,
    error,
    successMsg,
    onDisconnectExtension,
}: ConnectWalletModalProps) {
    const [connectingKey, setConnectingKey] = useState<string | null>(null);
    const [disconnectingKey, setDisconnectingKey] = useState<string | null>(null);

    const uniqueAccounts = React.useMemo(() => {
        const seen = new Set<string>();
        return sortAccountsByName(
            accounts.filter(account => {
                const key = getAccountSelectionKey(account);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            })
        );
    }, [accounts]);
    const activeAccountKey = activeAccount ? getAccountSelectionKey(activeAccount) : null;
    const otherVisibleAccounts = React.useMemo(
        () =>
            uniqueAccounts.filter(
                account =>
                    account.visible !== false &&
                    getAccountSelectionKey(account) !== activeAccountKey
            ),
        [activeAccountKey, uniqueAccounts]
    );
    const hiddenAccounts = React.useMemo(
        () =>
            uniqueAccounts.filter(
                account =>
                    account.visible === false &&
                    getAccountSelectionKey(account) !== activeAccountKey
            ),
        [activeAccountKey, uniqueAccounts]
    );
    const hasAccounts = activeAccount !== null || uniqueAccounts.length > 0;

    const recommendedExtensions = React.useMemo(
        () => extensions.filter(extension => isRecommendedExtension(extension.key)),
        [extensions]
    );
    const knownExtensions = React.useMemo(
        () =>
            extensions.filter(
                extension =>
                    !isRecommendedExtension(extension.key) && !extension.key.startsWith('unknown:')
            ),
        [extensions]
    );
    const detectedExtensions = React.useMemo(
        () => extensions.filter(extension => extension.key.startsWith('unknown:')),
        [extensions]
    );
    const hasDetectedProvider = React.useMemo(
        () => extensions.some(extension => extension.detected),
        [extensions]
    );
    const liveStatus = connectingKey
        ? `Connecting to ${extensionDisplayName(connectingKey, extensions)}`
        : disconnectingKey
          ? `Disconnecting ${extensionDisplayName(disconnectingKey, extensions)}`
          : successMsg;

    const handleConnect = async (key: string) => {
        setConnectingKey(key);
        try {
            await onConnect(key);
        } finally {
            setConnectingKey(null);
        }
    };
    const handleDisconnectExtension = async (key: string) => {
        setDisconnectingKey(key);
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        try {
            await Promise.resolve(onDisconnectExtension(key));
        } finally {
            setDisconnectingKey(null);
        }
    };

    return (
        <Dialog open={open} onOpenChange={isOpen => !isOpen && onClose()}>
            <DialogContent
                className={cn(
                    'flex max-h-[90vh] flex-col gap-0 overflow-hidden border-0 p-0 motion-reduce:transition-none sm:max-w-[560px] md:transition-[max-width] md:duration-300 md:ease-out',
                    hasAccounts && 'md:max-w-[700px] lg:max-w-[840px]'
                )}
                overlayClassName="backdrop-blur-sm"
            >
                <DialogHeader className="space-y-1 px-6 pt-6 pb-4">
                    <DialogTitle
                        className={cn('text-lg tracking-tight', MODAL_HEADING_WEIGHT_CLASS)}
                    >
                        Connect Wallet
                    </DialogTitle>
                    <DialogDescription
                        className={cn(
                            'text-xs',
                            successMsg ? 'text-primary' : 'text-muted-foreground',
                            !hasDetectedProvider && 'hidden md:block'
                        )}
                    >
                        {successMsg ||
                            'Select an extension to connect. Click again to refresh accounts.'}
                    </DialogDescription>
                    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
                        {liveStatus}
                    </div>
                </DialogHeader>

                <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-x-hidden overflow-y-auto px-6 pb-2">
                    {error && (
                        <div
                            role="alert"
                            className="bg-destructive/15 text-destructive-foreground flex items-start gap-3 rounded-md px-3 py-3 text-sm"
                        >
                            <FiAlertCircle
                                aria-hidden="true"
                                className="size-icon-sm text-destructive mt-0.5 shrink-0"
                            />
                            <span className="w-9/10 overflow-hidden text-ellipsis">{error}</span>
                        </div>
                    )}

                    <div
                        className={cn(
                            'grid min-w-0 gap-5 pt-2',
                            hasAccounts && 'md:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_340px]'
                        )}
                    >
                        {!hasDetectedProvider && (
                            <section
                                data-testid="mobile-nova-wallet"
                                className="space-y-3 md:hidden"
                            >
                                <h3
                                    className={cn(
                                        'text-muted-foreground text-xs tracking-wider uppercase',
                                        MODAL_HEADING_WEIGHT_CLASS
                                    )}
                                >
                                    Mobile wallet
                                </h3>
                                <p className="text-muted-foreground text-sm leading-relaxed">
                                    Open TAO.app in Nova Wallet to connect your account.
                                </p>
                                <Button asChild className="min-h-11 w-full">
                                    <a href={NOVA_WALLET_APP_LINK}>Open in Nova Wallet</a>
                                </Button>
                            </section>
                        )}
                        <section
                            data-testid="extension-catalogue"
                            className={cn(
                                'min-w-0 space-y-3',
                                hasAccounts && 'md:pr-5',
                                !hasDetectedProvider && 'hidden md:block'
                            )}
                        >
                            <div>
                                <h3
                                    className={cn(
                                        'mb-2 px-2 text-xs tracking-wider text-green-700 uppercase dark:text-green-400',
                                        MODAL_HEADING_WEIGHT_CLASS
                                    )}
                                >
                                    Recommended
                                </h3>
                                <div className="space-y-2">
                                    {recommendedExtensions.map(extension => (
                                        <WalletRow
                                            key={extension.key}
                                            extension={extension}
                                            connecting={connecting}
                                            connectingKey={connectingKey}
                                            disconnectingKey={disconnectingKey}
                                            onConnect={handleConnect}
                                            onDisconnect={handleDisconnectExtension}
                                            primary
                                        />
                                    ))}
                                </div>
                            </div>
                            <Accordion type="single" collapsible>
                                <AccordionItem value="known-wallets" className="border-b-0">
                                    <AccordionTrigger
                                        className={cn(
                                            'text-muted-foreground hover:bg-muted/40 min-h-11 rounded-md px-2 py-2 text-xs tracking-wider uppercase sm:min-h-0',
                                            MODAL_HEADING_WEIGHT_CLASS
                                        )}
                                    >
                                        <span>Known Wallets</span>
                                    </AccordionTrigger>
                                    <AccordionContent>
                                        <div className="space-y-2">
                                            {knownExtensions.map(extension => (
                                                <WalletRow
                                                    key={extension.key}
                                                    extension={extension}
                                                    connecting={connecting}
                                                    connectingKey={connectingKey}
                                                    disconnectingKey={disconnectingKey}
                                                    onConnect={handleConnect}
                                                    onDisconnect={handleDisconnectExtension}
                                                    showDescription={false}
                                                />
                                            ))}
                                        </div>
                                    </AccordionContent>
                                </AccordionItem>
                            </Accordion>
                            {detectedExtensions.length > 0 && (
                                <Accordion
                                    type="single"
                                    collapsible
                                    defaultValue="detected-wallets"
                                >
                                    <AccordionItem value="detected-wallets" className="border-b-0">
                                        <AccordionTrigger
                                            className={cn(
                                                'text-muted-foreground hover:bg-muted/40 min-h-11 rounded-md px-2 py-2 text-xs tracking-wider uppercase sm:min-h-0',
                                                MODAL_HEADING_WEIGHT_CLASS
                                            )}
                                        >
                                            <span>Detected Wallets</span>
                                        </AccordionTrigger>
                                        <AccordionContent>
                                            <div className="space-y-2">
                                                {detectedExtensions.map(extension => (
                                                    <WalletRow
                                                        key={extension.key}
                                                        extension={extension}
                                                        connecting={connecting}
                                                        connectingKey={connectingKey}
                                                        disconnectingKey={disconnectingKey}
                                                        onConnect={handleConnect}
                                                        onDisconnect={handleDisconnectExtension}
                                                    />
                                                ))}
                                            </div>
                                        </AccordionContent>
                                    </AccordionItem>
                                </Accordion>
                            )}
                        </section>

                        {hasAccounts && (
                            <section
                                aria-label="Accounts"
                                className="md:motion-safe:animate-in md:motion-safe:fade-in-0 md:motion-safe:slide-in-from-right-2 min-w-0 space-y-3 md:motion-safe:duration-300"
                            >
                                {activeAccount && (
                                    <div>
                                        <h3
                                            className={cn(
                                                'text-muted-foreground mb-2 px-2 text-xs tracking-wider uppercase',
                                                MODAL_HEADING_WEIGHT_CLASS
                                            )}
                                        >
                                            Active Account
                                        </h3>
                                        <AccountRow
                                            account={activeAccount}
                                            active
                                            selectable={activeAccount.visible !== false}
                                            extensions={extensions}
                                            onSelectAccount={onSelectAccount}
                                            toggleAccountVisibility={toggleAccountVisibility}
                                        />
                                    </div>
                                )}
                                {otherVisibleAccounts.length > 0 && (
                                    <Accordion type="single" collapsible>
                                        <AccordionItem
                                            value="other-accounts"
                                            className="border-b-0"
                                        >
                                            <AccordionTrigger
                                                className={cn(
                                                    'text-muted-foreground hover:bg-muted/40 min-h-11 rounded-md px-2 py-2 text-xs tracking-wider uppercase sm:min-h-0',
                                                    MODAL_HEADING_WEIGHT_CLASS
                                                )}
                                            >
                                                <span>
                                                    Other Accounts ({otherVisibleAccounts.length})
                                                </span>
                                            </AccordionTrigger>
                                            <AccordionContent>
                                                <div className="space-y-1">
                                                    {otherVisibleAccounts.map(account => (
                                                        <AccountRow
                                                            key={getAccountSelectionKey(account)}
                                                            account={account}
                                                            active={false}
                                                            selectable
                                                            extensions={extensions}
                                                            onSelectAccount={onSelectAccount}
                                                            toggleAccountVisibility={
                                                                toggleAccountVisibility
                                                            }
                                                        />
                                                    ))}
                                                </div>
                                            </AccordionContent>
                                        </AccordionItem>
                                    </Accordion>
                                )}
                                {hiddenAccounts.length > 0 && (
                                    <Accordion type="single" collapsible>
                                        <AccordionItem
                                            value="hidden-accounts"
                                            className="border-b-0"
                                        >
                                            <AccordionTrigger
                                                className={cn(
                                                    'text-muted-foreground hover:bg-muted/40 min-h-11 rounded-md px-2 py-2 text-xs tracking-wider uppercase sm:min-h-0',
                                                    MODAL_HEADING_WEIGHT_CLASS
                                                )}
                                            >
                                                <span>
                                                    Hidden Accounts ({hiddenAccounts.length})
                                                </span>
                                            </AccordionTrigger>
                                            <AccordionContent>
                                                <div className="space-y-1">
                                                    {hiddenAccounts.map(account => (
                                                        <AccountRow
                                                            key={getAccountSelectionKey(account)}
                                                            account={account}
                                                            active={false}
                                                            selectable={false}
                                                            extensions={extensions}
                                                            onSelectAccount={onSelectAccount}
                                                            toggleAccountVisibility={
                                                                toggleAccountVisibility
                                                            }
                                                        />
                                                    ))}
                                                </div>
                                            </AccordionContent>
                                        </AccordionItem>
                                    </Accordion>
                                )}
                            </section>
                        )}
                    </div>
                </div>

                <DialogFooter className="bg-muted/30 flex-col gap-3 px-6 py-4 sm:flex-row sm:items-start sm:justify-between">
                    <details className="min-w-0 text-sm sm:flex-1">
                        <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex min-h-11 cursor-pointer items-center rounded-md text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] sm:min-h-9">
                            Help — wallet not showing accounts?
                        </summary>
                        <div className="text-muted-foreground mt-1 max-w-xl space-y-2 pb-2 text-sm leading-relaxed">
                            <p>
                                Extensions only share accounts you have explicitly authorized. If
                                you don&apos;t see your account:
                            </p>
                            <ul className="list-disc space-y-1 pl-4">
                                <li>
                                    Open the extension → manage website access → allow this site.
                                </li>
                                <li>
                                    To fully reset: remove the site from your wallet&apos;s allowed
                                    list, then connect again.
                                </li>
                                <li>
                                    If clicking Connect does nothing or shows an error, try
                                    refreshing the page. Some extensions lose their internal
                                    connection after being idle for a while.
                                </li>
                            </ul>
                        </div>
                    </details>
                    <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto sm:flex-nowrap">
                        {uniqueAccounts.length > 1 && (
                            <Button
                                variant="ghost"
                                className="h-11 gap-1 border-0 px-4 text-sm text-red-400 transition-colors hover:bg-red-500/10 hover:text-red-300 sm:h-9"
                                onClick={onDisconnectAll}
                            >
                                <FiX aria-hidden="true" className="h-4 w-4" />
                                Disconnect All
                            </Button>
                        )}
                        {uniqueAccounts.length > 0 && (
                            <Button
                                variant="ghost"
                                className="ml-auto h-11 px-4 text-sm"
                                onClick={onClose}
                            >
                                Done
                            </Button>
                        )}
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
