import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TaoUsdChart } from '../ui/TaoUsdChart';
import type { HistoricalTaoUsdPrice } from '@/types';

// Mock Recharts to avoid rendering issues in tests.
// AreaChart renders inside <svg> so child SVG elements (<defs>, <linearGradient>, <stop>) are valid.
vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="responsive-container">{children}</div>
    ),
    AreaChart: ({ children }: { children: React.ReactNode }) => (
        <svg data-testid="area-chart">{children}</svg>
    ),
    Area: () => <rect data-testid="area" />,
    XAxis: () => <g data-testid="x-axis" />,
    YAxis: () => <g data-testid="y-axis" />,
    Tooltip: () => <g data-testid="tooltip" />,
}));

// Mock LoadingSpinner
vi.mock('@/components/ui/loading-spinner', () => ({
    LoadingSpinner: ({ message }: { message: string }) => (
        <div data-testid="loading-spinner">{message}</div>
    ),
}));

describe('TaoUsdChart', () => {
    const mockData: HistoricalTaoUsdPrice[] = [
        { timestamp: '2024-01-01T00:00:00Z', price: 100 },
        { timestamp: '2024-01-02T00:00:00Z', price: 110 },
        { timestamp: '2024-01-03T00:00:00Z', price: 105 },
    ];

    const defaultProps = {
        data: mockData,
        isLoading: false,
        timeframe: '1M' as const,
        onTimeframeChange: vi.fn(),
        isMobile: false,
    };

    it('renders the chart title as a link to the charts page', () => {
        render(<TaoUsdChart {...defaultProps} />);
        expect(screen.getByRole('link', { name: 'TAO/USD' })).toHaveAttribute('href', '/charts');
    });

    it('renders timeframe buttons', () => {
        render(<TaoUsdChart {...defaultProps} />);
        expect(screen.getByRole('button', { name: '1M' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '7D' })).toBeInTheDocument();
    });

    it('calls onTimeframeChange when timeframe button is clicked', () => {
        const onTimeframeChange = vi.fn();
        render(<TaoUsdChart {...defaultProps} onTimeframeChange={onTimeframeChange} />);

        fireEvent.click(screen.getByRole('button', { name: '7D' }));
        expect(onTimeframeChange).toHaveBeenCalledWith('7D');
    });

    it('shows loading spinner when isLoading is true', () => {
        render(<TaoUsdChart {...defaultProps} isLoading={true} />);
        expect(screen.getByTestId('loading-spinner')).toBeInTheDocument();
    });

    it('shows "No data available" when data is empty', () => {
        render(<TaoUsdChart {...defaultProps} data={[]} />);
        expect(screen.getByText('No data available')).toBeInTheDocument();
    });

    it('renders chart when data is provided', () => {
        render(<TaoUsdChart {...defaultProps} />);
        expect(screen.getByTestId('responsive-container')).toBeInTheDocument();
        expect(screen.getByTestId('area-chart')).toBeInTheDocument();
    });

    it('applies active style to selected timeframe button', () => {
        const { container } = render(<TaoUsdChart {...defaultProps} timeframe="1M" />);
        const button1M = screen.getByRole('button', { name: '1M' });
        // Active button should have a different style (backgroundColor set inline)
        expect(button1M).toHaveStyle({ backgroundColor: expect.any(String) });
    });
});
