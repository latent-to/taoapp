// Server Component: validates the hotkey and prefetches the basket detail.
import { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { BasketOverview } from '@/components/baskets/BasketOverview';
import { fetchBasket } from '@/lib/tao-api-service';
import { logDataError } from '@/lib/data-error';
import { notFoundMetadata, pageMetadata } from '@/lib/site-metadata';
import type { BasketDetailResponse } from '@/types';

type PageProps = {
    params: Promise<{ hotkey: string }>;
};

const isValidHotkey = (hotkey: string): boolean => /^5[a-zA-Z0-9]{47}$/.test(hotkey);

/** `null` = the API says there is no basket; `undefined` = the API could not answer. */
async function loadBasket(hotkey: string): Promise<BasketDetailResponse | null | undefined> {
    try {
        return await fetchBasket(hotkey);
    } catch (error) {
        logDataError(error, 'basket');
        return undefined;
    }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const { hotkey } = await params;
    if (!isValidHotkey(hotkey)) {
        return notFoundMetadata('Basket Not Found');
    }
    const detail = await loadBasket(hotkey);
    if (detail === null) {
        return notFoundMetadata('Basket Not Found');
    }
    const name = detail?.fund.name || `${hotkey.substring(0, 8)}...`;
    return pageMetadata({
        title: `${name} Basket`,
        description: `Beta basket of Bittensor validator ${name}: NAV, share price, holdings, activity, stake APR and basket APY. Buy or redeem shares on TAOApp.`,
        path: `/baskets/${hotkey}`,
    });
}

export default async function BasketPage({ params }: PageProps) {
    const { hotkey } = await params;
    if (!isValidHotkey(hotkey)) {
        redirect('/baskets');
    }
    const initialDetail = await loadBasket(hotkey);
    // Keyed by hotkey: client navigation between baskets must remount the
    // tree, or per-basket state (active tab, holders page, filters, chart
    // period) and placeholder rows carry over from the previous fund.
    return <BasketOverview key={hotkey} hotkey={hotkey} initialDetail={initialDetail} />;
}
