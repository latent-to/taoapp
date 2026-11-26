'use client';

import { Identicon } from '@polkadot/react-identicon';
import { OtherLogo } from '@/components/ui/other-logo';
import { ValidatorLogo } from '@/components/ui/validator-logo';
import type { AddressLabel } from '@/lib/address-labels';

interface AddressAvatarProps {
    address: string;
    /** The resolved label, when the caller has one; null/undefined shows the identicon. */
    label?: AddressLabel | null;
    size?: number;
    className?: string;
}

/**
 * The picture for an address: a bundled logo for curated labels (`slug`), the
 * on-chain identity image when one is set, else the identicon.
 */
export function AddressAvatar({ address, label, size = 16, className }: AddressAvatarProps) {
    if (label?.slug) {
        return (
            <OtherLogo
                value={label.slug}
                className={className}
                style={{ width: size, height: size, flexShrink: 0 }}
            />
        );
    }
    if (label?.image) {
        return (
            <ValidatorLogo
                hotkey={address}
                logoUrl={label.image}
                size={size}
                className={className}
            />
        );
    }
    return <Identicon value={address} size={size} className={className} />;
}
