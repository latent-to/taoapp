import { GammaHome } from '@/components/gamma/GammaHome';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Gamma',
    description:
        'Explore Gamma services on Bittensor, mint Gamma with TAO or staked alpha, and manage your deposits, spending limits, and activity.',
    path: '/gamma',
});

export default function GammaPage() {
    return <GammaHome />;
}
