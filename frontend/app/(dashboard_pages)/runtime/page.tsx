import { RuntimeTable } from '@/components/runtime/RuntimeTable';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Runtime Versions',
    description:
        'History of Bittensor chain runtime upgrades: spec versions, the block and date each went live, and how long each runtime was active.',
    path: '/runtime',
});

export default function BlocksPage() {
    return (
        <>
            {/* Blocks Overview */}
            <RuntimeTable />
        </>
    );
}
