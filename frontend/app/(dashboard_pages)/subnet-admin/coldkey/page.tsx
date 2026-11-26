import { pageMetadata } from '@/lib/site-metadata';
import { ColdkeyIdentityTool } from '@/components/tools/ColdkeyIdentityTool';

export const metadata = pageMetadata({
    title: 'Coldkey Identity · Subnet Admin',
    description:
        'Set or update the on-chain identity of your Bittensor coldkey: display name, image, URLs and description shown across TAOApp.',
    path: '/subnet-admin/coldkey',
    noIndex: true,
});

export default function ColdkeyIdentityPage() {
    return (
        <div className="mx-auto w-full max-w-6xl">
            <ColdkeyIdentityTool />
        </div>
    );
}
