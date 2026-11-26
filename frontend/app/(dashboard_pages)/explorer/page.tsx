import { Suspense } from 'react';
import { Explorer } from '@/components/Explorer';
import { RedirectBust } from '@/components/redirect-bust';
import {
    fetchSubnetScreener,
    fetchCurrentFearGreedIndex,
    fetchSubnetTags,
} from '@/lib/tao-api-service';
import { pageMetadata } from '@/lib/site-metadata';
import { Skeleton } from '@/components/ui/skeleton';
import { logDataError } from '@/lib/data-error';

export const metadata = pageMetadata({
    title: 'Explorer',
    description:
        'Screen every Bittensor subnet by price, market cap, emissions, TAO flows, holders and age. Sort, filter and compare alpha tokens with live data.',
    path: '/explorer',
});

type PageProps = {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

function ExplorerSkeleton() {
    return (
        <div className="space-y-6">
            <div className="rounded-md border border-gray-800 bg-[rgb(28,28,28)]/20 p-2 pb-3 sm:p-4">
                <div className="mb-0 grid grid-cols-1 gap-2 md:grid-cols-3 md:gap-4">
                    <div className="border-b border-gray-800 pb-1 md:col-span-1 md:border-r md:border-b-0 md:pr-4 md:pb-0">
                        <div className="grid grid-cols-3 gap-2 md:grid-cols-1">
                            <div className="animate-pulse">
                                <div className="mb-2 h-4 w-24 rounded bg-gray-700" />
                                <div className="h-6 w-32 rounded bg-gray-700" />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <Skeleton className="h-10 w-full max-w-md" />
            <div className="space-y-2">
                {Array.from({ length: 12 }).map((_, i) => (
                    <Skeleton key={i} className="h-14 w-full" />
                ))}
            </div>
        </div>
    );
}

async function ExplorerWithData() {
    const [subnetScreenerData, currentFearGreedIndex, subnetTags] = await Promise.all([
        fetchSubnetScreener().catch((error: unknown) => {
            // Never substitute a placeholder Root subnet — pass an empty list.
            // Explorer shows the outage in the table; details go to the console.
            logDataError(error, 'subnet data');
            return [] as Awaited<ReturnType<typeof fetchSubnetScreener>>;
        }),
        fetchCurrentFearGreedIndex().catch((error: unknown) => {
            logDataError(error, 'fear/greed index');
            return null;
        }),
        fetchSubnetTags().catch((error: unknown) => {
            logDataError(error, 'subnet tags');
            return [] as Awaited<ReturnType<typeof fetchSubnetTags>>;
        }),
    ]);
    const screenerData = Array.isArray(subnetScreenerData) ? subnetScreenerData : [];
    const tags = Array.isArray(subnetTags) ? subnetTags : [];

    return (
        <Explorer
            subnetScreenerData={screenerData}
            currentFearGreedIndex={currentFearGreedIndex}
            initialSubnetTags={tags}
        />
    );
}

export default async function HomePage(_props: PageProps) {
    return (
        <>
            <RedirectBust />
            <Suspense fallback={<ExplorerSkeleton />}>
                <ExplorerWithData />
            </Suspense>
        </>
    );
}
