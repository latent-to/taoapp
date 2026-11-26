import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BasketSharesSection } from '@/components/portfolio/BasketSharesSection';
import { useBetaPortfolio } from '@/hooks/use-beta-portfolio';
import { usePortfolioSelection } from '@/context/portfolio-context';
import { useWallet } from '@/context/wallet-context';

vi.mock('@/hooks/use-beta-portfolio', () => ({ useBetaPortfolio: vi.fn() }));
vi.mock('@/context/portfolio-context', () => ({ usePortfolioSelection: vi.fn() }));
vi.mock('@/context/wallet-context', () => ({ useWallet: vi.fn() }));
vi.mock('@/hooks/useTaoMetricsQuery', () => ({
    useTaoMetricsQuery: () => ({ data: { price: 400 } }),
}));
vi.mock('@/lib/tao-api-service', () => ({
    fetchBaskets: vi.fn().mockResolvedValue([
        // raw supply: 16,717,944 owed / 2,422,890,435 = 0.69 %
        { hotkey: 'HOT1', name: 'tao.bot', shares: 2_422_890_435, display_shares: 1_000_000 },
    ]),
}));
vi.mock('@/lib/subtensor-utils', () => ({ getChainValidatorBaskets: vi.fn() }));
vi.mock('@/components/portfolio/ClaimRootDialog', () => ({ ClaimRootDialog: () => null }));
vi.mock('@/components/portfolio/StakeIntoBasketDialog', () => ({
    StakeIntoBasketDialog: () => null,
}));
vi.mock('@polkadot/react-identicon', () => ({ Identicon: () => null }));
const labels = vi.hoisted(() => new Map<string, string>());
vi.mock('@/components/ui/address-name-tag', async importOriginal => ({
    ...(await importOriginal<typeof import('@/components/ui/address-name-tag')>()),
    useAddressLabel: (address: string) => ({
        data: labels.has(address)
            ? {
                  address,
                  label: labels.get(address),
                  kind: 'validator',
                  slug: '',
                  image: '',
                  url: '',
                  source: 'validator_identity',
                  netuid: -1,
              }
            : null,
        isError: false,
    }),
}));

const UNLISTED_HOTKEY = '5HK5tp6t2S59DywmHRWPBVJeJ86T61KjurYqeooqj8sREpeN';

const useBetaPortfolioMock = vi.mocked(useBetaPortfolio);
const useSelectionMock = vi.mocked(usePortfolioSelection);
const useWalletMock = vi.mocked(useWallet);

const COLD = '5FMy9oMWqjZ8TuiFT1RWimoDV15Q6P2aaScZ6zqL1zTwDWD7';

function portfolio(overrides: Partial<ReturnType<typeof useBetaPortfolio>> = {}) {
    useBetaPortfolioMock.mockReturnValue({
        positions: [
            {
                hotkey: 'HOT1',
                beta: BigInt(16717944),
                displayBeta: 6901.1,
                displayPrice: 1.0635,
                valueRao: BigInt(7_259_505),
                spotValueRao: BigInt(7_339_398),
                provisional: false,
            },
        ],
        source: 'live',
        asOf: null,
        isLoading: false,
        isUnavailable: false,
        refetch: vi.fn() as never,
        totalValueTao: 0.007259505,
        totalSpotValueTao: 0.007339398,
        ...overrides,
    });
}

function renderSection() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <TooltipProvider>
                <BasketSharesSection />
            </TooltipProvider>
        </QueryClientProvider>
    );
}

function expandSection() {
    fireEvent.click(screen.getByRole('button', { name: /Basket shares/ }));
}

describe('BasketSharesSection', () => {
    beforeEach(() => {
        labels.clear();
        useSelectionMock.mockReturnValue({ coldkey: COLD, hideValues: false } as never);
        useWalletMock.mockReturnValue({ selectedAccount: null } as never);
    });

    it('falls back to the account label, then the shortened hotkey, for baskets without a name', async () => {
        const position = {
            hotkey: UNLISTED_HOTKEY,
            beta: BigInt(1),
            displayBeta: null,
            displayPrice: null,
            valueRao: BigInt(1),
            spotValueRao: BigInt(1),
            provisional: false,
        };
        portfolio({ positions: [position] });
        const { unmount } = renderSection();
        expandSection();
        expect(await screen.findByText('5HK5tp6t...sREpeN')).toBeInTheDocument();
        unmount();

        labels.set(UNLISTED_HOTKEY, 'Labelled Validator');
        renderSection();
        expandSection();
        expect(await screen.findByText('Labelled Validator')).toBeInTheDocument();
        expect(screen.queryByText('5HK5tp6t...sREpeN')).toBeNull();
    });

    it('renders nothing when the coldkey holds no basket shares', () => {
        portfolio({ positions: [], totalValueTao: 0, totalSpotValueTao: 0 });
        const { container } = renderSection();
        expect(container).toBeEmptyDOMElement();
    });

    it('renders nothing when both sources are unavailable', () => {
        portfolio({ positions: null, isUnavailable: true, totalValueTao: 0, totalSpotValueTao: 0 });
        const { container } = renderSection();
        expect(container).toBeEmptyDOMElement();
    });

    it('labels snapshot data and never shows raw shares as β', () => {
        portfolio({
            source: 'snapshot',
            asOf: '2026-09-17T16:00:00',
            positions: [
                {
                    hotkey: 'HOT1',
                    beta: BigInt(33_356_261),
                    displayBeta: null,
                    displayPrice: null,
                    valueRao: BigInt(14_500_000),
                    spotValueRao: BigInt(14_500_000),
                    provisional: false,
                },
            ],
            totalValueTao: 0.0145,
            totalSpotValueTao: 0.0145,
        });
        renderSection();
        expandSection();
        expect(screen.getByText(/hourly snapshot/)).toBeInTheDocument();
        expect(screen.getByText('33.36M raw')).toBeInTheDocument();
        expect(screen.queryByText(/β$/)).toBeNull();
        expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    });

    it('lists positions with sell value and disables actions for a viewed-only coldkey', async () => {
        portfolio();
        renderSection();
        expect(screen.getByText('Basket shares')).toBeInTheDocument();
        expect(screen.queryByText('tao.bot')).toBeNull();
        expandSection();
        // name resolved from the API list
        expect(await screen.findByText('tao.bot')).toBeInTheDocument();
        // share of fund = 6901.1 / 1,000,000
        expect(screen.getByText('0.69%')).toBeInTheDocument();
        // USD from the TAO price: 0.0072595 * 400
        expect(screen.getAllByText('$2.9').length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Sell' })).toBeDisabled();
    });

    it('enables actions when the connected wallet is the viewed coldkey', () => {
        portfolio();
        useWalletMock.mockReturnValue({ selectedAccount: { address: COLD } } as never);
        renderSection();
        expandSection();
        expect(screen.getByRole('button', { name: 'Sell' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled();
    });

    it('masks amounts when values are hidden', () => {
        portfolio();
        useSelectionMock.mockReturnValue({ coldkey: COLD, hideValues: true } as never);
        renderSection();
        expandSection();
        expect(screen.getAllByText('*****').length).toBeGreaterThan(0);
        expect(screen.queryByText(/0\.0073 τ/)).toBeNull();
    });
});
