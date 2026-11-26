import { pageMetadata } from '@/lib/site-metadata';
import { SubnetAdminHome } from '@/components/tools/SubnetAdminHome';

export const metadata = pageMetadata({
    title: 'Subnet Admin',
    description:
        'Tools for Bittensor subnet owners: set the on-chain subnet identity and coldkey identity from a connected owner wallet.',
    path: '/subnet-admin',
    noIndex: true,
});

export default function SubnetAdminPage() {
    return (
        <div className="mx-auto w-full max-w-5xl">
            <SubnetAdminHome />
        </div>
    );
}
