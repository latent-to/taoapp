'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';

import type { WalletContextType, WalletAccount, ProxyOptions, Web3Account } from '@/types/wallet';

import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { formatAddress } from '@/lib/wallet-utils';

const isBrowser = typeof window !== 'undefined';

// --- New Account Selector Modal Component ---
interface AccountSelectorModalProps {
    isOpen: boolean;
    accounts: WalletAccount[];
    onSelectAccount: (account: WalletAccount) => void;
    onClose: () => void; // Function to close the modal
}

export function AccountSelectorModal({
    isOpen,
    accounts,
    onSelectAccount: onSelectAccountProp,
    onClose,
}: AccountSelectorModalProps) {
    if (!isBrowser) return null; // Don't render on server

    const onSelectAccount = (account: WalletAccount) => {
        onSelectAccountProp(account);
        onClose();
    };

    return (
        <Dialog open={isOpen} onOpenChange={(open: boolean) => !open && onClose()}>
            <DialogContent className="sm:max-w-[425px]">
                <DialogHeader>
                    <DialogTitle>Select Account</DialogTitle>
                    <DialogDescription>
                        Choose which account you'd like to use. If your account is missing, check
                        your wallet extension for pending connection requests.
                        <br />
                        To add a proxy account, click the "Add Proxy Account" button in the wallet
                        settings.
                    </DialogDescription>
                </DialogHeader>
                <div className="grid max-h-[60vh] gap-4 overflow-y-auto py-4">
                    {accounts.map(account => (
                        <Button
                            key={
                                account.address +
                                account.proxy?.forceProxyType +
                                account.proxy?.delay +
                                account.signer.address
                            }
                            variant="outline"
                            className="h-auto w-full justify-start px-3 py-2"
                            onClick={() => onSelectAccount(account)}
                        >
                            <div className="flex flex-col items-start">
                                <span className="text-sm font-medium">
                                    {account.name || 'Unnamed Account'}
                                </span>
                                <span className="text-muted-foreground font-mono text-xs">
                                    {formatAddress(account.address)}
                                </span>
                                {account.proxy && (
                                    <span className="text-muted-foreground text-xxs proxy-address font-mono">
                                        {formatAddress(account.signer.address)}
                                    </span>
                                )}
                            </div>
                        </Button>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}
