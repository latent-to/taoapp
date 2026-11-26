import { notFound, redirect } from 'next/navigation';
import { ExtrinsicOverview } from '@/components/extrinsics/ExtrinsicOverview';
import { U16MAX } from '@/lib/constants';
import { parseIntegerParam } from '@/lib/extrinsic-params';
import { getExtrinsicMetadata } from '@/lib/extrinsic-preview';
import { notFoundMetadata } from '@/lib/site-metadata';

// Extrinsic detail addressed by position within its block. A
// #event-{event_idx} hash scrolls to and highlights that event in the
// extrinsic's events section.

interface BlockExtrinsicPageProps {
    params: Promise<{
        number: string;
        ex_id: string;
    }>;
}

function parseParams(number: string, exId: string) {
    const blockNumber = parseIntegerParam(number);
    const extrinsicIndex = parseIntegerParam(exId);
    if (blockNumber === null || extrinsicIndex === null) {
        return null;
    }
    return { blockNumber, extrinsicIndex };
}

export async function generateMetadata({ params }: BlockExtrinsicPageProps) {
    const { number, ex_id } = await params;
    const parsed = parseParams(number, ex_id);

    if (!parsed) {
        return notFoundMetadata('Extrinsic Not Found');
    }

    return getExtrinsicMetadata('extrinsics', `${parsed.blockNumber}-${parsed.extrinsicIndex}`);
}

export default async function BlockExtrinsicPage(props: BlockExtrinsicPageProps) {
    const { number, ex_id } = await props.params;
    const parsed = parseParams(number, ex_id);

    if (!parsed) {
        notFound();
    }

    // Index U16MAX is the sentinel for events emitted by the block itself —
    // no such extrinsic exists, so show the block's system events instead
    if (parsed.extrinsicIndex === U16MAX) {
        redirect(`/blocks/${parsed.blockNumber}/events`);
    }

    return (
        <ExtrinsicOverview
            blockAndExtrinsic={{
                blockNumber: parsed.blockNumber,
                extrinsicIndex: parsed.extrinsicIndex,
            }}
        />
    );
}
