import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAddress } from '@polkadot/util-crypto';
import { ProxyAnnouncements } from '@/components/ProxyAnnouncements';
import { GammaFeeReviewRequired, resumeGammaAnnouncement } from '@/lib/gamma-transactions';
import { listGammaReceipts, type GammaReceipt } from '@/lib/gamma-receipts';
import {
    getAnnouncementsForSigner,
    removeAnnouncement,
    type ProxyAnnouncement,
} from '@/lib/proxy-announcement-storage';
import { executeProxyAnnounced, queryProxyAnnouncements } from '@/lib/subtensor-utils';
import type { GammaReview } from '@/lib/gamma-preflight';

const H = `0x${'12'.repeat(32)}`;
const A = encodeAddress(new Uint8Array(32).fill(1));
const B = encodeAddress(new Uint8Array(32).fill(2));
vi.mock('@/hooks', () => {
    const api = {
        genesisHash: { toHex: () => `0x${'12'.repeat(32)}` },
        rpc: {
            chain: {
                getBlockHash: async () => '0x1',
                getHeader: async () => ({ number: { toNumber: () => 200 } }),
            },
        },
    };
    return { useSubtensorApi: () => ({ api }) };
});
vi.mock('@/lib/gamma-receipts', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/gamma-receipts')>()),
    listGammaReceipts: vi.fn(),
}));
vi.mock('@/lib/gamma-transactions', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/gamma-transactions')>()),
    resumeGammaAnnouncement: vi.fn(),
}));
vi.mock('@/lib/proxy-announcement-storage', () => ({
    getAnnouncementsForSigner: vi.fn(),
    removeAnnouncement: vi.fn(),
    cleanupOldAnnouncements: vi.fn(),
}));
vi.mock('@/lib/subtensor-utils', () => ({
    queryProxyAnnouncements: vi.fn(),
    executeProxyAnnounced: vi.fn(),
}));
vi.mock('@/components/ui/address-display', () => ({
    AddressDisplay: ({ address }: { address: string }) => <span>{address}</span>,
}));

