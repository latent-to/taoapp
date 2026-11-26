import { Suspense } from 'react';
import { fetchCurrentTaoMetrics } from '@/lib/tao-api-service';
import { logDataError } from '@/lib/data-error';
import { LiteTaoPrice } from './lite-tao-price';

async function LiteTaoPriceServer() {
    try {
        const metrics = await fetchCurrentTaoMetrics();
        return <LiteTaoPrice initialMetrics={metrics} fetchedAt={Date.now()} />;
    } catch (error) {
        logDataError(error, 'TAO metrics');
        return <LiteTaoPrice />;
    }
}

/** Price from the server render. The swap does not wait on this fetch. */
export function LiteTaoPriceSlot() {
    return (
        <Suspense fallback={null}>
            <LiteTaoPriceServer />
        </Suspense>
    );
}
