// This is a Server Component (No 'use client' directive)

import { Suspense } from 'react';
import { getSubnetById } from '@/lib/subnet-service';
import { logDataError } from '@/lib/data-error';
import { loadIdentityChanges, loadSubnetAbout } from '@/lib/subnet-page-about';
import { loadSubnetHoldersOpening } from '@/lib/subnet-holders-opening';
import type { SubnetScreenerItem } from '@/types';

// Import the client component
import SubnetOverview from '@/components/overview/SubnetOverview';
import { TransactionDisplayProvider } from '@/context/transaction-display-context';
import type { Metadata } from 'next';
import { FiLoader } from 'react-icons/fi';
import { fetchSubnetAggregated } from '@/lib/tao-api-service';
import { getHardcodedSubnetWebsites } from '@/lib/utils';
import { parseIntegerParam } from '@/lib/extrinsic-params';
import { notFoundMetadata, pageMetadata, truncateDescription } from '@/lib/site-metadata';

// Define subnet URL parameter type
type SubnetParams = Promise<{
    id: string;
}>;

// Function to get default start date (10 days ago) - server-side only
function getDefaultStartDate() {
    const tenDaysAgo = new Date();
    tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);
    tenDaysAgo.setHours(0, 0, 0, 0);
    return tenDaysAgo.toISOString().slice(0, 19).replace('T', ' ');
}

type PageProps = {
    params: SubnetParams;
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

async function loadSubnetById(netuid: number): Promise<SubnetScreenerItem | undefined> {
    try {
        return await getSubnetById(netuid);
    } catch (error) {
        logDataError(error, 'subnet data');
        return undefined;
    }
}

// Generate metadata for the page, including dynamic title
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const { id } = await params;
    const netuid = parseIntegerParam(id);
    if (netuid === null) {
        return notFoundMetadata('Subnet Not Found');
    }
    // No such subnet in the screener: hide it from crawlers. A screener outage still
    // renders the page, so it keeps its generic, indexable copy.
    let subnetInfo: SubnetScreenerItem | undefined;
    try {
        subnetInfo = await getSubnetById(netuid);
        if (!subnetInfo) return notFoundMetadata('Subnet Not Found');
    } catch (error) {
        logDataError(error, 'subnet data');
    }
    const name = subnetInfo?.subnet_name?.trim();
    const label = name ? `${name} (SN${netuid})` : `Subnet ${netuid}`;
    // The owner's on-chain identity description leads when set; identities are often one
    // short line, so what the page shows follows it up to the snippet limit.
    const identityText = subnetInfo?.description?.trim();
    const identity =
        identityText && (/[.!?]$/.test(identityText) ? identityText : `${identityText}.`);
    return pageMetadata({
        title: `SN${netuid}${name ? ` - ${name}` : ''}`,
        description: truncateDescription(
            identity
                ? `${label}: ${identity} Alpha price, market cap, emissions, holders, validators and trades on TAOApp.`
                : `${label} on Bittensor: alpha price, market cap, emissions, holders, validators, miners and recent trades on TAOApp.`
        ),
        // One canonical however the link spelled the netuid ("064")
        path: `/subnets/${netuid}`,
    });
}

export default async function SubnetPage(props: PageProps) {
    // Await both the params Promise and searchParams Promise to access properties
    const [{ id }, searchParams] = await Promise.all([props.params, props.searchParams]);

    const netuid = parseInt(id, 10);
    const activeTabParam =
        typeof searchParams.active_tab === 'string' ? searchParams.active_tab : undefined;

    // Default date range for initial fetch
    let startDateStr = getDefaultStartDate();
    if (searchParams.start_date && typeof searchParams.start_date === 'string') {
        startDateStr = `${searchParams.start_date} 00:00`;
    }

    // Volume history is the only series prefetched before paint, and only on that tab.
    // APY is not needed to render the page. The swap panel and the validators tab
    // load it themselves after the page is up. About copy and name history start
    // now and resolve inside their own panels.
    const shouldPrefetchChartData = activeTabParam === 'volume';
    const aboutContent = loadSubnetAbout(netuid);
    const identityChanges = loadIdentityChanges(netuid);
    // A link that opens on the Holders tab has its first page read with the page.
    // Opening the tab later, or hovering it, reads them in the browser.
    const holdersOpening =
        activeTabParam === 'holders' ? loadSubnetHoldersOpening(netuid) : undefined;

    const [subnetInfo, chartData] = await Promise.all([
        loadSubnetById(netuid),
        shouldPrefetchChartData
            ? fetchSubnetAggregated({
                  netuid,
                  start: startDateStr,
                  end: undefined,
                  page_size: 1000,
              })
            : Promise.resolve([]),
    ]);

    if (subnetInfo && (!subnetInfo.subnet_url || subnetInfo.subnet_url.trim() === '')) {
        const hardcodedUrl = getHardcodedSubnetWebsites(subnetInfo.netuid);
        if (hardcodedUrl) {
            subnetInfo.subnet_url = hardcodedUrl;
        }
    }

    return (
        <>
            <Suspense
                fallback={
                    <div className="flex items-center justify-center gap-2 py-12">
                        <FiLoader className="size-icon-xl animate-spin" />
                        <p className="text-muted-foreground">Loading subnet data...</p>
                    </div>
                }
            >
                <TransactionDisplayProvider>
                    <SubnetOverview
                        subnetInfo={subnetInfo}
                        initialChartData={chartData}
                        initialStartDate={startDateStr}
                        aboutContent={aboutContent}
                        identityChanges={identityChanges}
                        holdersOpening={holdersOpening}
                    />
                </TransactionDisplayProvider>
            </Suspense>
        </>
    );
}
