import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
    "inline-flex min-h-target-min min-w-target-min items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[color,background-color,border-color] duration-150 disabled:pointer-events-none disabled:bg-interactive-selected disabled:text-data-muted disabled:opacity-100 [&_svg]:pointer-events-none [&>svg:not([class*='size-'])]:size-icon-md shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
    {
        variants: {
            variant: {
                default: 'bg-foreground text-background hover:bg-foreground/90',
                destructive: 'bg-destructive text-background hover:bg-destructive-hover',
                outline: 'bg-surface hover:bg-interactive-hover hover:text-accent-foreground',
                secondary: 'bg-secondary text-secondary-foreground hover:bg-interactive-hover',
                ghost: 'hover:bg-interactive-hover hover:text-accent-foreground',
                link: 'text-link underline-offset-4 hover:text-link-hover hover:underline',
                walletAction:
                    "bg-surface text-foreground hover:bg-interactive-hover relative border after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']",
            },
            size: {
                default: 'h-9 px-4 py-2 has-[>svg]:px-3',
                sm: 'h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5',
                lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
                icon: 'size-9',
                walletAction: 'h-9 gap-1.5 rounded-lg px-3 text-xs sm:px-4 sm:text-sm',
            },
        },
        defaultVariants: {
            variant: 'default',
            size: 'default',
        },
    }
);

const Button = React.forwardRef<
    HTMLButtonElement,
    React.ComponentProps<'button'> &
        VariantProps<typeof buttonVariants> & {
            asChild?: boolean;
        }
>(({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';

    return (
        <Comp
            ref={ref}
            data-slot="button"
            className={cn(buttonVariants({ variant, size, className }))}
            {...props}
        />
    );
});

Button.displayName = 'Button';

export { Button, buttonVariants };
