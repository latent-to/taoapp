import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TransferAlpha from '@/components/TransferAlpha';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RAO_PER_TAO } from '@/lib/subtensor-utils';
import { defaultSubnetScreenerItem } from '@/lib/utils';

const COLDKEY = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const HOTKEY = '5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj';

const state = vi.hoisted(() => ({
    stakes: [] as { netuid: number; stake: number; validator: string }[],
    // Per-subnet { total, locked, available } in alpha, as the runtime reports it.
    availability: {} as Record<number, { total: number; locked: number; available: number }>,
    availabilityCalls: 0,
    conviction: null as null | {
        lockHotkey: string;
        landingHotkey: string;
        recipientLockHotkey: string | null;
        lockedMass: number;
        conviction: number;
        survives: boolean;
    },
}));

const RECIPIENT = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
const LOCK_HOTKEY = '5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy';
const TO_HOTKEY = '5HGjWAeFDfFCWPsjFQdVV2Msvz2XtMktvgocEZcCj68kUMaw';

vi.mock('next-plausible', () => ({ usePlausible: () => vi.fn() }));

vi.mock('@/context/wallet-context', () => ({
    useWallet: () => ({
        selectedAccount: { address: COLDKEY },
        accounts: [],
        isConnected: true,
        openModal: vi.fn(),
    }),
}));

vi.mock('@/hooks/use-subtensor-api', () => ({
    useSubtensorApi: () => ({
        api: {
            call: {
                stakeInfoRuntimeApi: {
                    getStakeAvailabilityForColdkeys: async () => {
                        state.availabilityCalls += 1;
                        const rows = Object.fromEntries(
                            Object.entries(state.availability).map(([netuid, row]) => [
                                netuid,
                                {
                                    total: row.total * RAO_PER_TAO,
                                    locked: row.locked * RAO_PER_TAO,
                                    available: row.available * RAO_PER_TAO,
                                },
                            ])
                        );
                        return { toJSON: () => ({ [COLDKEY]: rows }) };
                    },
                },
            },
        },
        isConnected: true,
        reconnect: vi.fn(),
    }),
}));

vi.mock('@/context/subnet-context', async importOriginal => {
    const actual = await importOriginal<typeof import('@/context/subnet-context')>();
    return {
        ...actual,
        useSubnetContext: () => ({
            subnetScreenerItems: [
                defaultSubnetScreenerItem(),
                { ...defaultSubnetScreenerItem(), netuid: 5, subnet_name: 'Epsilon', symbol: 'ε' },
            ],
            refreshSubnets: vi.fn().mockResolvedValue(undefined),
            isRefreshing: false,
            lastUpdated: new Date(),
        }),
        useSubnetLiveRefresh: () => {},
    };
});

vi.mock('@/components/ui/subnet-logo', () => ({
    SubnetLogo: () => <span data-testid="subnet-logo" />,
}));

// One pick button per validator; the From and To selectors render in that order.
vi.mock('@/components/validators/ValidatorSelectorModal', () => ({
    ValidatorSelectorModal: ({
        validators,
        onValidatorChange,
    }: {
        validators: { hotkey: string }[];
        onValidatorChange: (hotkey: string) => void;
    }) => (
        <div data-testid="validator-selector">
            {validators.map(validator => (
                <button
                    key={validator.hotkey}
                    type="button"
                    data-testid={`pick-${validator.hotkey}`}
                    onClick={() => onValidatorChange(validator.hotkey)}
                >
                    {validator.hotkey}
                </button>
            ))}
        </div>
    ),
}));

// Radix Select needs pointer-capture APIs jsdom lacks; one button per item
// drives the same onValueChange.
vi.mock('@/components/ui/select', async () => {
    const React = await import('react');
    const SelectContext = React.createContext<(value: string) => void>(() => {});
    return {
        Select: ({
            onValueChange,
            children,
        }: {
            value: string;
            onValueChange: (value: string) => void;
            children: React.ReactNode;
        }) => (
            <SelectContext.Provider value={onValueChange}>
                <div data-testid="subnet-select">{children}</div>
            </SelectContext.Provider>
        ),
        SelectTrigger: () => null,
        SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
        SelectItem: ({ value }: { value: string }) => {
            const onValueChange = React.useContext(SelectContext);
            return (
                <button
                    type="button"
                    data-testid={`subnet-option-${value}`}
                    onClick={() => onValueChange(value)}
                >
                    {value}
                </button>
            );
        },
    };
});

