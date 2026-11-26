import { pageMetadata } from '@/lib/site-metadata';
import { MultiWalletsOverview } from '@/components/multi-wallet/MultiWalletsOverview';

export const metadata = pageMetadata({
    title: 'Multi-Wallets',
    description:
        'Track several Bittensor coldkeys as one portfolio: combined balances, stake positions, subnet allocation and value over time.',
    path: '/multi-wallets',
});

export default async function MultiWalletPage() {
    return (
        <>
            <MultiWalletsOverview />
        </>
    );
}
