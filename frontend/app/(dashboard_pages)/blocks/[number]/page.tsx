import { BlockOverview } from '@/components/block/BlockOverview';
import { notFound } from 'next/navigation';
import { parseIntegerParam } from '@/lib/extrinsic-params';
import { blockMetadata } from '@/lib/block-metadata';

interface BlockPageProps {
    params: Promise<{
        number: string;
    }>;
}

export async function generateMetadata({ params }: BlockPageProps) {
    const { number } = await params;
    return blockMetadata(number);
}

export default async function BlocksNumberPage(props: BlockPageProps) {
    const { number } = await props.params;

    if (number.startsWith('0x')) {
        return <BlockOverview blockHash={number} />;
    }

    const blockNumber = parseIntegerParam(number);
    if (blockNumber === null) notFound();

    return <BlockOverview blockNumber={blockNumber} />;
}