vi.mock('@/lib/explorer-client', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/explorer-client')>();
    return {
        ...actual,
        fetchSubnetAlphaApyClient: vi.fn(async () => [
            {
                hotkey: TO_HOTKEY,
                timestamp: '2026-10-01T00:00:00Z',
                alpha_apy: 12,
                validator_name: 'Vali Two',
                nominated_stake: 1000,
            },
        ]),
    };
});

vi.mock('@/lib/tao-api-service', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/tao-api-service')>();
    return {
        ...actual,
        fetchValidatorIdentities: vi.fn(async () => [{ hotkey: HOTKEY, name: 'Vali' }]),
        // The To list is built from APY rows; one row lists the destination validator.
        fetchSubnetAlphaApy: vi.fn(async () => [
            {
                hotkey: TO_HOTKEY,
                timestamp: '2026-10-01T00:00:00Z',
                alpha_apy: 12,
                validator_name: 'Vali Two',
            } as unknown as import('@/types').ChartDataPoint,
        ]),
    };
});

vi.mock('@/lib/wallet-utils', () => ({
    isSignerAvailable: vi.fn(async () => true),
}));

vi.mock('@/lib/subtensor-utils', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/subtensor-utils')>();
    return {
        ...actual,
        getStakeInfoForColdkey: vi.fn(async () => state.stakes),
        getColdkeyBalance: vi.fn(async () => 1),
    };
});

vi.mock('@/lib/subtensor-locks', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/subtensor-locks')>();
    return {
        ...actual,
        getTransferConvictionOutcome: vi.fn(async () => state.conviction),
    };
});

function renderTransfer() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <TooltipProvider>
                <TransferAlpha />
            </TooltipProvider>
        </QueryClientProvider>
    );
}

async function selectSubnetFive() {
    fireEvent.click(await screen.findByTestId('subnet-option-5'));
    return screen.findByTestId('transfer-available');
}

function amountInput(): HTMLElement {
    return screen.getByPlaceholderText('0.0');
}

