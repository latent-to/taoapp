import { cn } from '@/lib/utils';

interface CurrencyToggleProps {
    showInUSD: boolean;
    onToggle: (showInUSD: boolean) => void;
    /** Compact mode for mobile */
    compact?: boolean;
}

/**
 * Currency toggle component (USD/TAO).
 *
 * Replaces duplicated currency toggle code in Explorer.tsx (mobile and desktop).
 * Benefits:
 * - Single source of truth for currency switching
 * - Consistent styling across mobile and desktop
 * - Reusable component
 */
export function CurrencyToggle({ showInUSD, onToggle, compact = false }: CurrencyToggleProps) {
    const height = compact ? 'h-7' : 'h-8';
    const padding = compact ? 'px-2.5 py-0.5' : 'px-3 py-1';

    return (
        <div
            className={`flex ${height} overflow-hidden rounded-md border border-gray-700 shadow-sm`}
        >
            <button
                type="button"
                onClick={() => onToggle(true)}
                className={cn(
                    `h-full ${padding} text-xs font-medium transition-colors`,
                    showInUSD
                        ? 'bg-primary text-primary-foreground'
                        : 'hover:bg-muted bg-[rgb(28,28,28)]/20'
                )}
            >
                $
            </button>
            <button
                type="button"
                onClick={() => onToggle(false)}
                className={cn(
                    `h-full ${padding} text-xs font-medium transition-colors`,
                    !showInUSD
                        ? 'bg-primary text-primary-foreground'
                        : 'hover:bg-muted bg-[rgb(28,28,28)]/20'
                )}
            >
                TAO
            </button>
        </div>
    );
}
