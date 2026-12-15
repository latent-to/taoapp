import * as React from 'react';

import { cn } from '@/lib/utils';
import { FiArrowDown } from 'react-icons/fi';

const Table = React.forwardRef<
    HTMLTableElement,
    React.HTMLAttributes<HTMLTableElement> & {
        /** Skip the wrapper div so an outer container can manage scrolling. */
        noScrollWrapper?: boolean;
    }
>(({ className, noScrollWrapper, ...props }, ref) => {
    const table = (
        <table
            ref={ref}
            className={cn(
                'w-full caption-bottom text-sm',
                { 'w-max min-w-full table-fixed': noScrollWrapper },
                className
            )}
            {...props}
        />
    );
    if (noScrollWrapper) return table;
    return <div className="w-full overflow-auto">{table}</div>;
});
Table.displayName = 'Table';

const TableHeader = React.forwardRef<
    HTMLTableSectionElement,
    React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
    <thead ref={ref} className={cn('bg-background', className)} {...props} />
));
TableHeader.displayName = 'TableHeader';

const TableBody = React.forwardRef<
    HTMLTableSectionElement,
    React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
    <tbody ref={ref} className={cn('[&_tr:last-child]:border-0', className)} {...props} />
));
TableBody.displayName = 'TableBody';

const TableFooter = React.forwardRef<
    HTMLTableSectionElement,
    React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
    <tfoot
        ref={ref}
        className={cn('bg-surface text-foreground font-medium', className)}
        {...props}
    />
));
TableFooter.displayName = 'TableFooter';

const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
    ({ className, ...props }, ref) => (
        <tr
            ref={ref}
            className={cn(
                'hover:bg-interactive-hover data-[state=selected]:bg-interactive-selected h-8 border-b transition-colors',
                className
            )}
            {...props}
        />
    )
);
TableRow.displayName = 'TableRow';

const TableHead = React.forwardRef<
    HTMLTableCellElement,
    React.ThHTMLAttributes<HTMLTableCellElement> & {
        sortable?: boolean;
    }
>(({ className, sortable = false, ...props }, ref) => (
    <th
        ref={ref}
        className={cn(
            'text-muted-foreground px-4 py-2 text-left align-middle font-bold whitespace-nowrap [&:has([role=checkbox])]:pr-0',
            {
                'hover:bg-interactive-hover hover:text-foreground cursor-pointer select-none':
                    sortable,
            },
            className
        )}
        {...props}
    />
));
TableHead.displayName = 'TableHead';

const TableCell = React.forwardRef<
    HTMLTableCellElement,
    React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
    <td
        ref={ref}
        className={cn(
            'px-table-cell-x py-table-cell-y align-middle text-ellipsis whitespace-nowrap [&:has([role=checkbox])]:pr-0',
            className
        )}
        {...props}
    />
));
TableCell.displayName = 'TableCell';

const TableCaption = React.forwardRef<
    HTMLTableCaptionElement,
    React.HTMLAttributes<HTMLTableCaptionElement>
>(({ className, ...props }, ref) => (
    <caption ref={ref} className={cn('text-muted-foreground mt-4 text-sm', className)} {...props} />
));
TableCaption.displayName = 'TableCaption';

const SortArrow = ({ className, direction }: { className?: string; direction: 'asc' | 'desc' }) => {
    return (
        <FiArrowDown
            className={cn(
                'size-4 transition-transform duration-150',
                { 'rotate-180': direction === 'asc' },
                className
            )}
        />
    );
};

export {
    Table,
    TableHeader,
    TableBody,
    TableFooter,
    TableHead,
    TableRow,
    TableCell,
    TableCaption,
    SortArrow,
};
