import { notFound } from 'next/navigation';
import { pageMetadata } from '@/lib/site-metadata';
import { SAVANT_ENABLED } from '@/lib/constants';
import { SavantPageClient } from './components/savant-page-client';

export const metadata = pageMetadata({
    title: 'Savant',
    description:
        'Ask Savant, the TAOApp AI assistant, about Bittensor subnets, validators, wallets and staking. Answers grounded in live chain data.',
    path: '/savant',
    // The page answers 404 while SAVANT_ENABLED is false, so keep crawlers away. Drop this with the flag.
    noIndex: true,
});

export default async function SavantPage({
    searchParams,
}: {
    searchParams: Promise<{ q?: string }>;
}) {
    if (!SAVANT_ENABLED) notFound();
    const params = await searchParams;

    return (
        // Not perfect height calculation but its close enough without having to mess with the layout.
        <div className="flex h-[calc(100dvh-3rem)] min-h-0 flex-col pb-16 md:pb-0">
            <SavantPageClient autoSubmitQuery={params.q} />
        </div>
    );
}
