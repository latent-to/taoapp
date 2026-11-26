import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TransactionSearchInput } from '../TransactionSearchInput';

describe('TransactionSearchInput', () => {
    it('debounces committed search changes', async () => {
        vi.useFakeTimers();
        const onChange = vi.fn();
        render(
            <TransactionSearchInput
                value=""
                onChange={onChange}
                placeholder="Search sender or receiver"
                debounceMs={300}
            />
        );

        fireEvent.change(screen.getByLabelText('Search sender or receiver'), {
            target: { value: '5GTaP5' },
        });
        expect(onChange).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(300);
        expect(onChange).toHaveBeenCalledWith('5GTaP5');
        vi.useRealTimers();
    });

    it('clears immediately', () => {
        const onChange = vi.fn();
        render(
            <TransactionSearchInput
                value="5GTaP5"
                onChange={onChange}
                placeholder="Search sender or receiver"
            />
        );

        fireEvent.click(screen.getByLabelText('Clear search'));
        expect(onChange).toHaveBeenCalledWith('');
    });
});
