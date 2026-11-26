import { type ReactNode } from 'react';
import { useHorizontalDragScroll } from '@/hooks/use-horizontal-drag-scroll';
import { cn } from '@/lib/utils';

interface DragScrollWrapperProps {
    children: ReactNode;
    className?: string;
    ref?: React.RefObject<HTMLDivElement | null>;
    /**
     * Allow drag-to-scroll from interactive elements (button, a).
     * - `false` (default): buttons/links are skipped entirely.
     * - `true`: all interactive elements become drag sources.
     * - CSS selector string (e.g. `'thead'`): only interactive elements
     *   inside matching ancestors become drag sources.
     */
    dragFromInteractive?: boolean | string;
}

/**
 * Wrapper that adds horizontal drag-to-scroll to its children.
 * Shows a hint when content overflows horizontally.
 *
 * IMPORTANT: This component must only be rendered after the parent
 * is mounted (i.e. not during SSR / skeleton phase) so that the
 * internal useEffect can attach listeners to the real DOM element.
 */
export function DragScrollWrapper({
    ref,
    children,
    className,
    dragFromInteractive,
}: DragScrollWrapperProps) {
    const { ref: dragRef, isOverflowing } = useHorizontalDragScroll({ dragFromInteractive });

    return (
        <div className="relative w-full">
            {isOverflowing && (
                <>
                    <p className="text-muted-foreground mb-1 text-center text-xs md:hidden">
                        ← More columns and tags →
                    </p>
                    <p className="text-muted-foreground mb-1 hidden text-center text-xs md:block">
                        ← Drag or scroll for more →
                    </p>
                </>
            )}
            <div
                ref={node => {
                    if (ref) {
                        ref.current = node;
                    }
                    dragRef.current = node;
                }}
                className={cn(
                    'mt-0 cursor-grab overflow-x-auto rounded-md border border-zinc-700/50 select-none active:cursor-grabbing',
                    className
                )}
            >
                {children}
            </div>
        </div>
    );
}
