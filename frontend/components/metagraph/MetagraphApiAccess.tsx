import { DataApiAccess } from '@/components/api/DataApiAccess';

export function MetagraphApiAccess({
    netuid,
    timestamp,
    expanded = false,
}: {
    netuid: number;
    timestamp?: string;
    expanded?: boolean;
}) {
    const params = new URLSearchParams();
    if (timestamp) params.set('timestamp', timestamp);
    return (
        <DataApiAccess
            netuid={netuid}
            endpoint={`/api/beta/analytics/subnets/metagraph/${netuid}${params.size ? `?${params}` : ''}`}
            label="Metagraph"
            description="Includes full addresses, incentives, emissions, and the source block."
            note="Returns the stored metagraph. Live refreshes and table filters are not included."
            snapshotLabel={timestamp ? 'Historical snapshot' : 'Latest stored snapshot'}
            guideHref="/developer/metagraph"
            expanded={expanded}
        />
    );
}
