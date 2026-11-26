import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrdersTable } from '../OrdersTable';
import { listTWAPOrders } from '@/lib/tao-api-service';

const state = vi.hoisted(() => ({
    account: { address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY' },
}));

vi.mock('@/context/wallet-context', () => ({
    useWallet: () => ({
        isConnected: true,
        selectedAccount: state.account,
        openModal: vi.fn(),
    }),
}));

vi.mock('@/lib/wallet-auth', () => ({
    isWalletAuthenticated: vi.fn(async () => true),
    ensureWalletAuthenticated: vi.fn(),
}));

vi.mock('@/lib/tao-api-service', () => ({
    listTWAPOrders: vi.fn(async () => []),
    pauseTWAPOrder: vi.fn(),
    resumeTWAPOrder: vi.fn(),
    cancelTWAPOrder: vi.fn(),
    hideTWAPOrder: vi.fn(),
}));

describe('OrdersTable active', () => {
    beforeEach(() => {
        vi.mocked(listTWAPOrders).mockClear();
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            }
        );
    });

    it('fetches again when the panel is shown after being hidden', async () => {
        const { rerender } = render(<OrdersTable active />);

        await waitFor(() => expect(listTWAPOrders).toHaveBeenCalledTimes(1));

        rerender(<OrdersTable active={false} />);
        expect(listTWAPOrders).toHaveBeenCalledTimes(1);

        rerender(<OrdersTable active />);

        await waitFor(() => expect(listTWAPOrders).toHaveBeenCalledTimes(2));
    });
});
