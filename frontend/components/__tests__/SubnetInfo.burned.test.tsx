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

// SN64 on mainnet, 2026-10-26. alpha_out − alpha_circ is 737K: the Burned row
// must come from alpha_burned, not from that remainder (issue #1462).
const sn64: SubnetScreenerItem = {
    ...defaultSubnetScreenerItem(),
    netuid: 64,
    symbol: 'α',
    alpha_in: 1_000_000,
    alpha_out: 3_562_092,
    alpha_circ: 2_824_965,
    total_alpha_staked: 2_824_965,
    alpha_burned: 274_208,
};

async function renderSubnet(subnetInfo: SubnetScreenerItem) {
    render(
        <TooltipProvider>
            <SubnetInfo
                subnetInfo={subnetInfo}
                registration_cost={0}
                // The holders list no longer feeds the supply figures; an
                // empty list must not zero them out.
            />
        </TooltipProvider>
    );
    await screen.findByText('No name history found');
}

describe('SubnetInfo burned alpha', () => {
    it('shows the chain burn counter, not alpha_out minus staked', async () => {
        await renderSubnet(sn64);

        expect(screen.getByText('Burned')).toBeInTheDocument();
        expect(screen.getByText('274.21K α')).toBeInTheDocument();
        expect(screen.queryByText('737.13K α')).not.toBeInTheDocument();
    });

    it('hides the Burned row while the API has no counter', async () => {
        await renderSubnet({ ...sn64, alpha_burned: null });

        expect(screen.queryByText('Burned')).not.toBeInTheDocument();
    });

    it('shows the staked total from total_alpha_staked, not the alpha_circ fallback', async () => {
        await renderSubnet(sn64);

        expect(screen.getByText('2.82M α')).toBeInTheDocument();
    });

    it('renders staked and circulating as N/A while the staked total is unknown', async () => {
        // alpha_circ falls back to alpha_out while total_alpha_staked is NULL;
        // the page must not present that fallback as the staked figure.
        await renderSubnet({ ...sn64, total_alpha_staked: null, alpha_circ: 3_562_092 });

        // alpha_out as "Users Owned", or alpha_in alone (1.00M, the pool
        // row's own figure) repeated as "Circulating".
        expect(screen.queryByText('3.56M α')).not.toBeInTheDocument();
        expect(screen.getAllByText('1.00M α')).toHaveLength(1);
        // Users Owned, Circulating and ADR.
        expect(screen.getAllByText('N/A').length).toBeGreaterThanOrEqual(3);
    });
});
