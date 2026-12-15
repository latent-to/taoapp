'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { FiArrowLeft } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { formatAddress } from '@/lib/wallet-utils';

interface AdminToolFrameProps {
    title: string;
    description: string;
    children: ReactNode;
}

/**
 * Chrome shared by every Subnet Admin page: a prominent way back to the
 * index, and a single status strip for the wallet and chain connection. The
 * tools themselves no longer carry their own "connect a wallet" prompts.
 */
export function AdminToolFrame({ title, description, children }: AdminToolFrameProps) {
    return (
        <div className="flex w-full flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <Button asChild variant="outline" size="sm">
                    <Link href="/subnet-admin">
                        <FiArrowLeft className="size-icon-md mr-1.5" />
                        Subnet Admin
                    </Link>
                </Button>
                <ConnectionStrip />
            </div>
            <div>
                <h2 className="text-xl font-bold">{title}</h2>
                <p className="max-w-reading text-muted-foreground text-sm">{description}</p>
            </div>
            {children}
        </div>
    );
}

/** Wallet + chain status in one place. */
export function ConnectionStrip() {
    const { isConnected, selectedAccount, openModal } = useWallet();
    const { isConnected: apiConnected } = useSubtensorApi();

    return (
        <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5">
                <span
                    className={`h-2 w-2 rounded-full ${apiConnected ? 'bg-emerald-500' : 'bg-amber-500'}`}
                    aria-hidden
                />
                <span className="text-muted-foreground">
                    {apiConnected ? 'Chain connected' : 'Connecting to chain…'}
                </span>
            </span>
            {isConnected && selectedAccount ? (
                <button
                    type="button"
                    onClick={openModal}
                    className="bg-surface hover:bg-interactive-hover inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono transition-colors"
                    title="Switch account"
                >
                    <span className="bg-up h-2 w-2 rounded-full" aria-hidden />
                    {selectedAccount.name || formatAddress(selectedAccount.address)}
                </button>
            ) : (
                <Button type="button" size="sm" onClick={openModal}>
                    Connect wallet
                </Button>
            )}
        </div>
    );
}
