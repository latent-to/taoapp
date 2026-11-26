import * as React from 'react';

import { cn } from '@/lib/utils';

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export function Input({ className, type, ...props }: InputProps) {
    return (
        <input
            type={type}
            className={cn(
                'border-input bg-background placeholder:text-muted-foreground/70 focus-visible:ring-ring hover:border-foreground/30 dark:border-foreground/20 dark:hover:border-foreground/35 flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium focus-visible:ring-1 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
                className
            )}
            {...props}
        />
    );
}
