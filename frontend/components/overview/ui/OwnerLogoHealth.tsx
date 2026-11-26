'use client';

import { LogoHealthBadge } from '@/components/tools/LogoHealthBadge';
import { useSubnetLogoUrl } from '@/hooks/use-subnet-logo-url';

/**
 * Header badge for the connected owner: shows only when the on-chain logo is
 * missing or does not load, so a healthy logo adds no clutter.
 */
export function OwnerLogoHealth({ netuid }: { netuid: number }) {
    const logoUrl = useSubnetLogoUrl(netuid);
    if (logoUrl === undefined) return null;
    return <LogoHealthBadge logoUrl={logoUrl} compact hideWhenOk />;
}
