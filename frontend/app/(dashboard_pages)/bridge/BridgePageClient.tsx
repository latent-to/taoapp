'use client';

import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/ui/skeleton';

const BridgeOverview = dynamic(
    () => import('@/components/bridge/BridgeOverview').then(m => ({ default: m.BridgeOverview })),
    { ssr: false, loading: () => <Skeleton className="h-[400px] w-full rounded-lg" /> }
);

export function BridgePageClient() {
    return <BridgeOverview />;
}
