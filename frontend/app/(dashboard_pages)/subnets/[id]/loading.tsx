import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="space-y-4 pb-16 md:pb-8">
            <div className="flex gap-2 overflow-hidden">
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-8 w-32" />
                <Skeleton className="h-8 w-28" />
            </div>
            <Skeleton className="h-10 w-full max-w-2xl" />
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-[250px] w-full rounded-lg" />
            <div className="border-border flex gap-2 border-b">
                <Skeleton className="h-9 w-20" />
                <Skeleton className="h-9 w-20" />
                <Skeleton className="h-9 w-24" />
                <Skeleton className="h-9 w-20" />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
                <Skeleton className="h-[200px]" />
                <Skeleton className="h-[200px]" />
                <Skeleton className="h-[200px]" />
            </div>
        </div>
    );
}
