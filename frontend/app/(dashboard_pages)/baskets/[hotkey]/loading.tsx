import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="space-y-4 pb-16 md:pb-8">
            <Skeleton className="h-10 w-full max-w-xl" />
            <Skeleton className="h-8 w-full" />
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <Skeleton className="h-[320px] lg:col-span-2" />
                <Skeleton className="h-[320px]" />
            </div>
            <div className="border-border flex gap-2 border-b">
                <Skeleton className="h-9 w-24" />
                <Skeleton className="h-9 w-24" />
                <Skeleton className="h-9 w-24" />
            </div>
            <Skeleton className="h-[300px] w-full" />
        </div>
    );
}
