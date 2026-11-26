'use client';

import { FiAlertTriangle, FiCheckCircle, FiImage, FiLoader } from 'react-icons/fi';
import { useSubnetLogoHealth } from '@/hooks/use-subnet-logo-health';
import { cn } from '@/lib/utils';

interface LogoHealthBadgeProps {
    logoUrl: string | null | undefined;
    /** Compact icon-only rendering for the subnet header. */
    compact?: boolean;
    /** Render nothing while checking or when the logo loads; only problems show. */
    hideWhenOk?: boolean;
    className?: string;
}

/**
 * Live verdict on a subnet identity's logo URL: unset, not a usable URL,
 * loads, or does not load. Shown to owners in the identity tool and in the
 * subnet header so a broken logo is noticed by the person who can fix it.
 */
export function LogoHealthBadge({
    logoUrl,
    compact = false,
    hideWhenOk = false,
    className,
}: LogoHealthBadgeProps) {
    const health = useSubnetLogoHealth(logoUrl);
    if (hideWhenOk && (health.status === 'ok' || health.status === 'checking')) return null;

    const view = (() => {
        switch (health.status) {
            case 'unset':
                return {
                    icon: <FiImage className="h-3.5 w-3.5" />,
                    text: 'No logo set',
                    tone: 'text-amber-500 border-amber-500/40 bg-amber-500/10',
                };
            case 'checking':
                return {
                    icon: <FiLoader className="h-3.5 w-3.5 animate-spin" />,
                    text: 'Checking logo…',
                    tone: 'text-muted-foreground border-border',
                };
            case 'ok':
                return {
                    icon: <FiCheckCircle className="h-3.5 w-3.5" />,
                    text: 'Logo loads',
                    tone: 'text-emerald-500 border-emerald-500/40 bg-emerald-500/10',
                };
            case 'invalid':
                return {
                    icon: <FiAlertTriangle className="h-3.5 w-3.5" />,
                    text: 'Logo URL is not usable (https image URL required)',
                    tone: 'text-red-500 border-red-500/40 bg-red-500/10',
                };
            case 'broken':
                return {
                    icon: <FiAlertTriangle className="h-3.5 w-3.5" />,
                    text: 'Logo does not load',
                    tone: 'text-red-500 border-red-500/40 bg-red-500/10',
                };
        }
    })();

    return (
        <span
            className={cn(
                'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium',
                view.tone,
                className
            )}
            title={health.status === 'unset' ? view.text : `${view.text}: ${health.url}`}
            role="status"
        >
            {view.icon}
            {!compact && <span>{view.text}</span>}
        </span>
    );
}
