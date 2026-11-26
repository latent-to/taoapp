import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="space-y-4 pb-16 md:pb-8">
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-4 w-full max-w-2xl" />
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
            </div>
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-[480px] w-full rounded-lg" />
        </div>
    );
}
