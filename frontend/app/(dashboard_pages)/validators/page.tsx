import { ValidatorsOverview } from '@/components/validators/ValidatorsOverview';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Validators',
    description:
        'Browse Bittensor validators by identity, stake, vTrust, dividends and APY. Explore child hotkeys, subnet coverage and nominator counts.',
    path: '/validators',
});

export default function ValidatorsPage() {
    return (
        <>
            {/* Validators Overview */}
            <ValidatorsOverview />
        </>
    );
}
