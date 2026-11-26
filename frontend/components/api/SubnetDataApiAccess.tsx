import { DataApiAccess } from './DataApiAccess';

export function SubnetAboutApiAccess({
    netuid,
    ownerAuthored = false,
    expanded = false,
}: {
    netuid: number;
    ownerAuthored?: boolean;
    expanded?: boolean;
}) {
    return (
        <DataApiAccess
            netuid={netuid}
            endpoint={`/api/beta/subnets/${ownerAuthored ? 'owner-content' : 'about'}?netuid=${netuid}`}
            label={ownerAuthored ? 'Owner content' : 'About'}
            description={
                ownerAuthored
                    ? 'Returns the decoded owner payload, including its About content and identity links.'
                    : 'Returns the curated description, incentive mechanism, team, and resource links when available.'
            }
            note={
                ownerAuthored
                    ? 'Read payload.about for the description. Stored identity data can lag the live chain. No owner payload returns 404.'
                    : 'No curated content returns null. Owner-authored descriptions use the owner-content endpoint. Financial metrics are separate.'
            }
            snapshotLabel={ownerAuthored ? 'Stored owner identity' : 'Curated content'}
            guideHref="/developer/subnet-data#about"
            expanded={expanded}
        />
    );
}

export function SubnetHoldersApiAccess({
    netuid,
    expanded = false,
}: {
    netuid: number;
    expanded?: boolean;
}) {
    return (
        <DataApiAccess
            netuid={netuid}
            endpoint={`/api/beta/analytics/subnets/holders?netuid=${netuid}`}
            label="Holders"
            description="Returns coldkeys, alpha and TAO stake, USD values, ownership share, identity, P&L, and net volume."
            note="Returns all holders ordered by alpha stake. Table sorting, hidden zero balances, and currency display are not applied. No historical date filter."
            snapshotLabel="Latest stored holders"
            guideHref="/developer/subnet-data#holders"
            expanded={expanded}
        />
    );
}

export function SubnetTransactionsApiAccess({
    netuid,
    search = '',
    expanded = false,
}: {
    netuid: number;
    search?: string;
    expanded?: boolean;
}) {
    const params = new URLSearchParams({ netuid: String(netuid), page: '1', page_size: '100' });
    if (search.trim()) {
        params.set('search', search.trim());
        params.set('start', '2025-02-13T00:00:00Z');
    }
    return (
        <DataApiAccess
            netuid={netuid}
            endpoint={`/api/beta/analytics/subnets/transactions?${params}`}
            label="Transactions"
            description="Returns paginated stake and unstake events with addresses, amounts, prices, timestamps, and extrinsic IDs. Requires a plan with transaction access."
            note="Includes the address/name search. Starts at API page 1; table sorting, amount ranges, event filters, and hidden wallets are not applied. Use start/end for a UTC date range."
            snapshotLabel={
                search.trim() ? 'Search results · first 100' : 'Latest transactions · first 100'
            }
            guideHref="/developer/subnet-data#transactions"
            expanded={expanded}
        />
    );
}
