import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TimestampCell } from '../TimestampCell';

describe('TimestampCell', () => {
    beforeEach(() => {
        vi.stubGlobal('navigator', {
            clipboard: {
                writeText: vi.fn().mockResolvedValue(undefined),
            },
        } as unknown as Navigator);
    });

    it('shows relative time and copies the ISO timestamp', async () => {
        render(<TimestampCell value={new Date('2026-07-10T00:25:14Z')} mode="relative" />);

        const button = screen.getByRole('button');
        expect(button.textContent).toMatch(/ago|min|h |d /);

        fireEvent.click(button);
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith('2026-07-10T00:25:14.000Z');
    });
});