const account = { address: A, signer: { address: A, meta: { source: 'test' } } };
let receipt: GammaReceipt;
let announcement: ProxyAnnouncement;
beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    receipt = {
        operationId: '00000000-0000-4000-8000-000000000001',
        execution: {
            genesisHash: H,
            effectiveAccount: B,
            signer: A,
            route: 'plain',
            proxy: { proxyType: 'Any', delay: 3 },
        },
        callData: '0x0102',
        callHash: H,
        stages: [{ stage: 'announcement', hash: H, blockNumber: '100' }],
        status: 'announced',
    } as GammaReceipt;
    announcement = {
        gammaReceiptId: receipt.operationId,
        callData: receipt.callData,
        callHash: H,
        real: B,
        signerAddress: A,
        proxyType: 'Any',
        proxyDelay: 3,
        blockNumber: 100,
        timestamp: Date.now(),
        txHash: H,
    };
    vi.mocked(listGammaReceipts).mockReturnValue([receipt]);
    vi.mocked(getAnnouncementsForSigner).mockReturnValue([announcement]);
    vi.mocked(queryProxyAnnouncements).mockResolvedValue([{ real: B, callHash: H, height: 100 }]);
});
afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
});
describe('Proxy announcements with unreadable Gamma receipts', () => {
    it.each(['{', '{}'])(
        'keeps non-Gamma execution available without accepting an invalid receipt (%s)',
        async invalid => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const { listGammaReceipts: readReceipts } =
                await vi.importActual<typeof import('@/lib/gamma-receipts')>(
                    '@/lib/gamma-receipts'
                );
            const key = `gamma_receipt_v1:${receipt.operationId}`;
            localStorage.setItem(key, invalid);
            vi.mocked(listGammaReceipts).mockImplementation(readReceipts);
            const ordinary = {
                ...announcement,
                gammaReceiptId: undefined,
                callHash: `0x${'34'.repeat(32)}`,
                callData: '0x0304',
            };
            vi.mocked(getAnnouncementsForSigner).mockReturnValue([announcement, ordinary]);
            vi.mocked(queryProxyAnnouncements).mockResolvedValue([
                { real: B, callHash: H, height: 100 },
                { real: B, callHash: ordinary.callHash, height: 100 },
            ]);

            render(<ProxyAnnouncements account={account} />);
            const execute = await screen.findByRole('button', { name: 'Execute' });
            expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong.');
            expect(screen.getAllByRole('button', { name: 'Execute' })).toHaveLength(1);
            fireEvent.click(execute);
            await waitFor(() =>
                expect(executeProxyAnnounced).toHaveBeenCalledWith(
                    expect.anything(),
                    ordinary.real,
                    ordinary.callData,
                    ordinary.proxyType,
                    expect.objectContaining({ account })
                )
            );
            expect(executeProxyAnnounced).toHaveBeenCalledTimes(1);
            expect(resumeGammaAnnouncement).not.toHaveBeenCalled();
            expect(removeAnnouncement).not.toHaveBeenCalledWith(H, A);
            expect(localStorage.getItem(key)).toBe(invalid);
            expect(() => readReceipts()).toThrow();
        }
    );

    it('shows the receipt error even when no ordinary announcement is available', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { listGammaReceipts: readReceipts } =
            await vi.importActual<typeof import('@/lib/gamma-receipts')>('@/lib/gamma-receipts');
        localStorage.setItem(`gamma_receipt_v1:${receipt.operationId}`, '{}');
        vi.mocked(listGammaReceipts).mockImplementation(readReceipts);
        vi.mocked(getAnnouncementsForSigner).mockReturnValue([]);

        render(<ProxyAnnouncements account={account} />);
        expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
        expect(screen.queryByRole('button', { name: 'Execute' })).toBeNull();
        expect(resumeGammaAnnouncement).not.toHaveBeenCalled();
        expect(executeProxyAnnounced).not.toHaveBeenCalled();
    });

    it('blocks a previously displayed Gamma announcement when receipt and RPC refresh fail', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        render(<ProxyAnnouncements account={account} />);
        const execute = await screen.findByRole('button', { name: 'Execute' });
        expect(execute).toBeEnabled();
        const { listGammaReceipts: readReceipts } =
            await vi.importActual<typeof import('@/lib/gamma-receipts')>('@/lib/gamma-receipts');
        localStorage.setItem(`gamma_receipt_v1:${receipt.operationId}`, '{}');
        vi.mocked(listGammaReceipts).mockImplementation(readReceipts);
        vi.mocked(queryProxyAnnouncements).mockRejectedValueOnce(new Error('RPC unavailable'));

        fireEvent.click(screen.getByRole('button', { name: 'Refresh announcements' }));
        await screen.findByRole('alert');
        expect(execute).toBeDisabled();
        fireEvent.click(execute);
        expect(resumeGammaAnnouncement).not.toHaveBeenCalled();
        expect(executeProxyAnnounced).not.toHaveBeenCalled();
        expect(removeAnnouncement).not.toHaveBeenCalled();
    });
});
describe('Gamma announcement fee acceptance', () => {
    it('requires a second click for the updated execution fee and keeps the same announcement', async () => {
        const review = {
            execution: receipt.execution,
            intent: { kind: 'close', netuid: 1, hotkey: B },
            call: { kind: 'close', netuid: 1, hotkey: B },
            details: {
                kind: 'deposit',
                deposit: {
                    coldkey: B,
                    hotkey: B,
                    spender: A,
                    balance: '0',
                    spendable: '0',
                    daily_spend_cap: null,
                    netuid: 1,
                },
            },
        } as GammaReview;
        const base = {
            currency: 'TAO' as const,
            payer: A,
            userFunded: true,
            estimate: 'fee' as const,
        };
        const update = new GammaFeeReviewRequired(
            review,
            [
                { ...base, stage: 'announcement', amountRao: BigInt(10) },
                {
                    ...base,
                    stage: 'announcementReserve',
                    amountRao: BigInt(26),
                    estimate: 'reservation',
                },
                { ...base, stage: 'execution', amountRao: BigInt(48) },
            ],
            receipt.operationId,
            'execution'
        );
        vi.mocked(resumeGammaAnnouncement)
            .mockRejectedValueOnce(update)
            .mockResolvedValue({ ...receipt, status: 'succeeded' });
        render(<ProxyAnnouncements account={account} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Execute' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText(/Fee estimate changed/)).toBeInTheDocument();
        expect(within(dialog).getByText(/0.000000048 TAO/)).toBeInTheDocument();
        expect(within(dialog).queryByText(/0.000000026 TAO/)).toBeNull();
        expect(resumeGammaAnnouncement).toHaveBeenCalledTimes(1);
        expect(removeAnnouncement).not.toHaveBeenCalled();
        const confirm = within(dialog).getByRole('button', { name: 'Confirm in wallet' });
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(resumeGammaAnnouncement).toHaveBeenCalledTimes(2);
        expect(vi.mocked(resumeGammaAnnouncement).mock.calls[1][2]).toBe(receipt.operationId);
        expect(vi.mocked(resumeGammaAnnouncement).mock.calls[1][3]).toMatchObject({
            feeReview: update,
            announcement,
        });
        expect(removeAnnouncement).toHaveBeenCalledTimes(1);
    });
    it('rebuilds a receipt-only announcement whose call hash differs from the chain only in case', async () => {
        const hash = `0x${'ab'.repeat(32)}`;
        receipt = { ...receipt, callHash: hash };
        vi.mocked(listGammaReceipts).mockReturnValue([receipt]);
        vi.mocked(getAnnouncementsForSigner).mockReturnValue([]);
        vi.mocked(queryProxyAnnouncements).mockResolvedValue([
            { real: B, callHash: hash.toUpperCase().replace('0X', '0x'), height: 100 },
        ]);
        render(<ProxyAnnouncements account={account} />);
        expect(await screen.findByRole('button', { name: 'Execute' })).toBeEnabled();
    });
    it('executes an untagged saved row for a Gamma call only through the receipt', async () => {
        vi.mocked(getAnnouncementsForSigner).mockReturnValue([
            { ...announcement, gammaReceiptId: undefined },
        ]);
        vi.mocked(resumeGammaAnnouncement).mockResolvedValue({ ...receipt, status: 'succeeded' });
        render(<ProxyAnnouncements account={account} />);
        await screen.findByRole('button', { name: 'Execute' });
        expect(screen.getAllByRole('button', { name: 'Execute' })).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Execute' }));
        await waitFor(() => expect(resumeGammaAnnouncement).toHaveBeenCalledTimes(1));
        expect(executeProxyAnnounced).not.toHaveBeenCalled();
    });
    it('never offers an untagged Gamma call from another height through the plain path', async () => {
        vi.mocked(getAnnouncementsForSigner).mockReturnValue([
            { ...announcement, gammaReceiptId: undefined, blockNumber: 50 },
        ]);
        vi.mocked(queryProxyAnnouncements).mockResolvedValue([
            { real: B, callHash: H, height: 50 },
        ]);
        render(<ProxyAnnouncements account={account} />);
        await waitFor(() => expect(screen.queryByText('Loading announcements...')).toBeNull());
        expect(screen.queryByRole('button', { name: 'Execute' })).toBeNull();
        expect(executeProxyAnnounced).not.toHaveBeenCalled();
    });
    it('hides an untagged Gamma call with an unreadable real and still lists the others', async () => {
        const ordinary = {
            ...announcement,
            gammaReceiptId: undefined,
            callHash: `0x${'34'.repeat(32)}`,
            callData: '0x0304',
        };
        vi.mocked(getAnnouncementsForSigner).mockReturnValue([
            { ...announcement, gammaReceiptId: undefined, real: 'not-an-address' },
            ordinary,
        ]);
        vi.mocked(queryProxyAnnouncements).mockResolvedValue([
            { real: B, callHash: H, height: 100 },
            { real: B, callHash: ordinary.callHash, height: 100 },
        ]);
        vi.mocked(resumeGammaAnnouncement).mockResolvedValue({ ...receipt, status: 'succeeded' });
        render(<ProxyAnnouncements account={account} />);
        await screen.findAllByRole('button', { name: 'Execute' });
        expect(screen.getAllByRole('button', { name: 'Execute' })).toHaveLength(2);
        const executed = () =>
            vi.mocked(resumeGammaAnnouncement).mock.calls.length +
            vi.mocked(executeProxyAnnounced).mock.calls.length;
        for (const count of [1, 2]) {
            await waitFor(() =>
                expect(
                    screen
                        .getAllByRole('button', { name: 'Execute' })
                        .some(b => !b.hasAttribute('disabled'))
                ).toBe(true)
            );
            const next = screen
                .getAllByRole('button', { name: 'Execute' })
                .find(b => !b.hasAttribute('disabled'))!;
            fireEvent.click(next);
            await waitFor(() => expect(executed()).toBe(count));
        }
        expect(resumeGammaAnnouncement).toHaveBeenCalledTimes(1);
        expect(executeProxyAnnounced).toHaveBeenCalledTimes(1);
        expect(vi.mocked(executeProxyAnnounced).mock.calls[0][2]).toBe(ordinary.callData);
    });
    it('does not display an identical later announcement as the saved original', async () => {
        vi.mocked(queryProxyAnnouncements).mockResolvedValue([
            { real: B, callHash: H, height: 150 },
        ]);
        render(<ProxyAnnouncements account={account} />);
        await waitFor(() => expect(screen.queryByText('Loading announcements...')).toBeNull());
        expect(screen.queryByRole('button', { name: 'Execute' })).toBeNull();
        expect(resumeGammaAnnouncement).not.toHaveBeenCalled();
    });
});
