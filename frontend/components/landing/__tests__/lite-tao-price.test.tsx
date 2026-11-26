import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LiteTaoPrice } from '@/components/landing/lite-tao-price';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import type { TaoMetrics } from '@/types';

vi.mock('@/hooks/useTaoMetricsQuery', () => ({
    useTaoMetricsQuery: vi.fn(),
}));

const useTaoMetricsQueryMock = vi.mocked(useTaoMetricsQuery);

function metrics(overrides: Partial<TaoMetrics> = {}): TaoMetrics {
    return {
        timestamp: '2026-10-16T00:00:00Z',
        price: 247.32,
        market_cap: 0,
        max_supply: 0,
        circulating_supply: 0,
        total_supply: 0,
        volume_24h: 0,
        volume_change_24h: 0,
        percent_change_24h: 1.24,
        fdv: 0,
        max_block_number: 0,
        ...overrides,
    };
}

function mockQuery(overrides: Partial<ReturnType<typeof useTaoMetricsQuery>> = {}) {
    useTaoMetricsQueryMock.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: null,
        dataUpdatedAt: 0,
        ...overrides,
    } as ReturnType<typeof useTaoMetricsQuery>);
}

function renderPrice() {
    return render(
        <TooltipProvider>
            <LiteTaoPrice />
        </TooltipProvider>
    );
}

describe('LiteTaoPrice', () => {
    beforeEach(() => {
        useTaoMetricsQueryMock.mockReset();
    });

    it('renders nothing while the price is loading', () => {
        mockQuery({ isLoading: true });
        const { container } = renderPrice();

        expect(container).toBeEmptyDOMElement();
    });

    it('seeds the query with the price rendered on the server', () => {
        const seeded = metrics();
        mockQuery({ data: seeded });
        render(
            <TooltipProvider>
                <LiteTaoPrice initialMetrics={seeded} fetchedAt={123} />
            </TooltipProvider>
        );

        expect(useTaoMetricsQueryMock).toHaveBeenCalledWith({
            initialData: seeded,
            initialDataUpdatedAt: 123,
            staleTime: 30_000,
        });
    });

    it('shows the dollar price and a positive 24h change', () => {
        mockQuery({ data: metrics({ price: 1234.5, percent_change_24h: 1.2 }) });
        renderPrice();

        expect(screen.getByText('$1,234.50')).toBeInTheDocument();
        const change = screen.getByText('1.20%');
        expect(change).toHaveClass('text-emerald-400');
    });

    it('shows a loss in rose', () => {
        mockQuery({ data: metrics({ percent_change_24h: -3.2 }) });
        renderPrice();

        expect(screen.getByText('-3.20%')).toHaveClass('text-rose-400');
    });

    it('shows a flat change in neutral gray', () => {
        mockQuery({ data: metrics({ percent_change_24h: 0.004 }) });
        renderPrice();

        const change = screen.getByText('0.00%');
        expect(change).toHaveClass('text-neutral-500');
        expect(change.querySelector('svg')).toBeNull();
    });

    it('shows the shared error copy when the price never loads', () => {
        mockQuery({ error: new Error('boom') as never });
        renderPrice();

        expect(screen.getByTestId('lite-tao-price')).toHaveTextContent('Something went wrong.');
        expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
    });

    it('keeps the last price and marks it stale when a refresh fails', () => {
        mockQuery({
            data: metrics(),
            error: new Error('boom') as never,
            dataUpdatedAt: Date.parse('2026-10-16T01:02:03Z'),
        });
        renderPrice();

        expect(screen.getByText('$247.32')).toBeInTheDocument();
        expect(screen.getByText('Stale')).toBeInTheDocument();
    });
});
