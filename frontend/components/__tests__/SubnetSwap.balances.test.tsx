import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SubnetSwap from '@/components/SubnetSwap';
import { TooltipProvider } from '@/components/ui/tooltip';
import { fetchSubnetAlphaApyClient } from '@/lib/explorer-client';
import { defaultSubnetScreenerItem } from '@/lib/utils';

const HOTKEY = '5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj';
const OTHER_HOTKEY = '5D34tLnh1hA3nG3r3nL7aR7oS5nY3s3nK2mN8pQ4rT6vW8';
const TAO_BALANCE = 4.5;

const state = vi.hoisted(() => ({
    // One array for every render, like the real query's structurally shared data
    identities: {
        data: [] as { hotkey: string; name: string }[] | undefined,
        error: null as unknown,
    },
    stakes: [] as { netuid: number; stake: number; validator: string }[],
    api: {},
    reconnect: vi.fn(),
    account: {
        selectedAccount: { address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY' },
        accounts: [] as [],
        isConnected: true,
        openModal: vi.fn(),
    },
    livePrice: { price: 0.2, isStale: false, error: null },
    taoMetrics: { data: { price: 100 } },
    relayConfig: { data: undefined },
    validator: { data: '5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj' },
    context: {
        subnetScreenerItems: [] as ReturnType<typeof defaultSubnetScreenerItem>[],
        refreshSubnets: vi.fn().mockResolvedValue(undefined),
        isRefreshing: false,
        lastUpdated: new Date(),
    },
}));

vi.mock('next-plausible', () => ({ usePlausible: () => vi.fn() }));

vi.mock('@/context/wallet-context', () => ({
    useWallet: () => state.account,
}));

vi.mock('@/hooks/use-subtensor-api', () => ({
    useSubtensorApi: () => ({ api: state.api, isConnected: true, reconnect: state.reconnect }),
}));

vi.mock('@/hooks/subtensor/useSubstrateBalance', () => ({
    useSubstrateBalance: (address: string) => ({ data: address ? TAO_BALANCE : undefined }),
}));

vi.mock('@/hooks/subtensor/useLivePrice', () => ({
    useLivePrice: () => state.livePrice,
    isLivePriceLoading: () => false,
    isLivePriceFailed: () => false,
}));

vi.mock('@/hooks/useTaoMetricsQuery', () => ({
    useTaoMetricsQuery: () => state.taoMetrics,
}));

vi.mock('@/lib/relay-client', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/relay-client')>();
    return { ...actual, useRelayConfig: () => state.relayConfig };
});

vi.mock('@/context/subnet-context', async importOriginal => {
    const actual = await importOriginal<typeof import('@/context/subnet-context')>();
    return {
        ...actual,
        useSubnetContext: () => state.context,
        useSubnetLiveRefresh: () => {},
    };
});

vi.mock('@/components/ui/subnet-logo', () => ({
    SubnetLogo: () => <span data-testid="subnet-logo" />,
}));

vi.mock('@/components/validators/ValidatorSelectorModal', () => ({
    ValidatorSelectorModal: ({
        selectedValidator,
        validators,
        onValidatorChange,
    }: {
        selectedValidator: string | null;
        validators: { hotkey: string; name: string }[];
        onValidatorChange: (hotkey: string) => void;
    }) => (
        <div>
            <span data-testid="selected-validator">{selectedValidator}</span>
            {validators.map(validator => (
                <button
                    key={validator.hotkey}
                    type="button"
                    onClick={() => onValidatorChange(validator.hotkey)}
                >
                    {validator.name}
                </button>
            ))}
        </div>
    ),
}));

vi.mock('@/lib/explorer-client', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/explorer-client')>();
    return {
        ...actual,
        fetchSubnetAlphaApyClient: vi.fn(async () => []),
    };
});

vi.mock('@/lib/block-api', () => ({
    useValidatorIdentities: () => state.identities,
}));

vi.mock('@/lib/subtensor-utils', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/subtensor-utils')>();
    return {
        ...actual,
        useTaoappValidatorAddress: () => state.validator,
        getStakeInfoForColdkey: vi.fn(async () => state.stakes),
    };
});

function subnetFive() {
    return {
        ...defaultSubnetScreenerItem(),
        netuid: 5,
        subnet_name: 'Epsilon',
        symbol: 'ε',
    };
}

