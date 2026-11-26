import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { formatInlineMarkdown } from '../markdown-renderer';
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

describe('formatInlineMarkdown', () => {
    it('links a detected address to its portfolio and keeps the full address visible', () => {
        mocks.label = null;
        render(<>{formatInlineMarkdown(`Top holder is ${ADDRESS} today`)}</>);
        const link = screen.getByRole('link');
        expect(link).toHaveAttribute('href', `/portfolio/${ADDRESS}`);
        expect(link).toHaveTextContent(ADDRESS);
        expect(screen.getByTestId('identicon')).toBeInTheDocument();
        expect(screen.getByText(/Top holder is/)).toBeInTheDocument();
    });

    it('shows the label beside the address and hides the identicon when asked', () => {
        mocks.label = {
            address: ADDRESS,
            label: 'Kraken',
            kind: 'exchange',
            slug: '',
            image: '',
            url: '',
            source: 'curated',
            netuid: -1,
        };
        render(<>{formatInlineMarkdown(ADDRESS, false)}</>);
        expect(screen.getByText('Kraken')).toBeInTheDocument();
        expect(screen.getByRole('link')).toHaveTextContent(ADDRESS);
        expect(screen.queryByTestId('identicon')).not.toBeInTheDocument();
    });
});
