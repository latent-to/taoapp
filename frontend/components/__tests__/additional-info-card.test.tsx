import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AdditionalInfoCard } from '@/components/SubnetInfo';
import { useOwnerPayload } from '@/hooks/use-owner-payload';

vi.mock('@/hooks/use-owner-payload', () => ({ useOwnerPayload: vi.fn() }));
const useOwnerPayloadMock = vi.mocked(useOwnerPayload);

function mockPayload(
    payload: Record<string, unknown> | null,
    settled = true,
    resolved: string | null = null
) {
    useOwnerPayloadMock.mockReturnValue({
        netuid: 4,
        payload: payload as never,
        additional: resolved,
        source: payload ? 'chain' : null,
        loading: !settled,
        settled,
    });
}

describe('AdditionalInfoCard', () => {
    it('prints plain text as before', () => {
        mockPayload(null);
        render(<AdditionalInfoCard netuid={4} additional="Some owner prose" />);
        expect(screen.getByText('ADDITIONAL INFO')).toBeInTheDocument();
        expect(screen.getByText('Some owner prose')).toBeInTheDocument();
    });

    it('renders nothing while a payload is still decoding', () => {
        mockPayload(null, false);
        const { container } = render(<AdditionalInfoCard netuid={4} additional="TAOAppv1:abc" />);
        expect(container).toBeEmptyDOMElement();
    });

    it('renders nothing for a payload with only about and links', () => {
        mockPayload({ about: { title: 'T' }, links: { x: 'https://x.com/a' } });
        const { container } = render(<AdditionalInfoCard netuid={4} additional="TAOAppv1:abc" />);
        expect(container).toBeEmptyDOMElement();
    });

    it('shows tagline and chips when the payload has them', () => {
        mockPayload({ tagline: 'Hello', category: 'data', tags: ['a'] });
        render(<AdditionalInfoCard netuid={4} additional="TAOAppv1:abc" />);
        expect(screen.getByText('Hello')).toBeInTheDocument();
        // Category chips render the formatted label, not the raw value.
        expect(screen.getByText('Data')).toBeInTheDocument();
        expect(screen.getByText('a')).toBeInTheDocument();
    });

    it('follows the chain string when the screener lags: payload → plain text', () => {
        mockPayload(null, true, 'Now plain prose');
        render(<AdditionalInfoCard netuid={4} additional="TAOAppv1:oldpayload" />);
        expect(screen.getByText('Now plain prose')).toBeInTheDocument();
        expect(screen.queryByText('TAO.app payload (could not be displayed)')).toBeNull();
    });

    it('follows the chain string when the screener lags: plain text → payload', () => {
        mockPayload({ tagline: 'From chain' }, true, 'TAOAppv1:newpayload');
        render(<AdditionalInfoCard netuid={4} additional="Old prose" />);
        expect(screen.getByText('From chain')).toBeInTheDocument();
        expect(screen.queryByText('Old prose')).toBeNull();
    });

    it('renders nothing when the resolved string is empty', () => {
        mockPayload(null, true, '');
        const { container } = render(<AdditionalInfoCard netuid={4} additional="" />);
        expect(container).toBeEmptyDOMElement();
    });

    it('explains an undecodable payload instead of printing the blob', () => {
        mockPayload(null, true, 'TAOAppv9:zzzz');
        render(<AdditionalInfoCard netuid={4} additional="TAOAppv9:zzzz" />);
        expect(screen.getByText('TAO.app payload (could not be displayed)')).toBeInTheDocument();
        expect(screen.queryByText('TAOAppv9:zzzz')).toBeNull();
    });
});
