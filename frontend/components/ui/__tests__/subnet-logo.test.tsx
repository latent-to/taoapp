import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ApiPromise } from '@polkadot/api';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useSubnetIdentities } from '@/hooks/use-subnet-identities';
import { useScreenerSubnetLogo, useScreenerSubnetName } from '@/context/subnet-context';
import { logoImageSrc, normalizeLogoUrl, resetLogoLoadState } from '@/lib/logo-src';

vi.mock('@/hooks/use-subtensor-api', () => ({
    useSubtensorApi: vi.fn(),
}));

vi.mock('@/hooks/use-subnet-identities', () => ({
    useSubnetIdentities: vi.fn(),
}));

vi.mock('@/context/subnet-context', () => ({
    useScreenerSubnetName: vi.fn(() => null),
    useScreenerSubnetLogo: vi.fn(() => null),
}));

const useSubtensorApiMock = vi.mocked(useSubtensorApi);
const useSubnetIdentitiesMock = vi.mocked(useSubnetIdentities);
const useScreenerSubnetNameMock = vi.mocked(useScreenerSubnetName);
const useScreenerSubnetLogoMock = vi.mocked(useScreenerSubnetLogo);

const mockApi = {} as ApiPromise;

type TestIdentity = { subnetName?: string; logoUrl?: string };

function mockIdentities({
    cached = null,
    ...rest
}: {
    cached?: TestIdentity | null;
    fetched?: TestIdentity | null | undefined;
} = {}) {
    // Default `fetched = null` would collapse an explicit `undefined` (fetch
    // failed) into `null` (identity absent). Only default when the key is omitted.
    const fetched = 'fetched' in rest ? rest.fetched : null;
    const getCachedIdentity = vi.fn().mockReturnValue(cached);
    const getIdentity = vi.fn().mockResolvedValue(fetched);
    useSubnetIdentitiesMock.mockReturnValue({
        getCachedIdentity,
        getIdentity,
        loading: false,
    });
    return { getCachedIdentity, getIdentity };
}

function expectPlaceholder() {
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(document.querySelector('[aria-hidden="true"]')).not.toBeNull();
}

function expectNoPlaceholder() {
    expect(document.querySelector('[aria-hidden="true"]')).toBeNull();
}

describe('normalizeLogoUrl', () => {
    it('returns null for missing or blank values', () => {
        expect(normalizeLogoUrl(undefined)).toBeNull();
        expect(normalizeLogoUrl(null)).toBeNull();
        expect(normalizeLogoUrl('')).toBeNull();
        expect(normalizeLogoUrl('   ')).toBeNull();
    });

    it('keeps absolute http(s) URLs', () => {
        expect(normalizeLogoUrl('https://example.com/logo.png')).toBe(
            'https://example.com/logo.png'
        );
        expect(normalizeLogoUrl('http://example.com/logo.png')).toBe('http://example.com/logo.png');
    });

    it('prefixes protocol-relative hostnames with https', () => {
        expect(normalizeLogoUrl('cdn.example.com/logo.png')).toBe(
            'https://cdn.example.com/logo.png'
        );
        expect(normalizeLogoUrl('httpfoo.example.com/logo.png')).toBe(
            'https://httpfoo.example.com/logo.png'
        );
    });

    it('rejects values that are not URLs', () => {
        expect(normalizeLogoUrl('not a url')).toBeNull();
        expect(normalizeLogoUrl('/local/path.png')).toBeNull();
        expect(normalizeLogoUrl('httpfoo')).toBeNull();
    });

    it('rejects Next.js image optimizer URLs', () => {
        expect(
            normalizeLogoUrl(
                'https://trishool.ai/_next/image?url=%2Ftrishool-logo-small.png&w=96&q=75'
            )
        ).toBeNull();
    });
});

