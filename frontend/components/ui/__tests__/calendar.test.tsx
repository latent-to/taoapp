import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Calendar } from '@/components/ui/calendar';

const january2026 = new Date(2026, 0, 1);

function dayButton(label: RegExp): HTMLButtonElement {
    return screen.getByRole('button', { name: label });
}

describe('Calendar', () => {
    it('renders and changes a single selected date', () => {
        const onSelect = vi.fn();

        render(
            <Calendar
                mode="single"
                defaultMonth={january2026}
                selected={new Date(2026, 0, 15)}
                onSelect={onSelect}
            />
        );

        expect(dayButton(/January 15th, 2026/)).toHaveAttribute('data-selected-single', 'true');
        fireEvent.click(dayButton(/January 16th, 2026/));
        expect(onSelect).toHaveBeenCalledWith(
            new Date(2026, 0, 16),
            new Date(2026, 0, 16),
            expect.anything(),
            expect.anything()
        );
    });

    it('renders range modifiers and completes a range selection', () => {
        const onSelect = vi.fn();
        const { rerender } = render(
            <Calendar
                mode="range"
                defaultMonth={january2026}
                selected={{ from: new Date(2026, 0, 10) }}
                onSelect={onSelect}
            />
        );

        fireEvent.click(dayButton(/January 12th, 2026/));
        expect(onSelect).toHaveBeenCalledWith(
            { from: new Date(2026, 0, 10), to: new Date(2026, 0, 12) },
            new Date(2026, 0, 12),
            expect.anything(),
            expect.anything()
        );

        rerender(
            <Calendar
                mode="range"
                defaultMonth={january2026}
                selected={{ from: new Date(2026, 0, 10), to: new Date(2026, 0, 12) }}
                onSelect={onSelect}
            />
        );

        expect(dayButton(/January 10th, 2026/)).toHaveAttribute('data-range-start', 'true');
        expect(dayButton(/January 11th, 2026/)).toHaveAttribute('data-range-middle', 'true');
        expect(dayButton(/January 12th, 2026/)).toHaveAttribute('data-range-end', 'true');
    });

    it('does not select a disabled date', () => {
        const onSelect = vi.fn();

        render(
            <Calendar
                mode="single"
                defaultMonth={january2026}
                disabled={new Date(2026, 0, 20)}
                onSelect={onSelect}
            />
        );

        const disabledDay = dayButton(/January 20th, 2026/);
        expect(disabledDay).toBeDisabled();
        fireEvent.click(disabledDay);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('supports month navigation and focuses the selected date', () => {
        render(
            <Calendar
                mode="single"
                defaultMonth={january2026}
                selected={new Date(2026, 0, 15)}
                autoFocus
            />
        );

        expect(dayButton(/January 15th, 2026/)).toHaveFocus();
        fireEvent.click(screen.getByRole('button', { name: /next month/i }));
        expect(screen.getByText('February 2026')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /previous month/i }));
        expect(screen.getByText('January 2026')).toBeInTheDocument();
    });
});
