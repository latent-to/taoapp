import { TokenomicsOverview } from '@/components/tokenomics/TokenomicsOverview';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Tokenomics',
    description:
        'TAO tokenomics: circulating and total supply, daily emission, halving countdown and thresholds, and inflation on the Bittensor network.',
    path: '/tokenomics',
});

export default function TokenomicsPage() {
    return (
        <>
            {/* Tokenomics Overview */}
            <TokenomicsOverview />
        </>
    );
}
