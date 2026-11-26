import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SubnetMetricsBar } from '../SubnetMetricsBar';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

function taoAmount(amount: string): HTMLElement {
    return screen.getByText((_, node) => {
        if (!node?.classList.contains('font-medium')) return false;
        return (
            (node.textContent ?? '').includes(amount) &&
            node.querySelector('[aria-label="TAO"]') !== null
        );
    });
}

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('SubnetMetricsBar', () => {
    const defaultSubnet = createSubnet({
        netuid: 1,
        price: 1.5,
        circulating_market_cap_tao: 1000000,
        total_market_cap_tao: 3000000,
        total_volume_tao_1d: 50000,
        fdv_tao: 2000000,
        price_1d_pct_change: 5.5,
        net_volume_tao_24h: 10000,
    });

    const defaultProps = {
        subnetInfo: defaultSubnet,
        taoMetrics: { price: 100 },
    };

    it('renders all metrics', () => {
        render(<SubnetMetricsBar {...defaultProps} />);

        expect(screen.getByText(/Price/)).toBeInTheDocument();
        expect(screen.getByText('CMC')).toBeInTheDocument();
        expect(screen.getByText('TMC')).toBeInTheDocument();
        expect(screen.getByText(/24H Volume/)).toBeInTheDocument();
        expect(screen.getByText(/FDV/)).toBeInTheDocument();
        expect(screen.getByText(/24H %/)).toBeInTheDocument();
        expect(screen.getByText(/24H Net/)).toBeInTheDocument();
    });

    it('displays price in TAO and USD', () => {
        render(<SubnetMetricsBar {...defaultProps} />);

        expect(taoAmount('1.500000')).toBeInTheDocument();
        expect(screen.getByText(/\$150/)).toBeInTheDocument();
    });

    it('displays circulating and total market cap in TAO and USD', () => {
        render(<SubnetMetricsBar {...defaultProps} />);

        expect(taoAmount('1.00M')).toBeInTheDocument();
        expect(screen.getByText(/\$100.00M/)).toBeInTheDocument();
        expect(taoAmount('3.00M')).toBeInTheDocument();
        expect(screen.getByText(/\$300.00M/)).toBeInTheDocument();
    });

    it('shows a dash for market caps the API does not provide yet', () => {
        const subnet = createSubnet({
            ...defaultSubnet,
            circulating_market_cap_tao: null,
            total_market_cap_tao: undefined,
        });
        render(<SubnetMetricsBar subnetInfo={subnet} taoMetrics={defaultProps.taoMetrics} />);

        expect(screen.getByText('CMC').parentElement).toHaveTextContent('CMC —|$—');
        expect(
            screen.getByText('CMC').parentElement?.querySelector('[aria-label="TAO"]')
        ).toBeTruthy();
        expect(screen.getByText('TMC').parentElement).toHaveTextContent('TMC —|$—');
        expect(
            screen.getByText('TMC').parentElement?.querySelector('[aria-label="TAO"]')
        ).toBeTruthy();
    });

    it('displays positive 24H % change in green', () => {
        render(<SubnetMetricsBar {...defaultProps} />);

        const changeElement = screen.getByText(/\+5.50%/);
        expect(changeElement).toBeInTheDocument();
        expect(changeElement).toHaveClass('text-green-500');
    });

    it('displays negative 24H % change in red', () => {
        const subnet = createSubnet({
            ...defaultSubnet,
            price_1d_pct_change: -3.2,
        });
        render(<SubnetMetricsBar subnetInfo={subnet} taoMetrics={defaultProps.taoMetrics} />);

        const changeElement = screen.getByText(/-3.20%/);
        expect(changeElement).toBeInTheDocument();
        expect(changeElement).toHaveClass('text-red-500');
    });

    it('displays positive 24H Net in green', () => {
        render(<SubnetMetricsBar {...defaultProps} />);

        const netElement = taoAmount('10.00K');
        expect(netElement).toHaveTextContent('+');
        expect(netElement).toHaveClass('text-green-500');
    });

    it('displays negative 24H Net in red', () => {
        const subnet = createSubnet({
            ...defaultSubnet,
            net_volume_tao_24h: -5000,
        });
        const { container } = render(
            <SubnetMetricsBar subnetInfo={subnet} taoMetrics={defaultProps.taoMetrics} />
        );

        // Find the element containing the negative value by checking for red color class
        const redElements = container.querySelectorAll('.text-red-500');
        const hasNegativeNet = Array.from(redElements).some(
            el => el.querySelector('[aria-label="TAO"]') && el.textContent?.includes('5.00K')
        );
        expect(hasNegativeNet).toBe(true);
    });

    it('returns null for root subnet (netuid 0)', () => {
        const subnet = createSubnet({ netuid: 0 });
        const { container } = render(
            <SubnetMetricsBar subnetInfo={subnet} taoMetrics={defaultProps.taoMetrics} />
        );

        expect(container.firstChild).toBeNull();
    });

    it('handles missing taoMetrics gracefully', () => {
        render(<SubnetMetricsBar subnetInfo={defaultSubnet} taoMetrics={undefined} />);

        expect(taoAmount('1.500000')).toBeInTheDocument();
        // USD values should show "—" or be missing
        const usdElements = screen.queryAllByText(/—/);
        // Component should still render without crashing
        expect(screen.getByText(/Price/)).toBeInTheDocument();
    });
});
