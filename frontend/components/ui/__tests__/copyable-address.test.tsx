import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CopyableAddress } from '../copyable-address';
import type { AddressLabel } from '@/lib/address-labels';

const mocks = vi.hoisted(() => ({ label: null as AddressLabel | null }));
vi.mock('@/components/ui/address-name-tag', async importOriginal => ({
    ...(await importOriginal<typeof import('@/components/ui/address-name-tag')>()),
    useAddressLabel: () => ({ data: mocks.label }),
}));
vi.mock('@polkadot/react-identicon', () => ({
    Identicon: ({ value }: { value: string }) => <span data-testid="identicon">{value}</span>,
}));

const ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';

describe('CopyableAddress', () => {
    it('shows the prefix, the shortened address and copies the full address', () => {
        mocks.label = null;
        const writeText = vi.fn();
        Object.assign(navigator, { clipboard: { writeText } });
        render(<CopyableAddress label="Hotkey" address={ADDRESS} />);
        expect(screen.getByText('Hotkey:')).toBeInTheDocument();
        expect(screen.getByText('5Grwva...utQY')).toBeInTheDocument();
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Copy hotkey address' }));
        expect(writeText).toHaveBeenCalledWith(ADDRESS);
    });

    it('keeps the shortened address beside the label pill', () => {
        mocks.label = {
            address: ADDRESS,
            label: 'Kraken',
            kind: 'exchange',
            slug: 'kraken',
            image: '',
            url: '',
            source: 'curated',
            netuid: -1,
        };
        render(<CopyableAddress label="Proxy" address={ADDRESS} />);
        expect(screen.getByText('Kraken')).toBeInTheDocument();
        expect(screen.getByText('5Grwva...utQY')).toBeInTheDocument();
    });
});
