import { DataApiAccess } from './DataApiAccess';

export function PortfolioApiAccess({
    coldkey,
    expanded = false,
}: {
    coldkey: string;
    expanded?: boolean;
}) {
    return (
        <DataApiAccess
            subject="wallet holdings"
            endpoint={`/api/beta/portfolio/allocation?${new URLSearchParams({ coldkey })}`}
            label="Portfolio"
            description="Returns allocation rows for this coldkey, including subnet, validator hotkey, alpha stake, TAO value, source block, and P&L. Requires an API key with access to this paid endpoint."
            note="The documented endpoint returns a flat array. Group stake by subnet for the table view; count repeated subnet P&L once per netuid. Search, small-balance filters, sorting, and USD display are not applied."
            snapshotLabel="Latest stored allocation"
            guideHref="/developer/portfolio"
            expanded={expanded}
        />
    );
}
