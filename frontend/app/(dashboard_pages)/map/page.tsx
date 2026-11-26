import { MapPage } from '@/components/map/map-page';
import { pageMetadata } from '@/lib/site-metadata';
import { fetchNetworkGraph } from '@/lib/tao-api-service';

export const metadata = pageMetadata({
    title: 'Network Map',
    description:
        'Interactive map of Bittensor wallets: explore TAO transfer connections between coldkeys, exchanges and validators from any address.',
    path: '/map',
});

export default async function Page({
    searchParams,
}: {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const params = await searchParams;
    const address =
        typeof params.address === 'string' && params.address.length === 48 ? params.address : null;
    const startParam = typeof params.start_date === 'string' ? params.start_date : null;
    const endParam = typeof params.end_date === 'string' ? params.end_date : null;

    let initialNetworkData = null;
    if (address && startParam && endParam) {
        try {
            const startDate = new Date(startParam + 'T00:00:00');
            const endDate = new Date(endParam + 'T00:00:00');
            if (!isNaN(startDate.getTime()) && !isNaN(endDate.getTime()) && startDate <= endDate) {
                initialNetworkData = await fetchNetworkGraph(address, startDate, endDate);
            }
        } catch {
            // Leave initialNetworkData null on error
        }
    }

    return (
        <>
            {/* Map Section */}
            <MapPage
                initialNetworkData={initialNetworkData}
                initialAddress={address}
                initialStartDate={startParam}
                initialEndDate={endParam}
            />
        </>
    );
}
