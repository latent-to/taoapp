import { BlockOverview } from '@/components/block/BlockOverview';
import { notFound } from 'next/navigation';
import { parseIntegerParam } from '@/lib/extrinsic-params';
import { blockMetadata } from '@/lib/block-metadata';

// Block page with the System Events tab selected. A #event-{event_idx} hash
// scrolls to and highlights that event once the tab's content has loaded.

interface BlockEventsTabPageProps {
    params: Promise<{
        number: string;
    }>;
}

export async function generateMetadata({ params }: BlockEventsTabPageProps) {
    const { number } = await params;
    return blockMetadata(number, 'events');
}

export default async function BlockEventsTabPage(props: BlockEventsTabPageProps) {
    const { number } = await props.params;
    const blockNumber = parseIntegerParam(number);
    if (blockNumber === null) notFound();

    return <BlockOverview blockNumber={blockNumber} initialTab="events" />;
}
