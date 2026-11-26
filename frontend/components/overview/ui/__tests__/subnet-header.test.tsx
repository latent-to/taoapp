import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SubnetHeader } from '@/components/overview/ui/SubnetHeader';
import { useOwnerPayload } from '@/hooks/use-owner-payload';
import type { SubnetScreenerItem } from '@/types';

vi.mock('@/components/ui/subnet-logo', () => ({
    SubnetLogo: () => <span data-testid="logo" />,
}));

vi.mock('@/hooks/use-owner-payload', () => ({
    useOwnerPayload: vi.fn(() => ({
        netuid: undefined,
        payload: null,
        additional: null,
        source: null,
        loading: false,
        settled: true,
    })),
}));

const useOwnerPayloadMock = vi.mocked(useOwnerPayload);

const subnet = {
    netuid: 4,
    subnet_name: 'Targon',
    github_repo: 'https://github.com/manifold-inc/targon',
    subnet_url: 'https://targon.com',
    discord: '',
    subnet_contact: '',
    owner_coldkey: '5Owner',
} as unknown as SubnetScreenerItem;

function renderHeader(extra: Partial<React.ComponentProps<typeof SubnetHeader>> = {}) {
    return render(
        <SubnetHeader
            subnetInfo={subnet}
            isMobile={false}
            isWatchlist={false}
            onToggleWatchlist={() => undefined}
            isConnected={false}
            selectedAccount={null}
            showTransactions={false}
            onToggleTransactions={() => undefined}
            {...extra}
        />
    );
}

describe('SubnetHeader owner payload', () => {
    it('renders the tagline and payload links from the hook', () => {
        useOwnerPayloadMock.mockReturnValue({
            payload: {
                tagline: 'Confidential compute',
                links: { x: 'https://x.com/targon', docs: 'https://docs.targon.com/' },
            },
            source: 'chain',
            additional: 'TAOAppv1:test',
            loading: false,
            settled: true,
            netuid: 4,
        });
        renderHeader();
        expect(screen.getByText('Confidential compute')).toBeInTheDocument();
        expect(screen.getByTitle('X')).toHaveAttribute('href', 'https://x.com/targon');
        expect(screen.getByTitle('Docs')).toHaveAttribute('href', 'https://docs.targon.com/');
        expect(useOwnerPayloadMock).toHaveBeenCalledWith(4);
    });

    it('uses the override and skips links already shown from the identity', () => {
        useOwnerPayloadMock.mockClear();
        renderHeader({
            ownerPayload: {
                tagline: 'Draft tagline',
                links: {
                    github: 'https://github.com/manifold-inc/targon',
                    telegram: 'https://t.me/t',
                },
            },
        });
        expect(screen.getByText('Draft tagline')).toBeInTheDocument();
        expect(screen.queryByTitle('GitHub org')).toBeNull();
        expect(screen.getByTitle('Telegram')).toBeInTheDocument();
        // Override present: the hook is disabled for this header.
        expect(useOwnerPayloadMock).toHaveBeenCalledWith(undefined);
    });

    it('shows the Manage link only for the owner', () => {
        renderHeader({ selectedAccount: { address: '5Owner' }, isConnected: true });
        expect(screen.getByTitle("Edit this subnet's on-chain identity")).toHaveAttribute(
            'href',
            '/subnet-admin/identity?netuid=4'
        );
    });
});
