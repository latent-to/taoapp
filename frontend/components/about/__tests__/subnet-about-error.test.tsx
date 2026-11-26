import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import SubnetAbout from '@/components/about/SubnetAbout';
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

const subnet = { ...defaultSubnetScreenerItem(), netuid: 8, subnet_name: 'Vanta' };

describe('SubnetAbout load failure', () => {
    it('shows an error instead of the missing-content copy', async () => {
        render(
            <TooltipProvider>
                <SubnetAbout
                    subnetInfo={subnet}
                    initialRegistrationCost={0}
                    aboutContent={Promise.resolve({
                        status: 'error',
                        message: 'Something went wrong.',
                    })}
                    identityChanges={Promise.resolve({ status: 'ready', data: [] })}
                />
            </TooltipProvider>
        );

        expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
        expect(screen.queryByText(/available soon/)).not.toBeInTheDocument();
    });
});
