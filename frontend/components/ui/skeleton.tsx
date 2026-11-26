import { cn } from '@/lib/utils';

// This interface extends HTMLAttributes without adding new properties
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {}

export function Skeleton({ className, ...props }: SkeletonProps) {
    return <div className={cn('bg-muted/60 animate-pulse rounded-md', className)} {...props} />;
}
