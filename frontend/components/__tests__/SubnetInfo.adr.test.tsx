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

// SN64 on mainnet, 2026-10-28: staked / pool alone is 0.95, the API ratio
// also counts the protocol-owned alpha (issue #903).
const sn64: SubnetScreenerItem = {
    ...defaultSubnetScreenerItem(),
    netuid: 64,
    symbol: 'α',
    alpha_in: 2_976_560,
    alpha_out: 3_562_092,
    alpha_circ: 2_829_200,
    total_alpha_staked: 2_829_200,
    adr: 1.1093728834758634,
};

async function renderSubnet(subnetInfo: SubnetScreenerItem) {
    render(
        <TooltipProvider>
            <SubnetInfo subnetInfo={subnetInfo} registration_cost={0} />
        </TooltipProvider>
    );
    await screen.findByText('No name history found');
}

describe('SubnetInfo ADR', () => {
    it('shows the API ratio with two decimals, not staked / pool as a percentage', async () => {
        await renderSubnet(sn64);

        expect(screen.getByTestId('adr')).toHaveTextContent('1.11');
        expect(screen.queryByText('95.0%')).not.toBeInTheDocument();
    });

    it('shows a zero ratio as 0.00, not as unknown', async () => {
        await renderSubnet({ ...sn64, adr: 0 });

        expect(screen.getByTestId('adr')).toHaveTextContent('0.00');
    });

    it('renders N/A while the API has no ratio', async () => {
        await renderSubnet({ ...sn64, adr: null });

        expect(screen.getByTestId('adr')).toHaveTextContent('N/A');
    });
});
