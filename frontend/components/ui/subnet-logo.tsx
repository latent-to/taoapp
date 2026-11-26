import { useState, useEffect, type ReactNode } from 'react';
import { useSubnetIdentities } from '@/hooks/use-subnet-identities';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useScreenerSubnetLogo, useScreenerSubnetName } from '@/context/subnet-context';
import { getCuratedSubnetLogo } from '@/lib/curated-subnet-logos';
import { logoImageSrc, logoLoadState, normalizeLogoUrl, recordLogoError } from '@/lib/logo-src';
import { cn } from '@/lib/utils';

interface SubnetLogoProps {
    netuid: number;
    size?: 'sm' | 'md' | 'lg';
    className?: string;
    fallback?: ReactNode;
}

const sizeClasses = {
    sm: 'w-4 h-4',
    md: 'w-6 h-6',
    lg: 'w-8 h-8',
};

const ROOT_NETUID = 0;
const ROOT_LOGO_PATH = '/subnet-logos/root.png';

interface ResolvedIdentity {
    name: string | null;
    logoUrl: string | null;
}

const UNRESOLVED_IDENTITY: ResolvedIdentity = { name: null, logoUrl: null };

/**
 * Subnet logo resolved from the current occupant's identity, never from netuid.
 * A deregistered subnet's SubnetIdentityV3 is cleared, so anything keyed by
 * netuid would brand the next occupant with the previous one's logo.
 *
 * Curated assets can paint immediately from the SSR screener name; on-chain
 * logoUrl still takes over once identity fetch lands.
 */
export function SubnetLogo({ netuid, size = 'sm', className, fallback }: SubnetLogoProps) {
    const { api } = useSubtensorApi();
    const { getIdentity, getCachedIdentity } = useSubnetIdentities();
    const screenerName = useScreenerSubnetName(netuid);
    const screenerLogo = useScreenerSubnetLogo(netuid);
    const isRoot = netuid === ROOT_NETUID;
    const cachedIdentity = isRoot ? null : getCachedIdentity(netuid);
    const [identity, setIdentity] = useState<ResolvedIdentity>(() =>
        isRoot ? UNRESOLVED_IDENTITY : resolveIdentity(cachedIdentity)
    );
    const [identityReady, setIdentityReady] = useState(() => isRoot || cachedIdentity != null);
    const [failedSources, setFailedSources] = useState<string[]>([]);
    // Sources whose optimizer request failed; they are retried straight from the host.
    const [directSources, setDirectSources] = useState<string[]>([]);

    useEffect(() => {
        let cancelled = false;
        setFailedSources([]);
        setDirectSources([]);

        if (netuid === ROOT_NETUID) {
            setIdentity(UNRESOLVED_IDENTITY);
            setIdentityReady(true);
            return;
        }

        const cached = getCachedIdentity(netuid);
        setIdentity(resolveIdentity(cached));
        setIdentityReady(cached != null);

        if (!api) return;

        getIdentity(api, netuid).then(fetched => {
            if (cancelled) return;
            if (fetched === undefined) return; // fetch failed: keep screener-name paint
            setIdentity(resolveIdentity(fetched));
            setIdentityReady(true);
        });

        return () => {
            cancelled = true;
        };
    }, [api, netuid, getIdentity, getCachedIdentity]);

    const curatedName = identity.name ?? (identityReady ? null : screenerName);
    // Until the chain identity lands, the screener's logo_url lets the image
    // start loading right away; the identity takes over (and may drop it)
    // once it resolves.
    const logoUrl = identity.logoUrl ?? (identityReady ? null : normalizeLogoUrl(screenerLogo));
    const candidates = isRoot ? [ROOT_LOGO_PATH] : [logoUrl, getCuratedSubnetLogo(curatedName)];
    const logoPath = candidates.find(
        src => src && !failedSources.includes(src) && logoLoadState(src) !== 'failed'
    );

    if (logoPath) {
        const loadDirect = directSources.includes(logoPath) || logoLoadState(logoPath) === 'direct';
        const imgSrc = loadDirect ? logoPath : logoImageSrc(logoPath);
        return (
            <div
                className={cn(
                    sizeClasses[size],
                    'relative overflow-hidden rounded-full',
                    className
                )}
            >
                <img
                    src={imgSrc}
                    alt={`Subnet ${netuid} logo`}
                    className="h-full w-full object-cover"
                    loading="lazy"
                    decoding="async"
                    onError={() => {
                        const wasProxied = imgSrc !== logoPath;
                        recordLogoError(logoPath, wasProxied);
                        if (wasProxied) setDirectSources(previous => [...previous, logoPath]);
                        else setFailedSources(previous => [...previous, logoPath]);
                    }}
                    key={`${netuid}-${logoPath}`}
                />
            </div>
        );
    }

    if (fallback) return <>{fallback}</>;

    return (
        <div
            className={cn(
                sizeClasses[size],
                'relative overflow-hidden rounded-full',
                'border-muted-foreground/30 bg-muted/40 border',
                className
            )}
            aria-hidden
        />
    );
}

function resolveIdentity(identity?: { subnetName?: string; logoUrl?: string } | null) {
    return {
        name: identity?.subnetName?.trim() || null,
        logoUrl: normalizeLogoUrl(identity?.logoUrl),
    };
}
