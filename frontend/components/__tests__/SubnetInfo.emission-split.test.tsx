import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import SubnetInfo from '@/components/SubnetInfo';
import { TooltipProvider } from '@/components/ui/tooltip';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

vi.mock('@/context/subnet-context', () => ({
    useSubnetContext: () => ({ subnetScreenerItems: [] }),
}));
vi.mock('@/hooks/useTaoMetricsQuery', () => ({
    useTaoMetricsQuery: () => ({ data: undefined }),
}));
vi.mock('@/hooks/use-owner-payload', () => ({
    useOwnerPayload: () => ({ payload: null, additional: '', settled: true }),
}));
vi.mock('@polkadot/react-identicon', () => ({ Identicon: () => null }));
vi.mock('@/components/ui/address-name-tag', async importOriginal => ({
    ...(await importOriginal<typeof import('@/components/ui/address-name-tag')>()),
    useAddressLabel: () => ({ data: null, isError: false }),
}));

async function renderSubnet(overrides: Partial<SubnetScreenerItem>) {
    render(
        <TooltipProvider>
            <SubnetInfo
                subnetInfo={{ ...defaultSubnetScreenerItem(), netuid: 8, ...overrides }}
                registration_cost={0}
            />
        </TooltipProvider>
    );
    await screen.findByText('No name history found');
}

describe('SubnetInfo emission split', () => {
    it('shows N/A while the API does not emit the split', async () => {
        await renderSubnet({});

        expect(screen.getByTestId('emission-split')).toHaveTextContent('N/A');
        expect(screen.getByTestId('root-share')).toHaveTextContent('N/A');
        expect(screen.queryByText('capped')).toBeNull();
        expect(screen.queryByText('lease')).toBeNull();
    });

    it('renders a 0% owner share as 0%, not as N/A', async () => {
        // SN8: owner 0 / validator 50 / miner 50.
        await renderSubnet({
            owner_emission: 0,
            validator_emission: 0.5,
            miner_emission: 0.5,
            root_share: 0.0123,
            root_capped: false,
        });

        expect(screen.getByTestId('emission-split')).toHaveTextContent('0% / 50% / 50%');
        expect(screen.getByTestId('root-share')).toHaveTextContent('1.2%');
        expect(screen.queryByText('capped')).toBeNull();
    });

    it('flags the capped state and the lease floor', async () => {
        await renderSubnet({
            owner_emission: 0.33,
            validator_emission: 0.18,
            miner_emission: 0.49,
            root_share: 0.18,
            root_capped: true,
            created_via_lease: true,
        });

        expect(screen.getByTestId('emission-split')).toHaveTextContent('33% / 18% / 49%');
        expect(screen.getByTestId('root-share')).toHaveTextContent('18%');
        expect(screen.getByText('capped')).toBeInTheDocument();
        expect(screen.getByText('lease')).toBeInTheDocument();
    });
});
