import Link from 'next/link';
import { U16MAX } from '@/lib/constants';

// Events emitted by the chain itself during block initialization/finalization
// (emission payouts, scheduled tasks, basket deposits) are stored with the
// sentinel extrinsic index U16MAX (65535). No extrinsic exists at that index,
// so rows carrying the sentinel are labeled "system" and link to the block's
// system events page instead of an extrinsic page.

const SYSTEM_TITLE = 'Emitted by the chain during block execution — no extrinsic exists';

interface ExtrinsicLinkProps {
    block: number | string | undefined | null;
    extrinsicIdx: number | string | undefined | null;
    className?: string;
}

export function ExtrinsicLink({ block, extrinsicIdx, className }: ExtrinsicLinkProps) {
    if (Number(extrinsicIdx) === U16MAX) {
        return (
            <Link href={`/blocks/${block}/events`} className={className} title={SYSTEM_TITLE}>
                {block}-system
            </Link>
        );
    }

    return (
        <Link href={`/blocks/${block}/extrinsics/${extrinsicIdx}`} className={className}>
            {block}-{String(extrinsicIdx).padStart(4, '0')}
        </Link>
    );
}

// Variant for call sites that already hold a combined "{block}-{index}" id
// (or a tx hash). Hash ids go to the /tx route, which resolves them on chain.
export function ExtrinsicIdLink({ id, className }: { id: string; className?: string }) {
    const match = /^(\d+)-(\d+)$/.exec(id);

    if (match && Number(match[2]) === U16MAX) {
        return (
            <Link href={`/blocks/${match[1]}/events`} className={className} title={SYSTEM_TITLE}>
                {match[1]}-system
            </Link>
        );
    }

    if (match) {
        return (
            <Link href={`/blocks/${match[1]}/extrinsics/${match[2]}`} className={className}>
                {id}
            </Link>
        );
    }

    return (
        <Link href={`/tx/${id}`} className={className}>
            {id}
        </Link>
    );
}
