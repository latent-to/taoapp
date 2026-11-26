import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { encodeAddress } from '@polkadot/util-crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GammaHome } from '../GammaHome';
import { GammaWorkspace } from '../GammaWorkspace';
import { GammaReceiptView } from '../gamma-receipt-view';
import { GammaAdmin } from '../GammaAdmin';
import { prepareGammaReview, type GammaReview } from '@/lib/gamma-preflight';
import { createGammaFormKey } from '@/lib/gamma-operations';
import {
    GammaFeeReviewRequired,
    estimateGammaFees,
    submitGammaReview,
    resumeGammaAnnouncement,
} from '@/lib/gamma-transactions';
import { listGammaReceipts, recoverGammaReceipt, type GammaReceipt } from '@/lib/gamma-receipts';
import type { GammaDeposit, GammaHistoryEvent } from '@/lib/gamma-client';

const state = vi.hoisted(() => ({
    account: null as {
        address: string;
        signer: { address: string };
        proxy?: { forceProxyType: string; delay: number };
    } | null,
    mev: false,
    relay: true,
    setMev: vi.fn(),
    setRelay: vi.fn(),
    relayConfig: null as null | { feeRecipient: string; fee: string },
}));
vi.mock('@/context/wallet-context', () => ({
    useWallet: () => ({
        selectedAccount: state.account,
        isConnected: !!state.account,
        accounts: [],
        openModal: vi.fn(),
    }),
}));
vi.mock('@/hooks/use-subtensor-api', () => {
    const api = {};
    return { useSubtensorApi: () => ({ api, isConnected: true }) };
});
vi.mock('@/hooks/use-is-mainnet', () => ({
    useChainNetworkId: () => '0x8f9cf856bf558a14440e75569c9e58594757048d7b3a84b5d25f6bd978263105',
}));
vi.mock('@/context/subnet-context', () => ({
    useSubnetContext: () => ({ subnetScreenerItems: [] }),
}));
vi.mock('@/hooks/useGlobalSettings', () => ({
    useGlobalSettings: () => ({
        isMevShieldOn: state.mev,
        isRelayEnabled: state.relay,
        setIsMevShieldOn: state.setMev,
        setIsRelayEnabled: state.setRelay,
    }),
}));
vi.mock('@/lib/relay-client', () => ({
    relayAvailable: (data: unknown) => !!data,
    useRelayConfig: () => ({ isPending: false, data: state.relayConfig }),
}));
vi.mock('@/lib/gamma-preflight', () => ({
    prepareGammaReview: vi.fn(),
    checkGammaFunding: vi.fn(),
}));
vi.mock('@/lib/gamma-transactions', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/gamma-transactions')>()),
    GAMMA_DELAYED_ROUTE_EXPLANATION:
        'Delayed proxies require a plain announcement, a wait for the on-chain delay, then plain execution. MEV Shield and relay are unavailable for this route.',
    estimateGammaFees: vi.fn(),
    submitGammaReview: vi.fn(),
    resumeGammaAnnouncement: vi.fn(),
}));
vi.mock('@/lib/gamma-receipts', () => ({
    listGammaReceipts: vi.fn(),
    recoverGammaReceipt: vi.fn(),
}));
vi.mock('@/components/ui/address-display', () => ({
    AddressDisplay: ({ address }: { address: string }) => <span>{address}</span>,
}));
vi.mock('@/components/ui/subnet-logo', () => ({ SubnetLogo: () => null }));

const A = encodeAddress(new Uint8Array(32).fill(1));
const B = encodeAddress(new Uint8Array(32).fill(2));
const C = encodeAddress(new Uint8Array(32).fill(3));
const GENESIS = '0x8f9cf856bf558a14440e75569c9e58594757048d7b3a84b5d25f6bd978263105';
const HASH = `0x${'aa'.repeat(32)}`;
const REFERENCE = `0x${'bb'.repeat(32)}`;
const snapshot = {
    genesis_hash: GENESIS,
    block_hash: HASH,
    block_number: 150,
    network: 'Bittensor',
};
const netuid = 594;
const largeGamma = '18446744073709551615';
const deposit: GammaDeposit = {
    netuid,
    hotkey: B,
    coldkey: A,
    spender: C,
    balance: largeGamma,
    spendable: '3500000000',
    daily_spend_cap: '4000000000',
};
const service = {
    netuid,
    hotkey: B,
    spender: C,
    subnet_gamma_enabled: true,
    url: 'https://provider.example/gamma',
};
let slot: GammaDeposit | null;
let deposits: GammaDeposit[];
let events: GammaHistoryEvent[];
let historyStatus: number;
let coverage: number | null;
let listed: (typeof service)[];
const fees = [
    {
        stage: 'transaction',
        currency: 'TAO',
        payer: A,
        amountRao: BigInt(123456),
        userFunded: true,
        estimate: 'fee',
    },
] as const;

