'use client';

import Link from 'next/link';
import { CopyButton } from '@/components/CopyButton';
import { AddressAvatar } from '@/components/ui/address-avatar';
import {
    describeLabelKind,
    labelKindClassName,
    useAddressLabel,
} from '@/components/ui/address-name-tag';
import type { AddressLabel } from '@/lib/address-labels';
import { cn } from '@/lib/utils';

export interface AddressDisplayProps {
    address: string;
    /**
     * Link target. Defaults to the portfolio page, or the validator page when
     * `variant` is 'hotkey'. `null` renders plain text.
     */
    href?: string | null;
    variant?: 'coldkey' | 'hotkey';
    /** Characters kept at the head and tail of an unlabelled address. */
    head?: number;
    tail?: number;
    /** Avatar size in pixels; `false` hides it. */
    avatar?: number | false;
    copy?: boolean;
    /**
     * 'replace' (default) shows the label instead of the shortened address;
     * 'inline' shows the tag beside the shortened address; 'none' never
     * shows a label.
     */
    tag?: 'replace' | 'inline' | 'none';
    /** A label the caller already resolved (skips the lookup when given). */
    label?: AddressLabel | null;
    className?: string;
    textClassName?: string;
}

export function shortenAddress(address: string, head = 6, tail = 4): string {
    if (!address) return '';
    if (address.length <= head + tail + 3) return address;
    return `${address.slice(0, head)}...${tail > 0 ? address.slice(-tail) : ''}`;
}

/**
 * One address cell: avatar + label-or-shortened-address + optional copy button.
 * The label comes from GET /address/labels (curated exchanges, subnet owners,
 * on-chain identities); the full address stays in the title and on the clipboard.
 */
export function AddressDisplay({
    address,
    href,
    variant = 'coldkey',
    head = 6,
    tail = 4,
    avatar = 16,
    copy = false,
    tag = 'replace',
    label: givenLabel,
    className,
    textClassName,
}: AddressDisplayProps) {
    const lookup = useAddressLabel(givenLabel === undefined && tag !== 'none' ? address : '');
    const label =
        tag === 'none' ? null : givenLabel === undefined ? (lookup.data ?? null) : givenLabel;
    // A self-declared coldkey identity never stands in for the address: anyone
    // can set one, so "Binance" as plain text would read as a verified label.
    // It shows as the grey pill beside the address instead. Validator identity
    // names already replace hotkeys site-wide, so they keep that behaviour.
    const mode = tag === 'replace' && label?.kind === 'identity' ? 'inline' : tag;
    const target =
        href === undefined
            ? variant === 'hotkey'
                ? `/validator/${address}`
                : `/portfolio/${address}`
            : href;
    const short = shortenAddress(address, head, tail);
    const title = label ? `${label.label} · ${describeLabelKind(label)} · ${address}` : address;

    const body = (
        <>
            {avatar !== false && <AddressAvatar address={address} label={label} size={avatar} />}
            {label && mode === 'replace' ? (
                <span className={cn('max-w-48 truncate font-sans font-medium', textClassName)}>
                    {label.label}
                </span>
            ) : (
                <>
                    {label && mode === 'inline' && (
                        <span
                            className={cn(
                                'max-w-48 truncate rounded px-1.5 py-0.5 font-sans text-xs font-medium',
                                labelKindClassName(label)
                            )}
                        >
                            {label.label}
                        </span>
                    )}
                    <span className={cn('font-mono', textClassName)}>{short}</span>
                </>
            )}
        </>
    );

    const inner = target ? (
        <Link
            href={target}
            title={title}
            className="text-foreground decoration-muted-foreground inline-flex items-center gap-1 underline decoration-dotted underline-offset-2 hover:decoration-solid"
        >
            {body}
        </Link>
    ) : (
        <span title={title} className="inline-flex min-w-0 items-center gap-1.5">
            {body}
        </span>
    );

    return (
        <span className={cn('inline-flex min-w-0 items-center', className)}>
            {inner}
            {copy && <CopyButton value={address} />}
        </span>
    );
}
