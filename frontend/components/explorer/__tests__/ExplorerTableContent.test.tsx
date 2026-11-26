import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ExplorerTableContent, EmptyWatchlistMessage } from '../ui/ExplorerTableContent';
import type { SubnetScreenerItem } from '@/types';
import type { ColumnAndFormat } from '../utils/constants';

// Mock dnd-kit
vi.mock('@dnd-kit/core', () => ({
    DndContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    closestCenter: vi.fn(),
    KeyboardSensor: vi.fn(),
    PointerSensor: vi.fn(),
    useSensor: vi.fn(),
    useSensors: vi.fn(() => []),
}));

vi.mock('@dnd-kit/sortable', () => ({
    SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    horizontalListSortingStrategy: vi.fn(),
    sortableKeyboardCoordinates: vi.fn(),
}));

// Mock child components
vi.mock('../ui/ExplorerTableHeader', () => ({
    ExplorerTableHeader: () => <tr data-testid="explorer-table-header" />,
}));

vi.mock('../ui/ExplorerTableRow', () => ({
    ExplorerTableRow: ({ item }: { item: SubnetScreenerItem }) => (
        <tr data-testid={`explorer-table-row-${item.netuid}`} />
    ),
}));

describe('ExplorerTableContent', () => {
    const mockData: SubnetScreenerItem[] = [
        {
            netuid: 1,
            subnet_name: 'Subnet 1',
            price: 100,
            price_1d_pct_change: 5,
        } as SubnetScreenerItem,
        {
            netuid: 2,
            subnet_name: 'Subnet 2',
            price: 200,
            price_1d_pct_change: -3,
        } as SubnetScreenerItem,
    ];

    const mockColumns: ColumnAndFormat[] = [
        {
            key: 'netuid',
            label: 'Subnet',
            format: (item: SubnetScreenerItem) => <span>{item.netuid}</span>,
        },
        {
            key: 'price',
            label: 'Price',
            format: (item: SubnetScreenerItem) => <span>${item.price}</span>,
        },
    ];

    const defaultProps = {
        data: mockData,
        activeColumns: mockColumns,
        sortColumn: 'price' as keyof SubnetScreenerItem,
        sortDirection: 'desc' as const,
        onSort: vi.fn(),
        watchlist: new Set<number>(),
        toggleWatchlist: vi.fn(),
        onDragEnd: vi.fn(),
        sensors: [],
    };

    it('renders table with data', () => {
        render(<ExplorerTableContent {...defaultProps} />);

        expect(screen.getByTestId('explorer-table-header')).toBeInTheDocument();
        expect(screen.getByTestId('explorer-table-row-1')).toBeInTheDocument();
        expect(screen.getByTestId('explorer-table-row-2')).toBeInTheDocument();
    });

    it('renders empty message when data is empty and emptyMessage is provided', () => {
        render(
            <ExplorerTableContent {...defaultProps} data={[]} emptyMessage="No subnets found" />
        );

        expect(screen.getByText('No subnets found')).toBeInTheDocument();
    });

    it('renders table even with empty data when no emptyMessage is provided', () => {
        render(<ExplorerTableContent {...defaultProps} data={[]} />);

        expect(screen.getByTestId('explorer-table-header')).toBeInTheDocument();
    });

    it('applies custom minWidth', () => {
        const { container } = render(<ExplorerTableContent {...defaultProps} minWidth="1500px" />);

        const table = container.querySelector('table');
        expect(table).toHaveStyle({ minWidth: '1500px' });
    });
});

describe('EmptyWatchlistMessage', () => {
    it('renders the empty watchlist message', () => {
        render(<EmptyWatchlistMessage />);

        expect(screen.getByText('Your watchlist is empty')).toBeInTheDocument();
        expect(screen.getByText(/Click the star icon next to any subnet/)).toBeInTheDocument();
    });
});
