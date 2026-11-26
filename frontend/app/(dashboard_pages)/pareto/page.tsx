import { ParetoSection } from '@/components/pareto/ParetoPage';
import { fetchSubnetScreener } from '@/lib/tao-api-service';
import { pageMetadata } from '@/lib/site-metadata';
import { logDataError } from '@/lib/data-error';
import type { SubnetScreenerItem } from '@/types';

export const metadata = pageMetadata({
    title: 'Pareto',
    description:
        'Rank Bittensor subnets by price change, net volume, realized and unrealized PNL and holder concentration (HHI) to see where value concentrates.',
    path: '/pareto',
});

export default async function ParetoPage() {
    let screenerData: SubnetScreenerItem[];
    try {
        screenerData = await fetchSubnetScreener();
    } catch (error) {
        // Pareto shows the outage in-page. Do not invent a Root subnet to chart.
        logDataError(error, 'subnet data');
        screenerData = [];
    }

    return (
        <>
            {/* Pareto Analysis Section */}
            <ParetoSection screenerData={Array.isArray(screenerData) ? screenerData : []} />
        </>
    );
}
