import { BlockOverview } from '@/components/block/BlockOverview';
import { notFound } from 'next/navigation';
import { blockMetadata } from '@/lib/block-metadata';

type BlockParams = Promise<{
    number: string;
}>;

interface PageProps {
    params: BlockParams;
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

// Legacy twin of /blocks/{number}; its metadata points the canonical there.
export async function generateMetadata({ params }: PageProps) {
    const { number } = await params;
    return blockMetadata(number);
}

export default async function BlockPage(props: PageProps) {
    const { number } = await props.params;

    if (number.startsWith('0x')) {
        return <BlockOverview blockHash={number} />;
    }

    const blockNumber = parseInt(number, 10);
    if (isNaN(blockNumber) || blockNumber < 0) notFound();

    return <BlockOverview blockNumber={blockNumber} />;
}
