import { LandingPage } from '@/components/landing';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: { absolute: 'TAOApp | Your Gateway to Bittensor' },
    description:
        'Explore Bittensor subnets, validators, wallets and blocks. Live prices, emissions, staking APY, portfolio tracking and an AI assistant, all in one place.',
    path: '/',
});

export default function HomePage() {
    return <LandingPage />;
}
