import { CompareSubnets } from '@/components/overview/CompareSubnets';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Compare Subnets',
    description:
        'Compare Bittensor subnets side by side: price change, market cap, alpha reserves, emissions, volume and holders in one table.',
    path: '/compare',
});

export default async function ComparePage() {
    return <CompareSubnets />;
}
