import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { OwnerEditFooter } from '@/components/about/OwnerEditFooter';
import { useWallet } from '@/context/wallet-context';

vi.mock('@/context/wallet-context', () => ({ useWallet: vi.fn() }));
const useWalletMock = vi.mocked(useWallet);

function connect(address: string | null) {
    useWalletMock.mockReturnValue({
        selectedAccount: address ? { address } : null,
    } as unknown as ReturnType<typeof useWallet>);
}

describe('OwnerEditFooter', () => {
    it('never claims an on-chain source for a curated row', () => {
        connect('5Owner');
        render(<OwnerEditFooter netuid={4} ownerColdkey="5Owner" source="curated" />);
        expect(screen.getByText(/curated by tao\.app/)).toBeInTheDocument();
        expect(screen.queryByText(/rendered from its on-chain identity/)).toBeNull();
        expect(screen.getByRole('link', { name: /Publish your own/ })).toHaveAttribute(
            'href',
            '/subnet-admin/identity?netuid=4'
        );
    });

    it('tells non-owners a curated page is curated', () => {
        connect('5Someone');
        render(<OwnerEditFooter netuid={4} ownerColdkey="5Owner" source="curated" />);
        expect(screen.getByText(/curated by tao\.app/)).toBeInTheDocument();
        expect(screen.getByText(/Subnet owner\? Edit it here/)).toBeInTheDocument();
    });

    it('describes on-chain content as owner-published', () => {
        connect(null);
        render(<OwnerEditFooter netuid={4} ownerColdkey="5Owner" source="chain" />);
        expect(screen.getByText(/published by the subnet owner/)).toBeInTheDocument();
    });

    it('invites the owner to create a page when there is none', () => {
        connect('5Owner');
        render(<OwnerEditFooter netuid={4} ownerColdkey="5Owner" source="none" />);
        expect(screen.getByRole('link', { name: /Create About page/ })).toBeInTheDocument();
    });
});

describe('OwnerEditFooter in the identity tool preview', () => {
    it('renders nothing for a preview draft', () => {
        connect('5Owner');
        const { container } = render(
            <OwnerEditFooter netuid={4} ownerColdkey="5Owner" source="preview" />
        );
        expect(container).toBeEmptyDOMElement();
    });
});
