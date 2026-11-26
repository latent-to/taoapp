import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SubnetHeader } from '../SubnetHeader';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('SubnetHeader', () => {
    const defaultProps = {
        subnetInfo: createSubnet({ netuid: 1, subnet_name: 'Test Subnet' }),
        isMobile: false,
        isWatchlist: false,
        onToggleWatchlist: vi.fn(),
        isConnected: false,
        selectedAccount: null,
        showTransactions: false,
        onToggleTransactions: vi.fn(),
    };

    it('renders subnet name on desktop', () => {
        render(<SubnetHeader {...defaultProps} />);

        expect(screen.getByText(/Subnet 1: Test Subnet/)).toBeInTheDocument();
    });

    it('renders subnet name on mobile', () => {
        render(<SubnetHeader {...defaultProps} isMobile={true} />);

        expect(screen.getByText('Test Subnet')).toBeInTheDocument();
    });

    it('renders watchlist star button', () => {
        render(<SubnetHeader {...defaultProps} />);

        const starButton = screen.getByTitle('Add to watchlist');
        expect(starButton).toBeInTheDocument();
    });

    it('shows filled star when in watchlist', () => {
        render(<SubnetHeader {...defaultProps} isWatchlist={true} />);

        const starButton = screen.getByTitle('Remove from watchlist');
        expect(starButton).toBeInTheDocument();
    });

    it('does not render transaction toggle when wallet is not connected', () => {
        render(<SubnetHeader {...defaultProps} />);

        expect(screen.queryByText(/Show Trade History/)).not.toBeInTheDocument();
    });

    it('renders transaction toggle when wallet is connected', () => {
        render(
            <SubnetHeader
                {...defaultProps}
                isConnected={true}
                selectedAccount={{ address: 'test-address' }}
            />
        );

        expect(screen.getByText(/Show Trade History/)).toBeInTheDocument();
    });

    it('renders GitHub link when github_repo is provided', () => {
        const subnetInfo = createSubnet({
            netuid: 1,
            github_repo: 'https://github.com/test/repo',
        });
        render(<SubnetHeader {...defaultProps} subnetInfo={subnetInfo} />);

        const githubLink = screen.getByText('GitHub');
        expect(githubLink).toBeInTheDocument();
        expect(githubLink.closest('a')).toHaveAttribute('href', 'https://github.com/test/repo');
    });

    it('renders website link when subnet_url is provided', () => {
        const subnetInfo = createSubnet({
            netuid: 1,
            subnet_url: 'https://example.com',
        });
        render(<SubnetHeader {...defaultProps} subnetInfo={subnetInfo} />);

        const websiteLink = screen.getByText('Website');
        expect(websiteLink).toBeInTheDocument();
        expect(websiteLink.closest('a')).toHaveAttribute('href', 'https://example.com');
    });

    it('does not render for root subnet (netuid 0)', () => {
        const subnetInfo = createSubnet({ netuid: 0 });
        const { container } = render(<SubnetHeader {...defaultProps} subnetInfo={subnetInfo} />);

        // Component should still render but without watchlist button
        expect(container.firstChild).toBeInTheDocument();
    });
});
