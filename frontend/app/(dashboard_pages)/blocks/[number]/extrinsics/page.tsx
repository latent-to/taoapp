import { BlockOverview } from '@/components/block/BlockOverview';
import { notFound } from 'next/navigation';
import { parseIntegerParam } from '@/lib/extrinsic-params';
import { blockMetadata } from '@/lib/block-metadata';

// Alias of /blocks/{number} — the Extrinsics tab is the default there too

interface BlockExtrinsicsPageProps {
    params: Promise<{
        number: string;
    }>;
}

export async function generateMetadata({ params }: BlockExtrinsicsPageProps) {
    const { number } = await params;
    return blockMetadata(number, 'extrinsics');
}

export default async function BlockExtrinsicsPage(props: BlockExtrinsicsPageProps) {
    const { number } = await props.params;
    const blockNumber = parseIntegerParam(number);
    if (blockNumber === null) notFound();

    return <BlockOverview blockNumber={blockNumber} initialTab="extrinsics" />;
}
