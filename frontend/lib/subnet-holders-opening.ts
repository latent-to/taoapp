import { fetchFromApi } from '@/lib/api-utils';
import { dataErrorMessage, logDataError, toDataError } from '@/lib/data-error';
import {
    defaultSubnetHoldersPageParams,
    defaultSubnetHoldersSummaryParams,
    subnetHoldersPageSchema,
    subnetHoldersPageSearchParams,
    subnetHoldersSummarySchema,
    subnetHoldersSummarySearchParams,
    type SubnetHoldersOpening,
} from '@/lib/subnet-holders';
import type { SubnetRead } from '@/types';

/**
 * The Holders tab's opening page and summary, for a request that arrives on that
 * tab (`?active_tab=holders`). The tab would otherwise start both reads after the
 * page is up; this starts them with it. A tab opened from another tab, or by a
 * hover, reads them in the browser instead: reading them for every page view would
 * cost an API read for the many visitors who never open the tab.
 *
 * Deliberately not in `tao-api-service`: every export of that file is a server
 * action, callable from the browser.
 *
 * Netuid 0 has no holders. A failed read is an error status, so the tab asks again
 * itself rather than show nothing.
 */
export async function loadSubnetHoldersOpening(
    netuid: number
): Promise<SubnetRead<SubnetHoldersOpening | null>> {
    if (!Number.isInteger(netuid) || netuid < 1) return { status: 'ready', data: null };

    const page = defaultSubnetHoldersPageParams(netuid);
    const summary = defaultSubnetHoldersSummaryParams(netuid);
    try {
        const [pageBody, summaryBody] = await Promise.all([
            fetchFromApi<unknown>(
                '/api/v1/analytics/subnets/holders',
                subnetHoldersPageSearchParams(page)
            ),
            fetchFromApi<unknown>(
                '/api/v1/analytics/subnets/holders/summary',
                subnetHoldersSummarySearchParams(summary)
            ),
        ]);
        const parsedPage = subnetHoldersPageSchema.safeParse(pageBody);
        if (!parsedPage.success) throw toDataError(parsedPage.error, 'subnet holders', 'network');
        const parsedSummary = subnetHoldersSummarySchema.safeParse(summaryBody);
        if (!parsedSummary.success) {
            throw toDataError(parsedSummary.error, 'subnet holders summary', 'network');
        }
        return {
            status: 'ready',
            data: { page: parsedPage.data, summary: parsedSummary.data, readAt: Date.now() },
        };
    } catch (error) {
        logDataError(error, 'subnet holders');
        return { status: 'error', message: dataErrorMessage(error, 'subnet holders') };
    }
}
