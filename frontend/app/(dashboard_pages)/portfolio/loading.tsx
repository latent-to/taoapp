import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="space-y-4 pb-16 md:pb-8">
            <div className="flex gap-2 overflow-hidden">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-10 w-56" />
                <Skeleton className="h-4 w-32" />
            </div>
            <Skeleton className="h-10 w-full max-w-md" />
            <Skeleton className="h-32 w-full rounded-lg" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Skeleton className="h-48" />
                <Skeleton className="h-48" />
            </div>
        </div>
    );
}