describe('TransferAlpha conviction locks', () => {
    beforeEach(() => {
        // The success-sound cleanup calls pause(), which jsdom does not implement.
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
        state.stakes = [{ netuid: 5, stake: 150, validator: HOTKEY }];
        state.availability = { 5: { total: 150, locked: 80, available: 70 } };
        state.availabilityCalls = 0;
    });

    it('shows the subnet lock next to the available stake, and keeps the full stake for a move', async () => {
        renderTransfer();

        const available = await selectSubnetFive();
        await waitFor(() => expect(available).toHaveTextContent('80.0000 locked on SN5'));
        expect(available).toHaveTextContent('150.0000');
        expect(screen.queryByTestId('transfer-lock-notice')).toBeNull();
    });

    it('warns how much of a coldkey transfer is locked alpha', async () => {
        renderTransfer();

        const available = await selectSubnetFive();
        await waitFor(() => expect(available).toHaveTextContent('locked'));

        fireEvent.click(screen.getByRole('button', { name: 'Move to another coldkey?' }));
        const notice = await screen.findByTestId('transfer-lock-notice');
        expect(notice).toHaveTextContent('You have 80.0000 ε locked on this subnet');
        expect(notice).toHaveTextContent('recipient must accept locked alpha');

        fireEvent.change(amountInput(), { target: { value: '70' } });
        expect(notice).toHaveTextContent('You have 80.0000 ε locked');

        fireEvent.change(amountInput(), { target: { value: '100' } });
        expect(notice).toHaveTextContent('This transfer carries 30.0000 ε of your locked alpha');

        fireEvent.change(amountInput(), { target: { value: '150' } });
        expect(notice).toHaveTextContent('This transfer carries 80.0000 ε');

        fireEvent.click(screen.getByRole('button', { name: 'Same Coldkey?' }));
        expect(screen.queryByTestId('transfer-lock-notice')).toBeNull();
    });

    async function startColdkeyTransfer(amount: string) {
        const available = await selectSubnetFive();
        await waitFor(() => expect(available).toHaveTextContent('locked'));
        fireEvent.click(screen.getByRole('button', { name: 'Move to another coldkey?' }));
        fireEvent.change(amountInput(), { target: { value: amount } });
        return screen.findByTestId('transfer-lock-notice');
    }

    async function chooseRecipientAndValidator() {
        fireEvent.change(screen.getByPlaceholderText('Enter address (5...)'), {
            target: { value: RECIPIENT },
        });
        const picks = await screen.findAllByTestId(`pick-${TO_HOTKEY}`);
        fireEvent.click(picks[picks.length - 1]);
    }

    it('states the rule until the recipient and validator are known, then that conviction is forfeited', async () => {
        state.conviction = {
            lockHotkey: LOCK_HOTKEY,
            landingHotkey: TO_HOTKEY,
            recipientLockHotkey: null,
            lockedMass: 80,
            conviction: 40,
            survives: false,
        };
        renderTransfer();

        const notice = await startColdkeyTransfer('100');
        expect(notice).toHaveTextContent('Conviction moves only when the hotkey the lock lands on');
        expect(screen.queryByTestId('transfer-conviction-forfeited')).toBeNull();

        await chooseRecipientAndValidator();
        const forfeited = await screen.findByTestId('transfer-conviction-forfeited');
        // 100 carries 30 of the 80 locked, so 30/80 of the 40 conviction.
        expect(forfeited).toHaveTextContent('Its conviction (15.0000 ε) is forfeited');
        expect(forfeited).toHaveTextContent('a different coldkey owns');
        expect(notice).not.toHaveTextContent('Conviction moves only when');
    });

    it('says the conviction moves when the landing hotkey shares the owner', async () => {
        state.conviction = {
            lockHotkey: LOCK_HOTKEY,
            landingHotkey: TO_HOTKEY,
            recipientLockHotkey: null,
            lockedMass: 80,
            conviction: 40,
            survives: true,
        };
        renderTransfer();

        await startColdkeyTransfer('150');
        await chooseRecipientAndValidator();
        const kept = await screen.findByTestId('transfer-conviction-kept');
        expect(kept).toHaveTextContent('Its conviction (40.0000 ε) moves with it');
        expect(screen.queryByTestId('transfer-conviction-forfeited')).toBeNull();
    });

    it('warns that the chain rejects locked alpha onto a hotkey other than the recipient lock', async () => {
        state.conviction = {
            lockHotkey: LOCK_HOTKEY,
            landingHotkey: LOCK_HOTKEY,
            recipientLockHotkey: LOCK_HOTKEY,
            lockedMass: 80,
            conviction: 40,
            survives: true,
        };
        renderTransfer();

        await startColdkeyTransfer('100');
        await chooseRecipientAndValidator();
        const mismatch = await screen.findByTestId('transfer-lock-hotkey-mismatch');
        expect(mismatch).toHaveTextContent('This transfer will fail');
        expect(screen.queryByTestId('transfer-conviction-kept')).toBeNull();

        // Within the unlocked alpha nothing locked moves, so the chain allows it.
        fireEvent.change(amountInput(), { target: { value: '70' } });
        expect(screen.queryByTestId('transfer-lock-hotkey-mismatch')).toBeNull();
    });

    it('says nothing about locks on a subnet without one', async () => {
        state.availability = { 5: { total: 150, locked: 0, available: 150 } };
        renderTransfer();

        const available = await selectSubnetFive();
        await waitFor(() => expect(state.availabilityCalls).toBeGreaterThan(0));
        expect(available).not.toHaveTextContent('locked');

        fireEvent.click(screen.getByRole('button', { name: 'Move to another coldkey?' }));
        fireEvent.change(amountInput(), { target: { value: '100' } });
        expect(screen.queryByTestId('transfer-lock-notice')).toBeNull();
    });
});
