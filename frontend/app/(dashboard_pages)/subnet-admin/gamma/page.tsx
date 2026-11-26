import { GammaAdmin } from '@/components/gamma/GammaAdmin';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Gamma settings and services',
    description:
        'Enable Gamma minting on a Bittensor subnet you own, or publish, update, and remove public Gamma service listings you manage.',
    path: '/subnet-admin/gamma',
    noIndex: true,
});

export default function GammaAdminPage() {
    return (
        <div className="mx-auto w-full max-w-5xl">
            <GammaAdmin />
        </div>
    );
}
