import * as React from 'react';
import { cn } from '@/lib/utils';

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
    variant?: 'default' | 'secondary' | 'destructive' | 'outline';
}

export const Badge = ({ className, variant = 'default', ...props }: BadgeProps) => {
    const variantClasses = {
        default: 'bg-interactive-selected text-foreground',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-interactive-hover',
        destructive: 'bg-destructive text-background hover:bg-destructive/80',
        outline:
            'bg-surface text-foreground hover:bg-interactive-hover hover:text-accent-foreground',
    };

    return (
        <div
            className={cn(
                'inline-flex items-center justify-center rounded-full px-2.5 py-0.5 text-xs font-semibold transition-colors',
                variantClasses[variant],
                className
            )}
            {...props}
        />
    );
};