function show(ui: React.ReactNode = <GammaHome />) {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

async function choose(label: string, option: string) {
    fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
}

function change(label: string, value: string) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function makeSpendReceipt(status: GammaReceipt['status'], reference = REFERENCE): GammaReceipt {
    return {
        version: 1,
        operationId: '00000000-0000-4000-8000-000000000001',
        execution: {
            genesisHash: GENESIS,
            effectiveAccount: C,
            signer: C,
            route: 'plain',
            proxy: null,
        },
        intent: { kind: 'spend', netuid, hotkey: B, amount: BigInt(2_000_000_000), reference },
        callData: '0x0102',
        callHash: HASH,
        runtime: { specVersion: 490, transactionVersion: 1 },
        minimumGammaOut: null,
        reviewFacts: '',
        expectedOwner: A,
        fees: [],
        status,
        stages: [
            {
                stage: 'transaction',
                hash: HASH,
                nonce: '1',
                era: '0x1100',
                tip: '0',
                feeRao: '123456',
                recoveryFrom: '120',
                recoveryThrough: '155',
                blockHash: HASH,
                blockNumber: '145',
                extrinsicIndex: 7,
            },
        ],
        events:
            status === 'succeeded'
                ? [
                      {
                          section: 'subtensorModule',
                          method: 'GammaSpent',
                          fields: {
                              amount: '2000000000',
                              hotkey: B,
                              coldkey: A,
                              netuid: String(netuid),
                              spender: C,
                              reference,
                          },
                      },
                  ]
                : [],
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    state.account = { address: A, signer: { address: A } };
    state.mev = false;
    state.relay = true;
    state.relayConfig = null;
    slot = null;
    deposits = [];
    events = [];
    coverage = 145;
    historyStatus = 200;
    listed = [service];
    vi.mocked(listGammaReceipts).mockReturnValue([]);
    vi.mocked(estimateGammaFees).mockResolvedValue([...fees]);
    vi.mocked(prepareGammaReview).mockImplementation(async (_api, _client, execution, intent) => {
        const details =
            intent.kind === 'mint'
                ? {
                      kind: 'mint',
                      quote: { gamma_out: '2900000000' },
                      deposit: slot,
                      terms: { spender: C, dailySpendCap: BigInt(3_000_000_000) },
                      existingCapUnguarded: false,
                  }
                : intent.kind === 'move'
                  ? {
                        kind: 'move',
                        origin: deposit,
                        destination: null,
                        destinationTerms: { spender: C, dailySpendCap: BigInt(4_000_000_000) },
                        estimatedAmount: intent.amount,
                        estimatedOriginCloses: false,
                    }
                  : { kind: 'deposit', deposit };
        return {
            formKey: createGammaFormKey(execution, intent),
            execution,
            intent,
            details,
            call:
                intent.kind === 'mint' ? { ...intent, minGammaOut: BigInt(2_800_000_000) } : intent,
        } as GammaReview;
    });
    vi.stubGlobal(
        'fetch',
        vi.fn(async (path: string) => {
            if (path.startsWith('/api/v1/gamma/services?'))
                return Response.json({
                    snapshot,
                    gamma_enabled: true,
                    subnets: [
                        { netuid, subnet_gamma_enabled: true },
                        { netuid: 0, subnet_gamma_enabled: false },
                    ],
                    services: listed,
                });
            if (path.startsWith('/api/v1/gamma/deposit?'))
                return Response.json({ snapshot, deposit: slot });
            if (path.startsWith('/api/v1/gamma/deposits?'))
                return Response.json({ snapshot, deposits });
            if (path.startsWith('/api/v1/gamma/history?'))
                return Response.json(
                    {
                        snapshot,
                        coverage: { source: 'indexed', observed_through: coverage },
                        events,
                        next_cursor: null,
                    },
                    { status: historyStatus }
                );
            throw new Error(`Unexpected fetch ${path}`);
        })
    );
    // Radix Select scrolls the active option into view on keyboard opening.
    Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('Gamma dashboard', () => {
    const close = { kind: 'close' as const, hotkey: B, netuid };
    function simpleWorkspace() {
        return (
            <GammaWorkspace at={{ genesisHash: GENESIS }} network="Bittensor testnet">
                {controls => (
                    <>
                        <button
                            disabled={controls.isPending(close)}
                            onClick={() => controls.review(() => close)}
                        >
                            Review test action
                        </button>
                        {controls.receipts.map(receipt => (
                            <GammaReceiptView
                                key={receipt.operationId}
                                receipt={receipt}
                                retry={() => controls.checkStatus(receipt)}
                            />
                        ))}
                    </>
                )}
            </GammaWorkspace>
        );
    }
    it('shows the full reviewed relay recipient together with its exact payment', async () => {
        state.mev = true;
        state.relayConfig = { feeRecipient: C, fee: '12345678901234567' };
        vi.mocked(estimateGammaFees).mockResolvedValue([
            ...fees,
            {
                ...fees[0],
                stage: 'relayPayment',
                amountRao: BigInt(state.relayConfig.fee),
                estimate: 'payment',
            },
        ]);
        vi.mocked(submitGammaReview).mockImplementation(async (_api, _client, review) => ({
            ...makeSpendReceipt('succeeded'),
            execution: review.execution,
            intent: review.intent,
        }));
        show(simpleWorkspace());
        fireEvent.click(screen.getByRole('button', { name: 'Review test action' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('Relay payment recipient').parentElement).toHaveTextContent(
            C
        );
        expect(within(dialog).getByText(/12345678.901234567 TAO/)).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm in wallet' }));
        await waitFor(() => expect(submitGammaReview).toHaveBeenCalledTimes(1));
        expect(vi.mocked(submitGammaReview).mock.calls[0][2].execution).toMatchObject({
            route: 'relay',
            relay: { recipient: C, amountRao: BigInt('12345678901234567') },
        });
    });
    it.each([false, true])(
        'requires an explicit second confirmation for updated fees (already announced: %s)',
        async delayed => {
            if (delayed)
                state.account = {
                    address: A,
                    signer: { address: A },
                    proxy: { forceProxyType: 'Any', delay: 3 },
                };
            let receipt: GammaReceipt;
            vi.mocked(submitGammaReview).mockImplementationOnce(
                async (_api, _client, review, options) => {
                    receipt = {
                        ...makeSpendReceipt(delayed ? 'announced' : 'prepared'),
                        execution: review.execution,
                        intent: review.intent,
                        stages: [],
                    };
                    if (delayed)
                        receipt.stages = [
                            { ...makeSpendReceipt('announced').stages[0], stage: 'announcement' },
                        ];
                    vi.mocked(listGammaReceipts).mockReturnValue([receipt]);
                    options.onReceipt?.(receipt);
                    throw new GammaFeeReviewRequired(
                        review,
                        [
                            {
                                ...fees[0],
                                stage: delayed ? 'execution' : 'transaction',
                                amountRao: BigInt(123494),
                            },
                        ],
                        receipt.operationId,
                        delayed ? 'execution' : 'transaction'
                    );
                }
            );
            vi.mocked(submitGammaReview).mockImplementation(async () => ({
                ...receipt,
                status: 'succeeded',
            }));
            vi.mocked(resumeGammaAnnouncement).mockImplementation(async () => ({
                ...receipt,
                status: 'succeeded',
            }));
            show(simpleWorkspace());
            fireEvent.click(screen.getByRole('button', { name: 'Review test action' }));
            const dialog = await screen.findByRole('dialog');
            fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm in wallet' }));
            expect(await within(dialog).findByText(/Fee estimate changed/)).toBeInTheDocument();
            expect(within(dialog).getByText(/0.000123494 TAO/)).toBeInTheDocument();
            expect(submitGammaReview).toHaveBeenCalledTimes(1);
            expect(resumeGammaAnnouncement).not.toHaveBeenCalled();
            if (delayed)
                expect(
                    within(dialog).getByText(/announcement fee was already paid/)
                ).toBeInTheDocument();
            fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm in wallet' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
            if (delayed) {
                expect(submitGammaReview).toHaveBeenCalledTimes(1);
                expect(resumeGammaAnnouncement).toHaveBeenCalledTimes(1);
                expect(
                    vi.mocked(resumeGammaAnnouncement).mock.calls[0][3].feeReview?.fees[0].amountRao
                ).toBe(BigInt(123494));
            } else {
                expect(submitGammaReview).toHaveBeenCalledTimes(2);
                expect(
                    vi.mocked(submitGammaReview).mock.calls[1][3].reviewedFees[0].amountRao
                ).toBe(BigInt(123494));
            }
        }
    );
    it('preserves earlier signed evidence instead of enabling a fresh submission after a later-stage fee change', async () => {
        vi.mocked(submitGammaReview).mockImplementationOnce(
            async (_api, _client, review, options) => {
                const pending = {
                    ...makeSpendReceipt('pending'),
                    intent: close,
                    execution: review.execution,
                };
                pending.stages[0].stage = 'mevInner';
                vi.mocked(listGammaReceipts).mockReturnValue([pending]);
                options.onReceipt?.(pending);
                throw new GammaFeeReviewRequired(
                    review,
                    [...fees],
                    pending.operationId,
                    'mevOuter'
                );
            }
        );
        show(simpleWorkspace());
        fireEvent.click(screen.getByRole('button', { name: 'Review test action' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm in wallet' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.getByRole('button', { name: 'Review test action' })).toBeDisabled();
        expect(screen.getAllByRole('button', { name: 'Check status' }).length).toBeGreaterThan(0);
        expect(submitGammaReview).toHaveBeenCalledTimes(1);
        expect(resumeGammaAnnouncement).not.toHaveBeenCalled();
        expect(vi.mocked(listGammaReceipts)()[0].stages[0].stage).toBe('mevInner');
    });
    it('offers repeated status checks for a missing announcement and keeps a conflicting action blocked', async () => {
        const receipt = {
            ...makeSpendReceipt('announced'),
            intent: close,
            execution: { ...makeSpendReceipt('announced').execution, effectiveAccount: A },
        };
        receipt.stages[0].stage = 'announcement';
        vi.mocked(listGammaReceipts).mockReturnValue([receipt]);
        vi.mocked(recoverGammaReceipt).mockImplementation(async () => {
            const missing = {
                ...receipt,
                status: 'unknown' as const,
                announcementState: 'missing' as const,
            };
            vi.mocked(listGammaReceipts).mockReturnValue([missing]);
            return missing;
        });
        show(simpleWorkspace());
        fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
        await screen.findAllByText(/original announcement is no longer present/);
        expect(screen.queryByRole('link', { name: /Wallet/ })).toBeNull();
        expect(screen.getByRole('button', { name: 'Review test action' })).toBeDisabled();
        fireEvent.click(screen.getAllByRole('button', { name: 'Check status' })[0]);
        await waitFor(() => expect(recoverGammaReceipt).toHaveBeenCalledTimes(2));
        expect(submitGammaReview).not.toHaveBeenCalled();
        expect(resumeGammaAnnouncement).not.toHaveBeenCalled();
    });
    it('opens the on-chain provider link safely and reviews a separate-hotkey stake Mint', async () => {
        show();
        const link = await screen.findByRole('link', { name: /provider.example/ });
        expect(link).toHaveAttribute('href', service.url);
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        fireEvent.click(screen.getByRole('button', { name: 'Mint for this subnet' }));
        expect(screen.getByText(/do not need another key/)).toBeInTheDocument();
        await choose('Deposit address (hotkey)', 'Use another public hotkey');
        change('Public deposit hotkey', B);
        await screen.findByRole('combobox', { name: 'Funding source' });
        await choose('Funding source', 'Existing alpha stake');
        change('Source stake hotkey', A);
        change('Maximum alpha to use', '3.000000001');
        await choose('Spending cap', 'Finite cap');
        change('Cap in Gamma', '3');
        fireEvent.click(screen.getByRole('button', { name: 'Review Mint' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('3.000000001 alpha')).toBeInTheDocument();
        expect(within(dialog).getByText('2.8 Gamma')).toBeInTheDocument();
        expect(within(dialog).getByText(/0.000123456 TAO/)).toBeInTheDocument();
        expect(within(dialog).getByText(/Minting is irreversible/)).toBeInTheDocument();
        expect(vi.mocked(prepareGammaReview).mock.calls[0][3]).toMatchObject({
            kind: 'mint',
            source: 'stake',
            hotkey: B,
            sourceStakeHotkey: A,
            amount: BigInt(3_000_000_001),
            slippageBps: 50,
            terms: {
                kind: 'new',
                spender: C,
                cap: { kind: 'finite', amount: BigInt(3_000_000_000) },
            },
        });
        fireEvent.keyDown(dialog, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(submitGammaReview).not.toHaveBeenCalled();
    });

    it('permits a listing-free self Mint, requires an explicit cap, and rejects rounded precision', async () => {
        listed = [];
        show();
        fireEvent.click(await screen.findByRole('button', { name: 'Mint Gamma' }));
        await choose('Subnet', 'SN594');
        await screen.findByRole('textbox', { name: 'Maximum TAO to use' });
        change('Maximum TAO to use', '0.1000000001');
        change('Spender address', C);
        expect(screen.getByRole('button', { name: 'Review Mint' })).toBeDisabled();
        await choose('Spending cap', 'Paused');
        fireEvent.click(screen.getByRole('button', { name: 'Review Mint' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('up to nine decimal places');
        expect(prepareGammaReview).not.toHaveBeenCalled();
        change('Maximum TAO to use', '0.100000001');
        fireEvent.click(screen.getByRole('button', { name: 'Review Mint' }));
        await screen.findByRole('dialog');
        expect(vi.mocked(prepareGammaReview).mock.calls[0][3]).toMatchObject({
            kind: 'mint',
            hotkey: A,
            source: 'tao',
            amount: BigInt(100_000_001),
            terms: { cap: { kind: 'paused' }, spender: C },
        });
    });

    it('shows the exact deposit balance separately and reviews a top-up with existing terms', async () => {
        deposits = [deposit];
        slot = deposit;
        show();
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'My deposits' }), { button: 0 });
        expect(await screen.findByText('18446744073.709551615 Gamma')).toBeInTheDocument();
        expect(screen.getByText('3.5 Gamma')).toBeInTheDocument();
        expect(screen.getByText('4 Gamma')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Close deposit' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Top up' }));
        await screen.findByRole('textbox', { name: 'Maximum TAO to use' });
        expect(screen.queryByRole('textbox', { name: 'Spender address' })).toBeNull();
        expect(screen.queryByRole('combobox', { name: 'Spending cap' })).toBeNull();
        change('Maximum TAO to use', '1');
        fireEvent.click(screen.getByRole('button', { name: 'Review top-up' }));
        await screen.findByRole('dialog');
        expect(vi.mocked(prepareGammaReview).mock.calls[0][3]).toMatchObject({
            kind: 'mint',
            netuid,
            hotkey: B,
            terms: { kind: 'existing', spender: C, dailySpendCap: BigInt(4_000_000_000) },
        });
    });

    it('keeps a Spend reference through review and only reads after a signed unknown outcome', async () => {
        state.account = { address: C, signer: { address: C } };
        slot = deposit;
        let reject!: (error: Error) => void;
        vi.mocked(submitGammaReview).mockImplementation((_api, _client, review, options) => {
            if (review.intent.kind !== 'spend') throw new Error('Expected Spend');
            const receipt = makeSpendReceipt('unknown', review.intent.reference);
            vi.mocked(listGammaReceipts).mockReturnValue([receipt]);
            options.onReceipt?.(receipt);
            return new Promise((_resolve, fail) => {
                reject = fail;
            });
        });
        vi.mocked(recoverGammaReceipt).mockImplementation(async (_api, receipt) => {
            const resolved = makeSpendReceipt(
                'succeeded',
                receipt.intent.kind === 'spend' ? receipt.intent.reference : REFERENCE
            );
            vi.mocked(listGammaReceipts).mockReturnValue([resolved]);
            return resolved;
        });
        show();
        fireEvent.click(screen.getByRole('button', { name: 'Spend Gamma' }));
        change('NetUID', String(netuid));
        change('Deposit hotkey', B);
        fireEvent.click(screen.getByRole('button', { name: 'Look up deposit' }));
        await screen.findByRole('textbox', { name: 'Amount to spend (Gamma)' });
        change('Amount to spend (Gamma)', '2');
        fireEvent.click(screen.getByRole('button', { name: 'Review Spend' }));
        let dialog = await screen.findByRole('dialog');
        const reference = within(dialog).getByText(/^0x[0-9a-f]{64}$/).textContent;
        fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
        fireEvent.click(screen.getByRole('button', { name: 'Review Spend' }));
        dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText(reference!)).toBeInTheDocument();
        const confirm = within(dialog).getByRole('button', { name: 'Confirm in wallet' });
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        expect(submitGammaReview).toHaveBeenCalledTimes(1);
        await act(async () => reject(new Error('Timeout')));
        expect(screen.getByText('Outcome unknown')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Review Spend' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
        expect(await screen.findByText('2 Gamma spent.')).toBeInTheDocument();
        expect(recoverGammaReceipt).toHaveBeenCalledTimes(1);
        expect(submitGammaReview).toHaveBeenCalledTimes(1);
    });

    it('renders the actual finalized Mint debit and then opens My deposits', async () => {
        deposits = [deposit];
        vi.mocked(submitGammaReview).mockImplementation(
            async (_api, _client, review): Promise<GammaReceipt> => ({
                ...makeSpendReceipt('succeeded'),
                execution: review.execution,
                intent: review.intent,
                events: [
                    {
                        section: 'subtensorModule',
                        method: 'GammaMinted',
                        fields: { gamma: '2810000000', tao: '95000000' },
                    },
                ],
            })
        );
        show();
        fireEvent.click(await screen.findByRole('button', { name: 'Mint for this subnet' }));
        await screen.findByRole('textbox', { name: 'Maximum TAO to use' });
        change('Maximum TAO to use', '0.1');
        await choose('Spending cap', 'Uncapped');
        fireEvent.click(screen.getByRole('button', { name: 'Review Mint' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('0.1 TAO')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm in wallet' }));
        expect(await screen.findByText('2.81 Gamma minted. 0.095 TAO used.')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'My deposits' })).toHaveAttribute(
            'aria-selected',
            'true'
        );
    });

    it('renders the actual moved amount and source close from finalized events', async () => {
        deposits = [deposit];
        slot = deposit;
        vi.mocked(submitGammaReview).mockImplementation(
            async (_api, _client, review): Promise<GammaReceipt> => ({
                ...makeSpendReceipt('succeeded'),
                execution: review.execution,
                intent: review.intent,
                events: [
                    {
                        section: 'subtensorModule',
                        method: 'GammaMoved',
                        fields: {
                            amount: '2100000000',
                            originhotkey: B,
                            destinationhotkey: C,
                            netuid: String(netuid),
                            coldkey: A,
                        },
                    },
                    {
                        section: 'subtensorModule',
                        method: 'GammaDepositClosed',
                        fields: { hotkey: B, netuid: String(netuid), coldkey: A },
                    },
                ],
            })
        );
        show();
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'My deposits' }), { button: 0 });
        fireEvent.click(await screen.findByRole('button', { name: 'Move Gamma' }));
        change('Destination hotkey', C);
        change('Move up to (Gamma)', '3.1');
        fireEvent.click(screen.getByRole('button', { name: 'Review Move' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm in wallet' }));
        expect(
            await screen.findByText('2.1 Gamma moved. The source deposit closed.')
        ).toBeInTheDocument();
        expect(vi.mocked(prepareGammaReview).mock.calls[0][3]).toMatchObject({
            kind: 'move',
            netuid,
            hotkey: B,
            destinationHotkey: C,
            amount: BigInt(3_100_000_000),
        });
    });

    it('shows finalized skipped Spend without presenting it as a debit or a retry', async () => {
        state.account = { address: C, signer: { address: C } };
        vi.mocked(listGammaReceipts).mockReturnValue([makeSpendReceipt('skipped')]);
        show();
        fireEvent.click(screen.getByRole('button', { name: 'Spend Gamma' }));
        expect(await screen.findByText('Spend skipped')).toBeInTheDocument();
        expect(screen.getByText('No Gamma was spent.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    });

    it('blocks a reviewed call when the signer account changes', async () => {
        const { rerender } = show();
        fireEvent.click(await screen.findByRole('button', { name: 'Mint for this subnet' }));
        await screen.findByRole('textbox', { name: 'Maximum TAO to use' });
        change('Maximum TAO to use', '0.1');
        await choose('Spending cap', 'Uncapped');
        fireEvent.click(screen.getByRole('button', { name: 'Review Mint' }));
        const dialog = await screen.findByRole('dialog');
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        state.account = { address: C, signer: { address: C } };
        rerender(
            <QueryClientProvider client={client}>
                <GammaHome />
            </QueryClientProvider>
        );
        expect(within(dialog).getByRole('alert')).toHaveTextContent(
            'wallet, network or route changed'
        );
        expect(within(dialog).getByRole('button', { name: 'Confirm in wallet' })).toBeDisabled();
        expect(submitGammaReview).not.toHaveBeenCalled();
    });

    it('reports indexed outage separately from an empty account', async () => {
        historyStatus = 503;
        vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
        show();
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }), { button: 0 });
        expect(await screen.findByRole('alert')).toHaveTextContent('Indexed activity unavailable');
        expect(screen.queryByText(/No indexed Gamma activity/)).toBeNull();
    });

    it('deduplicates a local receipt only at its actual indexed transaction location and includes emissions', async () => {
        state.account = { address: C, signer: { address: C } };
        vi.mocked(listGammaReceipts).mockReturnValue([makeSpendReceipt('succeeded')]);
        const row = {
            event_name: 'GammaSpent' as const,
            reference: REFERENCE,
            spender: C,
            gamma_amount: '2000000000',
            netuid,
            hotkey: B,
            coldkey: C,
            block: 145,
            extrinsic_idx: 6,
            event_idx: 10,
            timestamp: '2026-11-13T00:00:00Z',
        };
        events = [
            row,
            {
                ...row,
                event_name: 'GammaEmissionMinted',
                source_netuid: 609,
                tao_rao: '0',
                alpha_burned: '5',
                alpha_sold: '5',
                valuation_rao: '5',
                event_idx: 11,
            },
        ];
        show();
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }), { button: 0 });
        expect(await screen.findByText('Gamma emission credit · SN594')).toBeInTheDocument();
        expect(screen.getByText('2 Gamma spent.')).toBeInTheDocument();
        expect(screen.getByText(/Recent activity may still be missing/)).toBeInTheDocument();
        // A Spend made by this connected owner is subsequently observed at the exact location.
        events = [...events, { ...row, extrinsic_idx: 7, event_idx: 12 }];
        vi.mocked(listGammaReceipts).mockReturnValue([
            { ...makeSpendReceipt('succeeded'), expectedOwner: C },
        ]);
        act(() => window.dispatchEvent(new Event('focus')));
        fireEvent.click(screen.getByRole('button', { name: 'Refresh activity' }));
        await waitFor(() => expect(screen.queryByText('2 Gamma spent.')).toBeNull());
        expect(screen.getAllByText('Spent Gamma · SN594')).toHaveLength(2);
    });

    function adminReceipt(status: GammaReceipt['status']): GammaReceipt {
        const base = makeSpendReceipt('succeeded');
        return {
            ...base,
            status,
            execution: { ...base.execution, effectiveAccount: A, signer: A },
            intent: { kind: 'setEnabled', netuid, enabled: true },
            events: [],
        };
    }

    it.each(['succeeded', 'skipped', 'failed', 'expired'] as const)(
        'leaves a %s Subnet Admin receipt to the admin page, off both /gamma lists',
        async status => {
            vi.mocked(listGammaReceipts).mockReturnValue([adminReceipt(status)]);
            show();
            fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }), { button: 0 });
            expect(await screen.findByText(/Index observed through block/)).toBeInTheDocument();
            expect(screen.queryByText('Change subnet Gamma setting')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Spend Gamma' }));
            expect(screen.getByRole('region', { name: 'Spend Gamma' })).toBeInTheDocument();
            expect(screen.queryByText('Change subnet Gamma setting')).toBeNull();

            cleanup();
            show(<GammaAdmin />);
            expect(await screen.findByText('Change subnet Gamma setting')).toBeInTheDocument();
        }
    );

    it('keeps an unresolved Subnet Admin receipt on /gamma so it can be checked', async () => {
        vi.mocked(listGammaReceipts).mockReturnValue([adminReceipt('unknown')]);
        show();
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }), { button: 0 });
        expect(await screen.findByText('Change subnet Gamma setting')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Spend Gamma' }));
        expect(screen.getByText('Change subnet Gamma setting')).toBeInTheDocument();
    });

    it('does not submit while another tab holds the account submission lock', async () => {
        const held = new Set([`gamma-submission:${GENESIS}:${A}`]);
        const request = vi.fn(
            async (
                name: string,
                _options: { ifAvailable: boolean },
                run: (lock: { name: string } | null) => Promise<boolean>
            ) => run(held.has(name) ? null : { name })
        );
        vi.stubGlobal('navigator', { ...navigator, locks: { request } });
        show(simpleWorkspace());
        fireEvent.click(screen.getByRole('button', { name: 'Review test action' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm in wallet' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('already in progress');
        expect(submitGammaReview).not.toHaveBeenCalled();

        held.clear();
        vi.mocked(submitGammaReview).mockResolvedValue(makeSpendReceipt('succeeded'));
        fireEvent.click(screen.getByRole('button', { name: 'Review test action' }));
        fireEvent.click(
            within(await screen.findByRole('dialog')).getByRole('button', {
                name: 'Confirm in wallet',
            })
        );
        await waitFor(() => expect(submitGammaReview).toHaveBeenCalledTimes(1));
        expect(request).toHaveBeenLastCalledWith(
            `gamma-submission:${GENESIS}:${A}`,
            { ifAvailable: true },
            expect.any(Function)
        );
    });

    it('blocks review instead of falling back to MEV when the relay recipient is malformed', async () => {
        state.mev = true;
        state.relayConfig = { feeRecipient: 'not-an-address', fee: '1' };
        show(simpleWorkspace());
        expect(screen.getByRole('status')).toHaveTextContent('Relay is unavailable');
        fireEvent.click(screen.getByRole('button', { name: 'Review test action' }));
        expect(prepareGammaReview).not.toHaveBeenCalled();
    });

    it('reloads every activity page at the new head after a refresh', async () => {
        const OLD = `0x${'c1'.repeat(32)}`;
        const NEW = `0x${'c2'.repeat(32)}`;
        let head = OLD;
        const row = {
            event_name: 'GammaSpent' as const,
            reference: REFERENCE,
            spender: C,
            gamma_amount: '2000000000',
            netuid,
            hotkey: B,
            coldkey: A,
            block: 140,
            extrinsic_idx: 1,
            event_idx: 1,
            timestamp: '2026-11-13T00:00:00Z',
        };
        const requests: URLSearchParams[] = [];
        const services = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation(async (input, init) => {
            const path = String(input);
            if (!path.startsWith('/api/v1/gamma/history?')) return services(input, init);
            const query = new URLSearchParams(path.split('?')[1]);
            requests.push(query);
            const cursor = query.get('cursor');
            return Response.json({
                snapshot: { ...snapshot, block_hash: query.get('block_hash') ?? head },
                coverage: { source: 'indexed', observed_through: 150 },
                events: [cursor ? { ...row, block: 130 } : row],
                next_cursor: cursor ? null : `all:150:140:1:${head}`,
            });
        });
        show();
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }), { button: 0 });
        fireEvent.click(await screen.findByRole('button', { name: 'Load more activity' }));
        await waitFor(() => expect(screen.getAllByText('Spent Gamma · SN594')).toHaveLength(2));
        expect(requests[1].get('block_hash')).toBe(OLD);

        head = NEW;
        requests.length = 0;
        fireEvent.click(screen.getByRole('button', { name: 'Refresh activity' }));
        await waitFor(() => expect(requests).toHaveLength(2));
        expect(requests[0].get('block_hash')).toBeNull();
        expect(requests[1].get('block_hash')).toBe(NEW);
        expect(requests[1].get('cursor')).toBe(`all:150:140:1:${NEW}`);
        await waitFor(() => expect(screen.getAllByText('Spent Gamma · SN594')).toHaveLength(2));
    });

    it('offers one wallet connection on the page, next to the signing flow', async () => {
        state.account = null;
        show();
        expect(
            await screen.findByText('Connect a wallet to sign Gamma transactions.')
        ).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'Connect wallet' })).toHaveLength(1);
        expect(screen.queryByText('Chain connected')).toBeNull();
        expect(screen.queryByText('Bittensor testnet')).toBeNull();
    });

    it('shows the delayed plain route requirement before Review without changing settings', async () => {
        state.account = {
            address: A,
            signer: { address: C },
            proxy: { forceProxyType: 'Any', delay: 8 },
        };
        state.mev = true;
        show();
        expect(
            screen.getByText(/Delayed proxies require a plain announcement/)
        ).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: 'MEV Shield' })).toBeChecked();
        expect(screen.getByRole('switch', { name: 'Relay' })).toBeChecked();
        expect(state.setMev).not.toHaveBeenCalled();
        expect(state.setRelay).not.toHaveBeenCalled();
    });
});

describe('Gamma subnet admin', () => {
    it('leaves the wallet connection to the Subnet Admin status strip', async () => {
        state.account = null;
        show(<GammaAdmin />);
        expect(
            await screen.findByText('Connect a wallet (top right) to sign Gamma transactions.')
        ).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'Connect wallet' })).toHaveLength(1);
    });

    it('lets a validator reach service review independently of subnet owner eligibility', async () => {
        listed = [];
        vi.mocked(prepareGammaReview).mockRejectedValue(
            new Error('The service hotkey must be registered on this subnet.')
        );
        show(<GammaAdmin />);
        await screen.findByText('Network Gamma minting enabled');
        change('NetUID', '0');
        expect(screen.getByRole('button', { name: 'Review enabling Gamma' })).toBeDisabled();
        change('NetUID', String(netuid));
        change('Service hotkey', B);
        change('Public service URL', 'https://provider.example/gamma');
        change('Published spender', C);
        fireEvent.click(screen.getByRole('button', { name: 'Review publication' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('must be registered');
        expect(vi.mocked(prepareGammaReview).mock.calls[0][3]).toEqual({
            kind: 'publishService',
            netuid,
            hotkey: B,
            spender: C,
            url: service.url,
        });
    });
});
