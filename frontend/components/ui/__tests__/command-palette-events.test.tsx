import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from '../command-palette';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/components/ui/subnet-logo', () => ({ SubnetLogo: () => null }));

function search(query: string) {
    render(<CommandPalette isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), {
        target: { value: query },
    });
}

describe('event search', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        push.mockClear();
    });
    afterEach(() => {
        cleanup();
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it('offers both kinds and opens the block-wide event using the keyboard', () => {
        search(' 6000000-015 ');
        expect(screen.getByRole('button', { name: /Extrinsic 6000000-15/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Event 6000000-15/ })).toBeInTheDocument();
        fireEvent.keyDown(document, { key: 'ArrowDown' });
        fireEvent.keyDown(document, { key: 'Enter' });
        expect(push).toHaveBeenCalledWith('/blocks/6000000/events/15');
    });

    it('supports event indices beyond the extrinsic index limit', () => {
        search('6000000-65536');
        expect(screen.queryByRole('button', { name: /^Extrinsic / })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Event 6000000-65536/ }));
        expect(push).toHaveBeenCalledWith('/blocks/6000000/events/65536');
    });

    it.each([
        '6000000-2-1',
        '6000000--1',
        '6000000-1x',
        '9007199254740992-1',
        '1-9007199254740992',
    ])('rejects invalid event identifier %s', query => {
        search(query);
        expect(screen.queryByRole('button', { name: /^Event / })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Extrinsic / })).not.toBeInTheDocument();
    });

    it.each(['06000000-15', '6000000-000015'])('normalizes both rows for %s', query => {
        search(query);
        expect(screen.getByRole('button', { name: /Event 6000000-15/ })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Extrinsic 6000000-15/ }));
        expect(push).toHaveBeenCalledWith('/extrinsics/6000000-15');
    });

    it.each(['', 'portfolio', '7abc', '5' + 'a'.repeat(47)])(
        'hides the syntax hint for %s',
        query => {
            search(query);
            expect(screen.queryByText(/Use block-index/)).not.toBeInTheDocument();
            expect(screen.getByRole('textbox', { name: 'Search' })).not.toHaveAttribute(
                'aria-describedby'
            );
        }
    );

    it('shows the syntax hint for numeric queries', () => {
        search(' 6000000');
        expect(screen.getByText(/Use block-index/)).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Search' })).toHaveAttribute(
            'aria-describedby',
            'command-palette-syntax'
        );
    });

    it('keeps two-part identifiers as extrinsics', () => {
        search('6000000-2');
        fireEvent.keyDown(document, { key: 'Enter' });
        expect(push).toHaveBeenCalledWith('/extrinsics/6000000-2');
    });
});
