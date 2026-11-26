'use client';

import Link from 'next/link';
import { FiEdit3 } from 'react-icons/fi';
import { useWallet } from '@/context/wallet-context';

/**
 * Where an About page's content came from. `preview` is the identity tool's
 * live draft: not published, so no footer is rendered at all (an Edit button
 * there would only link back to the tool the user is already in).
 */
export type AboutSource = 'chain' | 'curated' | 'none' | 'preview';

interface OwnerEditFooterProps {
    netuid: number;
    ownerColdkey?: string | null;
    /**
     * Where the page above came from: the owner's on-chain payload, the
     * curated database row, or nothing yet. The copy must not claim an
     * on-chain source for a curated row.
     */
    source: AboutSource;
}

/**
 * Footer of the About tab. Owners get a direct Edit button into the identity
 * tool; everyone else sees a short note that the content is owner-managed.
 * Replaces the old "contact us on Discord" call to action now that owners can
 * publish this content themselves.
 */
export function OwnerEditFooter({ netuid, ownerColdkey, source }: OwnerEditFooterProps) {
    const { selectedAccount } = useWallet();
    const isOwner = Boolean(
        selectedAccount && ownerColdkey && selectedAccount.address === ownerColdkey
    );
    const href = `/subnet-admin/identity?netuid=${netuid}`;
    const empty = source === 'none';
    if (source === 'preview') return null;

    const message = isOwner
        ? source === 'chain'
            ? 'You own this subnet. This page is rendered from its on-chain identity.'
            : source === 'curated'
              ? 'You own this subnet. This page is curated by tao.app; publish your own version from the subnet identity tool and it takes over.'
              : 'You own this subnet. Publish its About page and links from the subnet identity tool.'
        : source === 'chain'
          ? 'This page is published by the subnet owner through the on-chain identity.'
          : source === 'curated'
            ? 'This page is curated by tao.app. The subnet owner can replace it through the on-chain identity.'
            : 'The subnet owner can publish this page through the on-chain identity.';

    return (
        <div className="mt-8 border-t pt-6 pb-6">
            <div className="flex flex-col items-center gap-3 text-center">
                <p className="text-muted-foreground text-sm">{message}</p>
                {isOwner ? (
                    <Link
                        href={href}
                        className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex items-center justify-center rounded-md px-4 py-2 text-sm font-medium transition-colors sm:px-6 sm:py-3 sm:text-base"
                    >
                        <FiEdit3 className="mr-2 h-4 w-4" />
                        {empty
                            ? 'Create About page'
                            : source === 'curated'
                              ? 'Publish your own'
                              : 'Edit'}
                    </Link>
                ) : (
                    <Link
                        href={href}
                        className="border-primary/50 text-primary hover:bg-primary hover:text-primary-foreground inline-flex items-center justify-center rounded-md border px-4 py-2 text-sm font-medium transition-colors sm:px-6 sm:py-3 sm:text-base"
                    >
                        <FiEdit3 className="mr-2 h-4 w-4" />
                        Subnet owner? {empty ? 'Create it here' : 'Edit it here'}
                    </Link>
                )}
            </div>
        </div>
    );
}
