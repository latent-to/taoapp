'use client';

import { useQuery } from '@tanstack/react-query';
import { fetchAddressLabel, SS58_ADDRESS_PATTERN, type AddressLabel } from '@/lib/address-labels';
import { cn } from '@/lib/utils';

export function useAddressLabel(address: string) {
    return useQuery<AddressLabel | null>({
        queryKey: ['address-label', address],
        queryFn: () => fetchAddressLabel(address),
        enabled: SS58_ADDRESS_PATTERN.test(address),
        staleTime: 5 * 60 * 1000,
        retry: 1,
    });
}

/** What the tag's colour means, for the hover title. */
export function describeLabelKind(label: AddressLabel): string {
    switch (label.kind) {
        case 'exchange':
            return 'Exchange';
        case 'bridge':
            return 'Bridge';
        case 'system':
            return 'Protocol account';
        case 'subnet_owner':
            return label.netuid >= 0 ? `Subnet ${label.netuid} owner` : 'Subnet owner';
        case 'identity':
            return 'On-chain identity (set by the account)';
        case 'validator':
            return 'Validator identity (set by the account)';
        default:
            return label.source === 'curated' ? 'Verified label' : 'Label';
    }
}

/** Tag colours: curated violet, subnet owner amber, self-declared identity zinc. */
export function labelKindClassName(label: AddressLabel): string {
    switch (label.kind) {
        case 'subnet_owner':
            return 'bg-amber-500/10 text-amber-400';
        case 'identity':
        case 'validator':
            return 'bg-zinc-500/15 text-zinc-300';
        default:
            return 'bg-violet-500/10 text-violet-400';
    }
}

export function AddressNameTag({ address, className }: { address: string; className?: string }) {
    const { data: label } = useAddressLabel(address);
    if (!label) return null;
    return (
        <span
            title={`${label.label} · ${describeLabelKind(label)} · ${address}`}
            className={cn(
                'inline-block max-w-48 truncate rounded px-1.5 py-0.5 align-middle text-xs font-medium',
                labelKindClassName(label),
                className
            )}
        >
            {label.label}
        </span>
    );
}