function renderSwap(
    liteMode = false,
    subnetInfo = liteMode ? defaultSubnetScreenerItem() : subnetFive()
) {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <TooltipProvider>
                <SubnetSwap subnetInfo={subnetInfo} liteMode={liteMode} />
            </TooltipProvider>
        </QueryClientProvider>
    );
}

function balanceRows(): HTMLElement[] {
    return [screen.getByTestId('balance-from'), screen.getByTestId('balance-to')];
}

function pickToken(side: 'From' | 'To', option: RegExp) {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${side} token:`) }));
    fireEvent.click(screen.getByRole('button', { name: option }));
}

function expectSide(row: HTMLElement, amount: string, unit: 'TAO' | 'ε') {
    expect(row).toHaveTextContent(amount);
    const mark = row.querySelector('[aria-label="TAO"]');
    if (unit === 'TAO') {
        expect(mark).not.toBeNull();
    } else {
        expect(mark).toBeNull();
        expect(row).toHaveTextContent('ε');
    }
}

function flipPair() {
    fireEvent.click(document.getElementById('swap-direction-button')!);
}

const otherValidatorApy = [
    {
        timestamp: '2026-01-01T00:00:00Z',
        hotkey: OTHER_HOTKEY,
        validator_name: 'RoundTable21',
        alpha_apy: 12,
        nominated_stake: 1000,
    },
];

describe('SubnetSwap balances', () => {
    beforeEach(() => {
        localStorage.clear();
        state.context.subnetScreenerItems = [defaultSubnetScreenerItem(), subnetFive()];
        state.stakes = [];
        state.identities = { data: [], error: null };
        vi.mocked(fetchSubnetAlphaApyClient).mockReset();
        vi.mocked(fetchSubnetAlphaApyClient).mockResolvedValue([]);
    });

    it('keeps the page subnet on one side while the other side changes', async () => {
        state.stakes = [
            { netuid: 0, stake: 2.5, validator: HOTKEY },
            { netuid: 5, stake: 1.25, validator: HOTKEY },
        ];

        renderSwap();

        await waitFor(() => {
            const [from, to] = balanceRows();
            expectSide(from, '4.500000', 'TAO');
            expectSide(to, '1.2500', 'ε');
        });

        // Flip moves the page subnet to the source. It stays there when the free side changes.
        fireEvent.click(document.getElementById('swap-direction-button')!);
        await waitFor(() => {
            const [from, to] = balanceRows();
            expectSide(from, '1.250000', 'ε');
            expectSide(to, '4.5000', 'TAO');
        });

        pickToken('To', /^Root/);
        await waitFor(() => {
            const [from, to] = balanceRows();
            expectSide(from, '1.250000', 'ε');
            expectSide(to, '2.5000', 'TAO');
        });
        expect(screen.getByRole('button', { name: 'From token: 5: Epsilon' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'To token: Root' })).toBeEnabled();
        expect(screen.getByText('SN5 % Change')).toBeInTheDocument();
    });

    it('reads stake without the identity list, so a failed identity read does not hide it', async () => {
        state.identities = { data: undefined, error: new Error('identities unavailable') };
        state.stakes = [{ netuid: 5, stake: 1.25, validator: HOTKEY }];

        renderSwap();

        await waitFor(() => expectSide(balanceRows()[1], '1.2500', 'ε'));
    });

    it('replaces the Buy, Sell, and Cross tabs while keeping the Pro details', async () => {
        renderSwap();

        expect(screen.queryByRole('button', { name: 'Buy' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Sell' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Cross' })).toBeNull();
        expect(screen.getByRole('button', { name: 'From token: TAO' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'To token: 5: Epsilon' })).toBeDisabled();
        expect(screen.getByText('Bittensor Fees')).toBeInTheDocument();
        expect(screen.getByText('SN5 % Change')).toBeInTheDocument();
        expect(screen.getByText('SN5 Net Flow/Volume')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Stake' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'From token: TAO' }));
        expect(screen.queryByRole('button', { name: '5: Epsilon' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Root' })).toBeInTheDocument();
    });

    it('moves the lock onto the new subnet when the page changes', async () => {
        const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false } },
        });
        const view = render(
            <QueryClientProvider client={queryClient}>
                <TooltipProvider>
                    <SubnetSwap subnetInfo={subnetFive()} />
                </TooltipProvider>
            </QueryClientProvider>
        );

        pickToken('From', /^Root/);
        expect(screen.getByRole('button', { name: 'From token: Root' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'To token: 5: Epsilon' })).toBeDisabled();

        view.rerender(
            <QueryClientProvider client={queryClient}>
                <TooltipProvider>
                    <SubnetSwap
                        subnetInfo={{
                            ...defaultSubnetScreenerItem(),
                            netuid: 6,
                            subnet_name: 'Zeta',
                            symbol: 'ζ',
                        }}
                    />
                </TooltipProvider>
            </QueryClientProvider>
        );

        await waitFor(() => {
            expect(screen.getByRole('button', { name: 'From token: TAO' })).toBeEnabled();
            expect(screen.getByRole('button', { name: 'To token: 6: Zeta' })).toBeDisabled();
        });
    });

    it('resets the destination validator when the other token changes', async () => {
        vi.mocked(fetchSubnetAlphaApyClient).mockResolvedValue(otherValidatorApy);

        renderSwap(true);
        fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }));

        await waitFor(() => {
            expect(screen.getByRole('button', { name: 'RoundTable21' })).toBeInTheDocument();
        });
        fireEvent.click(screen.getByRole('button', { name: 'RoundTable21' }));
        expect(screen.getByTestId('selected-validator')).toHaveTextContent(OTHER_HOTKEY);

        pickToken('To', /^5: Epsilon/);
        await waitFor(() => {
            expect(screen.getByTestId('selected-validator')).toHaveTextContent(HOTKEY);
        });
    });

    it('keeps the page subnet locked through a flip, another token, and a flip back', async () => {
        vi.mocked(fetchSubnetAlphaApyClient).mockResolvedValue(otherValidatorApy);

        renderSwap();
        fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));

        flipPair();
        pickToken('To', /^Root/);
        await waitFor(() => {
            expect(screen.getByRole('button', { name: 'RoundTable21' })).toBeInTheDocument();
        });
        fireEvent.click(screen.getByRole('button', { name: 'RoundTable21' }));
        expect(screen.getByTestId('selected-validator')).toHaveTextContent(OTHER_HOTKEY);

        flipPair();
        await waitFor(() => {
            expect(screen.getByTestId('selected-validator')).toHaveTextContent(HOTKEY);
        });
        expect(screen.getByRole('button', { name: 'From token: Root' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'To token: 5: Epsilon' })).toBeDisabled();
    });

    it('lets lite swap any token to any other token', async () => {
        renderSwap(true);

        expect(screen.getByRole('button', { name: 'From token: TAO' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'To token: Root' })).toBeEnabled();

        pickToken('To', /^5: Epsilon/);
        expect(screen.getByRole('button', { name: 'From token: TAO' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'To token: 5: Epsilon' })).toBeEnabled();
        expect(screen.queryByText('Bittensor Fees')).toBeNull();
    });

    it('shields a Root page trade once the other side is a subnet', async () => {
        renderSwap(false, defaultSubnetScreenerItem());
        fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
        const shield = () =>
            within(screen.getByText('MEV Shield').parentElement!).getByRole('checkbox');

        // TAO -> Root has no pool to shield.
        await waitFor(() => expect(shield()).toHaveAttribute('aria-checked', 'false'));

        pickToken('From', /^5: Epsilon/);
        expect(shield()).toHaveAttribute('aria-checked', 'true');

        flipPair();
        expect(screen.getByRole('button', { name: 'To token: 5: Epsilon' })).toBeEnabled();
        expect(shield()).toHaveAttribute('aria-checked', 'true');
    });

    it('swaps the two balances when the direction button is toggled', async () => {
        state.stakes = [{ netuid: 5, stake: 1.25, validator: HOTKEY }];

        renderSwap();

        await waitFor(() => {
            const [from, to] = balanceRows();
            expectSide(from, '4.500000', 'TAO');
            expectSide(to, '1.2500', 'ε');
        });

        fireEvent.click(document.getElementById('swap-direction-button')!);
        await waitFor(() => {
            const [from, to] = balanceRows();
            expectSide(from, '1.250000', 'ε');
            expectSide(to, '4.5000', 'TAO');
        });

        fireEvent.click(document.getElementById('swap-direction-button')!);
        await waitFor(() => {
            const [from, to] = balanceRows();
            expectSide(from, '4.500000', 'TAO');
            expectSide(to, '1.2500', 'ε');
        });
    });
});
