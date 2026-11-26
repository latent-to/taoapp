import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AddressLabelControl } from '../AddressLabelControl';

const mocks = vi.hoisted(() => ({
    authenticate: vi.fn(),
    connect: vi.fn(),
    account: { address: 'proxy', signer: { address: 'signer' } },
    label: {
        address: 'target-address',
        label: 'Published label',
        kind: 'exchange',
        slug: '',
        image: '',
        url: '',
        source: 'curated',
        netuid: -1,
    },
}));
vi.mock('@/context/wallet-context', () => ({
    useWallet: () => ({ selectedAccount: mocks.account, connect: mocks.connect }),
}));
vi.mock('@/lib/wallet-auth', () => ({ ensureWalletAuthenticated: mocks.authenticate }));
vi.mock('@/components/ui/address-name-tag', async importOriginal => ({
    ...(await importOriginal<typeof import('@/components/ui/address-name-tag')>()),
    useAddressLabel: () => ({ data: mocks.label, isError: false }),
}));

function openForm() {
    render(<AddressLabelControl address="target-address" />);
    fireEvent.click(screen.getByRole('button', { name: 'Suggest a label correction' }));
    fireEvent.change(screen.getByLabelText('Public label'), {
        target: { value: 'Suggested correction' },
    });
    fireEvent.change(screen.getByLabelText('Source URL'), {
        target: { value: 'https://example.com/proof' },
    });
}

describe('label suggestions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.authenticate.mockResolvedValue(undefined);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });
    it('authenticates the signer and submits a suggestion without replacing the published label', async () => {
        const fetch = vi.fn().mockResolvedValue({ ok: true });
        vi.stubGlobal('fetch', fetch);
        openForm();
        fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
        expect(await screen.findByRole('status')).toHaveTextContent('submitted for review');
        expect(mocks.authenticate).toHaveBeenCalledWith(
            expect.objectContaining({ address: 'signer' })
        );
        const body = JSON.parse(fetch.mock.calls[0][1].body);
        expect(body).toEqual({
            address: 'target-address',
            label: 'Suggested correction',
            source_url: 'https://example.com/proof',
            notes: '',
        });
        expect(screen.getByText('Published label')).toBeInTheDocument();
    });
    it('keeps the form and entered values when submission fails', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429 }));
        openForm();
        fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('five suggestions per hour');
        expect(screen.getByLabelText('Public label')).toHaveValue('Suggested correction');
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
    it('does not post after rejected authentication', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        mocks.authenticate.mockRejectedValue(new Error('User rejected signature'));
        openForm();
        fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('User rejected'));
        expect(fetch).not.toHaveBeenCalled();
    });
});
