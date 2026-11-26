import * as React from 'react';
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi';
import { DayPicker, type DayButton } from 'react-day-picker';

import { cn } from '@/lib/utils';
import { buttonVariants } from '@/components/ui/button';

function Calendar({
    className,
    classNames,
    showOutsideDays = true,
    ...props
}: React.ComponentProps<typeof DayPicker>) {
    return (
        <DayPicker
            showOutsideDays={showOutsideDays}
            className={cn('p-3', className)}
            classNames={{
                months: 'relative flex flex-col gap-2 sm:flex-row',
                month: 'flex flex-col gap-4',
                month_caption: 'flex h-8 w-full items-center justify-center px-8',
                caption_label: 'text-sm font-medium',
                nav: 'absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1',
                button_previous: cn(
                    buttonVariants({ variant: 'outline' }),
                    'size-7 bg-transparent p-0 opacity-50 hover:opacity-100'
                ),
                button_next: cn(
                    buttonVariants({ variant: 'outline' }),
                    'size-7 bg-transparent p-0 opacity-50 hover:opacity-100'
                ),
                month_grid: 'w-full border-collapse space-x-1',
                weekdays: 'flex',
                weekday: 'text-muted-foreground rounded-md w-8 font-normal text-[0.8rem]',
                week: 'flex w-full mt-2',
                day: cn(
                    'relative p-0 text-center text-sm focus-within:relative focus-within:z-20',
                    props.mode === 'range'
                        ? 'first:[&[data-selected=true]]:rounded-l-md last:[&[data-selected=true]]:rounded-r-md'
                        : '[&[data-selected=true]]:rounded-md'
                ),
                day_button: cn(buttonVariants({ variant: 'ghost' }), 'size-8 p-0 font-normal'),
                selected: 'bg-accent',
                range_start: 'rounded-l-md bg-accent',
                range_end: 'rounded-r-md bg-accent',
                range_middle: 'rounded-none bg-accent',
                today: 'bg-accent text-accent-foreground',
                outside: 'text-muted-foreground aria-selected:text-muted-foreground',
                disabled: 'text-muted-foreground opacity-50',
                hidden: 'invisible',
                ...classNames,
            }}
            components={{
                Chevron: ({ className, orientation, ...props }) =>
                    orientation === 'left' ? (
                        <FiChevronLeft className={cn('size-4', className)} {...props} />
                    ) : (
                        <FiChevronRight className={cn('size-4', className)} {...props} />
                    ),
                DayButton: CalendarDayButton,
            }}
            {...props}
        />
    );
}

function CalendarDayButton({
    className,
    day,
    modifiers,
    ...props
}: React.ComponentProps<typeof DayButton>) {
    const ref = React.useRef<HTMLButtonElement>(null);

    React.useEffect(() => {
        if (modifiers.focused) {
            ref.current?.focus();
        }
    }, [modifiers.focused]);

    return (
        <button
            ref={ref}
            data-selected-single={
                modifiers.selected &&
                !modifiers.range_start &&
                !modifiers.range_end &&
                !modifiers.range_middle
            }
            data-range-start={modifiers.range_start}
            data-range-end={modifiers.range_end}
            data-range-middle={modifiers.range_middle}
            className={cn(
                'data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground data-[range-end=true]:hover:bg-primary data-[range-end=true]:hover:text-primary-foreground data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-start=true]:hover:bg-primary data-[range-start=true]:hover:text-primary-foreground data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground data-[selected-single=true]:hover:bg-primary data-[selected-single=true]:hover:text-primary-foreground data-[selected-single=true]:focus:bg-primary data-[selected-single=true]:focus:text-primary-foreground size-8 p-0 font-normal data-[range-end=true]:rounded-r-md data-[range-middle=true]:rounded-none data-[range-start=true]:rounded-l-md',
                className
            )}
            {...props}
        />
    );
}

export { Calendar };