describe('SubnetLogo', () => {
    beforeEach(() => {
        resetLogoLoadState();
        useSubtensorApiMock.mockReturnValue({
            api: mockApi,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });
        mockIdentities();
        useScreenerSubnetNameMock.mockReturnValue(null);
        useScreenerSubnetLogoMock.mockReturnValue(null);
    });

    it('uses the supplied identicon fallback when the identity has no logo', () => {
        mockIdentities();
        render(<SubnetLogo netuid={7} fallback={<span data-testid="owner-identicon" />} />);
        expect(screen.getByTestId('owner-identicon')).toBeInTheDocument();
    });

    it('renders the static Root logo for netuid 0', () => {
        const { getIdentity } = mockIdentities();

        render(<SubnetLogo netuid={0} />);

        const img = screen.getByAltText('Subnet 0 logo');
        expect(img).toHaveAttribute('src', '/subnet-logos/root.png');
        expect(getIdentity).not.toHaveBeenCalled();
    });

    it('renders the identity logoUrl when present', async () => {
        mockIdentities({
            cached: { logoUrl: 'https://example.com/sn8.png' },
        });

        render(<SubnetLogo netuid={8} />);

        expect(screen.getByAltText('Subnet 8 logo')).toHaveAttribute(
            'src',
            logoImageSrc('https://example.com/sn8.png')
        );
        expectNoPlaceholder();
    });

    it('proxies remote logos through the image optimizer', () => {
        mockIdentities({ cached: { logoUrl: 'https://example.com/sn8.png' } });

        render(<SubnetLogo netuid={8} />);

        expect(screen.getByAltText('Subnet 8 logo').getAttribute('src')).toBe(
            '/_next/image?url=https%3A%2F%2Fexample.com%2Fsn8.png&w=64&q=75'
        );
    });

    it('retries the original URL when the optimizer request fails', () => {
        mockIdentities({ cached: { logoUrl: 'https://example.com/sn8.png' } });

        render(<SubnetLogo netuid={8} />);
        expect(screen.getByAltText('Subnet 8 logo')).toHaveAttribute(
            'src',
            logoImageSrc('https://example.com/sn8.png')
        );

        fireEvent.error(screen.getByAltText('Subnet 8 logo'));

        expect(screen.getByAltText('Subnet 8 logo')).toHaveAttribute(
            'src',
            'https://example.com/sn8.png'
        );
        expectNoPlaceholder();
    });

    it('does not request a URL that already failed on an earlier mount', () => {
        mockIdentities({ cached: { logoUrl: 'https://example.com/dead.png' } });

        const first = render(<SubnetLogo netuid={8} />);
        fireEvent.error(screen.getByAltText('Subnet 8 logo'));
        fireEvent.error(screen.getByAltText('Subnet 8 logo'));
        first.unmount();

        render(<SubnetLogo netuid={8} />);

        expect(screen.queryByAltText('Subnet 8 logo')).not.toBeInTheDocument();
        expectPlaceholder();
    });

    it('starts direct when the optimizer request already failed on an earlier mount', () => {
        mockIdentities({ cached: { logoUrl: 'https://example.com/sn8.png' } });

        const first = render(<SubnetLogo netuid={8} />);
        fireEvent.error(screen.getByAltText('Subnet 8 logo'));
        first.unmount();

        render(<SubnetLogo netuid={8} />);

        expect(screen.getByAltText('Subnet 8 logo')).toHaveAttribute(
            'src',
            'https://example.com/sn8.png'
        );
    });

    it('paints the placeholder for a logoUrl that is not a hostname', () => {
        mockIdentities({ cached: { logoUrl: 'deprecated.png' } });

        render(<SubnetLogo netuid={8} />);

        expect(screen.queryByAltText('Subnet 8 logo')).not.toBeInTheDocument();
        expectPlaceholder();
    });

    it('paints the screener logo_url before identity loads', () => {
        useSubnetIdentitiesMock.mockReturnValue({
            getCachedIdentity: vi.fn().mockReturnValue(null),
            getIdentity: vi.fn().mockReturnValue(new Promise(() => {})),
            loading: true,
        });
        useScreenerSubnetLogoMock.mockReturnValue('https://example.com/screener.png');

        render(<SubnetLogo netuid={9} />);

        expect(screen.getByAltText('Subnet 9 logo')).toHaveAttribute(
            'src',
            logoImageSrc('https://example.com/screener.png')
        );
    });

    it('prefers the identity logoUrl over the screener logo once identity resolves', async () => {
        useScreenerSubnetLogoMock.mockReturnValue('https://example.com/screener.png');
        mockIdentities({
            cached: null,
            fetched: { logoUrl: 'https://example.com/chain.png' },
        });

        render(<SubnetLogo netuid={9} />);

        await waitFor(() => {
            expect(screen.getByAltText('Subnet 9 logo')).toHaveAttribute(
                'src',
                logoImageSrc('https://example.com/chain.png')
            );
        });
    });

    it('drops the screener logo once identity resolves without a logoUrl', async () => {
        useScreenerSubnetLogoMock.mockReturnValue('https://example.com/screener.png');
        mockIdentities({ cached: null, fetched: {} });

        render(<SubnetLogo netuid={9} />);

        await waitFor(() => {
            expectPlaceholder();
        });
    });

    it('falls back to curated when the screener logo fails to load', () => {
        useSubnetIdentitiesMock.mockReturnValue({
            getCachedIdentity: vi.fn().mockReturnValue(null),
            getIdentity: vi.fn().mockReturnValue(new Promise(() => {})),
            loading: true,
        });
        useScreenerSubnetNameMock.mockReturnValue('Affine');
        useScreenerSubnetLogoMock.mockReturnValue('https://example.com/dead.png');

        render(<SubnetLogo netuid={120} />);
        fireEvent.error(screen.getByAltText('Subnet 120 logo'));
        fireEvent.error(screen.getByAltText('Subnet 120 logo'));

        expect(screen.getByAltText('Subnet 120 logo')).toHaveAttribute(
            'src',
            '/subnet-logos/affine.png'
        );
    });

    it('uses a curated logo when the identity name matches but logoUrl is missing', async () => {
        mockIdentities({
            cached: { subnetName: 'Affine' },
            fetched: { subnetName: 'Affine' },
        });

        render(<SubnetLogo netuid={120} />);

        await waitFor(() => {
            expect(screen.getByAltText('Subnet 120 logo')).toHaveAttribute(
                'src',
                '/subnet-logos/affine.png'
            );
        });
    });

    it('falls back to a curated logo when the on-chain logoUrl is broken', async () => {
        mockIdentities({
            cached: { subnetName: 'Affine', logoUrl: 'https://example.com/dead.png' },
        });

        render(<SubnetLogo netuid={120} />);

        // The optimizer request fails first, then the direct URL.
        fireEvent.error(screen.getByAltText('Subnet 120 logo'));
        fireEvent.error(screen.getByAltText('Subnet 120 logo'));

        expect(screen.getByAltText('Subnet 120 logo')).toHaveAttribute(
            'src',
            '/subnet-logos/affine.png'
        );
    });

    it('keeps the curated logo when logoUrl is a Next.js image optimizer URL', async () => {
        mockIdentities({
            cached: {
                subnetName: 'Trishool',
                logoUrl: 'https://trishool.ai/_next/image?url=%2Ftrishool-logo-small.png&w=96&q=75',
            },
            fetched: {
                subnetName: 'Trishool',
                logoUrl: 'https://trishool.ai/_next/image?url=%2Ftrishool-logo-small.png&w=96&q=75',
            },
        });

        render(<SubnetLogo netuid={23} />);

        expect(screen.getByAltText('Subnet 23 logo')).toHaveAttribute(
            'src',
            '/subnet-logos/trishool.png'
        );
    });

    it('drops the curated logo once the netuid is taken over by another identity', async () => {
        mockIdentities({
            cached: { subnetName: 'Some New Subnet' },
            fetched: { subnetName: 'Some New Subnet' },
        });

        render(<SubnetLogo netuid={120} />);

        await waitFor(() => {
            expectPlaceholder();
        });
        expect(document.querySelector('img[src="/subnet-logos/affine.png"]')).toBeNull();
    });

    it('renders an empty circle when identity has no logoUrl', async () => {
        mockIdentities({
            cached: {},
            fetched: {},
        });

        render(<SubnetLogo netuid={8} />);

        await waitFor(() => {
            expectPlaceholder();
        });
        expect(screen.queryByAltText('Subnet 8 logo')).not.toBeInTheDocument();
    });

    it('paints a curated logo from the screener name before identity loads', () => {
        const getIdentity = vi.fn().mockReturnValue(new Promise(() => {}));
        useSubnetIdentitiesMock.mockReturnValue({
            getCachedIdentity: vi.fn().mockReturnValue(null),
            getIdentity,
            loading: true,
        });
        useScreenerSubnetNameMock.mockReturnValue('Affine');

        render(<SubnetLogo netuid={120} />);

        expect(screen.getByAltText('Subnet 120 logo')).toHaveAttribute(
            'src',
            '/subnet-logos/affine.png'
        );
    });

    it('drops the screener curated logo once identity resolves to a different name', async () => {
        useScreenerSubnetNameMock.mockReturnValue('Affine');
        mockIdentities({
            cached: null,
            fetched: { subnetName: 'Some New Subnet' },
        });

        render(<SubnetLogo netuid={120} />);

        await waitFor(() => {
            expectPlaceholder();
        });
        expect(document.querySelector('img[src="/subnet-logos/affine.png"]')).toBeNull();
    });

    it('keeps the screener curated logo when identity fetch fails', async () => {
        useScreenerSubnetNameMock.mockReturnValue('Affine');
        mockIdentities({
            cached: null,
            fetched: undefined,
        });

        render(<SubnetLogo netuid={120} />);

        expect(screen.getByAltText('Subnet 120 logo')).toHaveAttribute(
            'src',
            '/subnet-logos/affine.png'
        );

        await waitFor(() => {
            expect(screen.getByAltText('Subnet 120 logo')).toHaveAttribute(
                'src',
                '/subnet-logos/affine.png'
            );
        });
        expectNoPlaceholder();
    });

    it('renders an empty circle while identity is still loading', () => {
        const getIdentity = vi.fn().mockReturnValue(new Promise(() => {}));
        useSubnetIdentitiesMock.mockReturnValue({
            getCachedIdentity: vi.fn().mockReturnValue(null),
            getIdentity,
            loading: true,
        });

        render(<SubnetLogo netuid={64} />);

        expectPlaceholder();
        expect(screen.queryByAltText('Subnet 64 logo')).not.toBeInTheDocument();
    });

    it('does not use a netuid-keyed static file when identity has no logo', async () => {
        mockIdentities({ cached: {}, fetched: {} });

        render(<SubnetLogo netuid={1} />);

        await waitFor(() => {
            expectPlaceholder();
        });
        expect(screen.queryByAltText('Subnet 1 logo')).not.toBeInTheDocument();
        expect(document.querySelector('img[src="/subnet-logos/netuid_1.png"]')).toBeNull();
        expect(document.querySelector('img[src="/subnet-logos/apex.png"]')).toBeNull();
        expect(document.querySelector('img[src="/other-logos/subnet-fallback.png"]')).toBeNull();
    });

    it('falls back to the empty circle when the identity image fails to load', async () => {
        mockIdentities({
            cached: { logoUrl: 'https://example.com/broken.png' },
        });

        render(<SubnetLogo netuid={5} />);

        fireEvent.error(screen.getByAltText('Subnet 5 logo'));
        fireEvent.error(screen.getByAltText('Subnet 5 logo'));

        expectPlaceholder();
        expect(screen.queryByAltText('Subnet 5 logo')).not.toBeInTheDocument();
    });

    it('lets className override the placeholder background and border', async () => {
        mockIdentities({ cached: {}, fetched: {} });

        const { container } = render(
            <SubnetLogo netuid={8} className="border-red-500 bg-red-500" />
        );

        await waitFor(() => {
            expectPlaceholder();
        });
        expect(container.querySelector('[aria-hidden="true"]')?.className).toContain('bg-red-500');
        expect(container.querySelector('[aria-hidden="true"]')?.className).not.toContain(
            'bg-muted/40'
        );
    });

    it('shows a fetched identity logo after cache miss', async () => {
        mockIdentities({
            cached: null,
            fetched: { logoUrl: 'https://example.com/fetched.png' },
        });

        render(<SubnetLogo netuid={12} />);

        expectPlaceholder();

        await waitFor(() => {
            expect(screen.getByAltText('Subnet 12 logo')).toHaveAttribute(
                'src',
                logoImageSrc('https://example.com/fetched.png')
            );
        });
    });
});
