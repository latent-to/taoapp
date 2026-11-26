import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import SubnetInfo from '@/components/SubnetInfo';
import { TooltipProvider } from '@/components/ui/tooltip';
import { defaultSubnetScreenerItem } from '@/lib/utils';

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

describe('SubnetInfo volume change', () => {
    // The screener API returns percentage points, not a fractional ratio.
    it.each([
        [-14.45, '-14%'],
        [-100, '-100%'],
        [25, '+25%'],
        [125, '+125%'],
        [0, '+0%'],
    ])('renders %s percentage points as %s', async (change, expected) => {
        render(
            <TooltipProvider>
                <SubnetInfo
                    subnetInfo={{
                        ...defaultSubnetScreenerItem(),
                        netuid: 64,
                        total_volume_pct_change: change,
                    }}
                    registration_cost={0}
                />
            </TooltipProvider>
        );

        await screen.findByText('No name history found');
        expect(screen.getByTitle('24H Volume Change')).toHaveTextContent(expected);
    });

    it('shows an error when name history failed to load', async () => {
        render(
            <TooltipProvider>
                <SubnetInfo
                    subnetInfo={{ ...defaultSubnetScreenerItem(), netuid: 8 }}
                    registration_cost={0}
                    identityChanges={Promise.resolve({
                        status: 'error',
                        message: "This isn't loading right now.",
                    })}
                />
            </TooltipProvider>
        );

        expect(await screen.findByText("This isn't loading right now.")).toBeInTheDocument();
        expect(screen.queryByText('No name history found')).not.toBeInTheDocument();
    });
});
