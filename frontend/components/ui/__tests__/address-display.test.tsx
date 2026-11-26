import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddressDisplay, shortenAddress } from '../address-display';
import type { AddressLabel } from '@/lib/address-labels';

const mocks = vi.hoisted(() => ({ label: null as AddressLabel | null, lookup: vi.fn() }));
vi.mock('@/components/ui/address-name-tag', async importOriginal => ({
    ...(await importOriginal<typeof import('@/components/ui/address-name-tag')>()),
    useAddressLabel: (address: string) => {
        mocks.lookup(address);
        return { data: mocks.label };
    },
}));
vi.mock('@polkadot/react-identicon', () => ({
    Identicon: ({ value }: { value: string }) => <span data-testid="identicon">{value}</span>,
}));

const ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const kraken: AddressLabel = {
    address: ADDRESS,
    label: 'Kraken',
    kind: 'exchange',
    slug: 'kraken',
    image: '',
    url: '',
    source: 'curated',
    netuid: -1,
};

describe('shortenAddress', () => {
    it('keeps head and tail characters', () => {
        expect(shortenAddress(ADDRESS)).toBe('5Grwva...utQY');
        expect(shortenAddress(ADDRESS, 8, 0)).toBe('5GrwvaEF...');
        expect(shortenAddress('short')).toBe('short');
    });
});

describe('AddressDisplay', () => {
    it('shows the shortened address and links to the portfolio when unlabelled', () => {
        mocks.label = null;
        render(<AddressDisplay address={ADDRESS} />);
        const link = screen.getByRole('link');
        expect(link).toHaveAttribute('href', `/portfolio/${ADDRESS}`);
        expect(link).toHaveAttribute('title', ADDRESS);
        expect(link).toHaveTextContent('5Grwva...utQY');
        expect(screen.getByTestId('identicon')).toBeInTheDocument();
    });

    it('replaces the shortened address with the label and keeps the full address in the title', () => {
        mocks.label = kraken;
        render(<AddressDisplay address={ADDRESS} variant="hotkey" />);
        const link = screen.getByRole('link');
        expect(link).toHaveAttribute('href', `/validator/${ADDRESS}`);
        expect(link).toHaveTextContent('Kraken');
        expect(link).not.toHaveTextContent('5Grwva');
        expect(link.getAttribute('title')).toContain(ADDRESS);
        expect(link.getAttribute('title')).toContain('Exchange');
        expect(screen.queryByTestId('identicon')).not.toBeInTheDocument();
    });

    it('shows the pill beside the address in inline mode and renders plain text without a link', () => {
        mocks.label = {
            ...kraken,
            kind: 'subnet_owner',
            source: 'subnet_owner',
            netuid: 1,
            slug: '',
        };
        render(<AddressDisplay address={ADDRESS} href={null} tag="inline" head={4} tail={4} />);
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
        expect(screen.getByText('Kraken')).toBeInTheDocument();
        expect(screen.getByText('5Grw...utQY')).toBeInTheDocument();
    });

    it('never lets a self-declared identity stand in for the address', () => {
        mocks.label = {
            ...kraken,
            label: 'Binance',
            kind: 'identity',
            source: 'coldkey_identity',
            slug: '',
        };
        render(<AddressDisplay address={ADDRESS} />);
        const link = screen.getByRole('link');
        expect(link).toHaveTextContent('Binance');
        expect(link).toHaveTextContent('5Grwva...utQY');
        expect(screen.getByText('Binance').className).toContain('text-zinc-300');
    });

    it('never looks a label up when tag is none', () => {
        mocks.label = kraken;
        mocks.lookup.mockClear();
        render(<AddressDisplay address={ADDRESS} tag="none" copy />);
        expect(mocks.lookup).toHaveBeenCalledWith('');
        expect(screen.getByRole('link')).toHaveTextContent('5Grwva...utQY');
        expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    });
});
