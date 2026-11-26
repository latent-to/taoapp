import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiteSearch } from '@/components/landing/lite-search';
import { MainLayout } from '@/components/layout/main-layout';

const nav = vi.hoisted(() => ({
    pathname: '/',
    push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
    usePathname: () => nav.pathname,
    useRouter: () => ({ push: nav.push }),
}));

vi.mock('next/dynamic', () => ({
    default: () =>
        function DynamicStub() {
            return null;
        },
}));

vi.mock('next/script', () => ({
    default: () => null,
}));

vi.mock('@/components/ui/mobile-nav', () => ({
    MobileNav: () => null,
}));

function renderLayout() {
    return render(
        <MainLayout subnetScreenerItems={[]}>
            <input aria-label="Amount" />
            <LiteSearch />
        </MainLayout>
    );
}

describe('command palette from the lite page', () => {
    beforeEach(() => {
        nav.pathname = '/';
        nav.push.mockClear();
    });

    it('opens when / is pressed and nothing is being typed', () => {
        renderLayout();

        fireEvent.keyDown(document, { key: '/' });

        expect(screen.getByTestId('command-palette-search')).toBeInTheDocument();
    });

    it('does not open when / is pressed inside an input', () => {
        renderLayout();

        screen.getByRole('textbox', { name: 'Amount' }).focus();
        fireEvent.keyDown(document, { key: '/' });

        expect(screen.queryByTestId('command-palette-search')).not.toBeInTheDocument();
    });

    it('opens from the lite search button', () => {
        renderLayout();

        fireEvent.click(screen.getByTestId('lite-search'));

        expect(screen.getByTestId('command-palette-search')).toBeInTheDocument();
    });

    it('stays closed on the pro page after a result is chosen on /', async () => {
        const { rerender } = renderLayout();

        fireEvent.keyDown(document, { key: '/' });
        fireEvent.click(screen.getByRole('button', { name: /Subnet statistics screener/ }));

        await waitFor(() => {
            expect(screen.queryByTestId('command-palette-search')).not.toBeInTheDocument();
        });
        expect(nav.push).toHaveBeenCalledWith('/explorer');

        nav.pathname = '/explorer';
        rerender(
            <MainLayout subnetScreenerItems={[]}>
                <input aria-label="Amount" />
                <LiteSearch />
            </MainLayout>
        );

        expect(screen.queryByTestId('command-palette-search')).not.toBeInTheDocument();
    });
});
