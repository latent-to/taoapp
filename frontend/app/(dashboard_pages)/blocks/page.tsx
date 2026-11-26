import { LatestBlocks } from '@/components/block/LatestBlocks';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Blocks',
    description:
        'Latest Bittensor blocks with their extrinsics, events, authors and timestamps. Follow the chain in real time or jump to any block number.',
    path: '/blocks',
});

export default function BlocksPage() {
    return (
        <>
            {/* Blocks Overview */}
            <LatestBlocks />
        </>
    );
}
