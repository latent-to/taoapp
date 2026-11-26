import { pageMetadata } from '@/lib/site-metadata';
import { SubnetIdentityTool } from '@/components/tools/SubnetIdentityTool';

export const metadata = pageMetadata({
    title: 'Subnet Identity · Subnet Admin',
    description:
        'Set or update the on-chain identity of a Bittensor subnet you own: name, description, website, GitHub, Discord and contact.',
    path: '/subnet-admin/identity',
    noIndex: true,
});

type PageProps = {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

function parseNetuid(value: string | string[] | undefined): number | null {
    const raw = Array.isArray(value) ? value[0] : value;
    if (raw === undefined) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

export default async function SubnetIdentityPage({ searchParams }: PageProps) {
    const { netuid } = await searchParams;
    const initialNetuid = parseNetuid(netuid);
    return (
        <div className="mx-auto w-full max-w-6xl">
            {/* The tool seeds its state from the URL once; key it so a client
                navigation or back/forward to another ?netuid= remounts it
                instead of leaving the form on the previous subnet. */}
            <SubnetIdentityTool key={initialNetuid ?? 'none'} initialNetuid={initialNetuid} />
        </div>
    );
}
