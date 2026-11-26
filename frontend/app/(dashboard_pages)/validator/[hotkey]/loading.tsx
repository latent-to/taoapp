import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="space-y-4 pb-16 md:pb-8">
            <div className="flex gap-2 overflow-hidden">
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-8 w-32" />
                <Skeleton className="h-8 w-28" />
            </div>
            <Skeleton className="h-24 w-full max-w-2xl" />
            <Skeleton className="h-12 w-64" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
            </div>
            <Skeleton className="h-96 w-full rounded-lg" />
        </div>
    );
}
