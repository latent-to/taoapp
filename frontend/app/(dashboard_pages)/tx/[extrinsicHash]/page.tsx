import { notFound, redirect } from 'next/navigation';
import { ExtrinsicOverview } from '@/components/extrinsics/ExtrinsicOverview';
import { parseExtrinsicParam } from '@/lib/extrinsic-params';
import { U16MAX } from '@/lib/constants';
import { getExtrinsicMetadata } from '@/lib/extrinsic-preview';
import { notFoundMetadata } from '@/lib/site-metadata';

interface TxPageProps {
    params: Promise<{
        extrinsicHash: string;
    }>;
}

export default async function TxPage({ params }: TxPageProps) {
    const { extrinsicHash } = await params;
    const parsed = parseExtrinsicParam(extrinsicHash);

    if (!parsed) {
        notFound();
    }

    // The "{block}-{index}" form has a canonical page under /blocks — this
    // route only renders tx-hash lookups, which need the chain fallback
    if (parsed.kind === 'blockExtrinsic') {
        // Index U16MAX is the sentinel for events emitted by the block itself
        // (emissions, scheduled tasks) — no such extrinsic exists
        if (parsed.extrinsicIndex === U16MAX) {
            redirect(`/blocks/${parsed.blockNumber}/events`);
        }
        redirect(`/blocks/${parsed.blockNumber}/extrinsics/${parsed.extrinsicIndex}`);
    }

    return <ExtrinsicOverview extrinsicHash={parsed.extrinsicHash} />;
}

// Generate metadata for the page
export async function generateMetadata({ params }: TxPageProps) {
    const { extrinsicHash } = await params;
    const parsed = parseExtrinsicParam(extrinsicHash);

    if (!parsed || parsed.kind === 'blockExtrinsic') {
        return notFoundMetadata('Transaction Not Found');
    }

    return getExtrinsicMetadata('tx', parsed.extrinsicHash);
}
