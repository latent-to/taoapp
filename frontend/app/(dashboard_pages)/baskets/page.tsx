// Server Component: prefetches the list and index so the table paints with data.
import { pageMetadata } from '@/lib/site-metadata';
import { BasketsOverview } from '@/components/baskets/BasketsOverview';
import { fetchBaskets } from '@/lib/tao-api-service';
import { logDataError } from '@/lib/data-error';
import type { BasketListItem } from '@/types';

export const metadata = pageMetadata({
    title: 'Baskets',
    description:
        'Browse every root validator’s beta basket: NAV, share price performance, holdings, stake APR and basket APY. Buy or redeem basket shares.',
    path: '/baskets',
});

export default async function BasketsPage() {
    // A failed prefetch renders the client-side loading path; the client refetches.
    let initialBaskets: BasketListItem[] | undefined;
    try {
        initialBaskets = await fetchBaskets();
    } catch (error) {
        logDataError(error, 'baskets');
    }
    return <BasketsOverview initialBaskets={initialBaskets} />;
}
