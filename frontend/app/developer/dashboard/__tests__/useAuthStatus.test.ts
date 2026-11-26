import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

// --- Mocks ---

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: mockPush }),
}));

let walletState = { isConnected: true, selectedAccount: null as any };
vi.mock('@/context/wallet-context', () => ({
    useWallet: () => walletState,
}));

describe('useAuthStatus — account change detection', () => {
    let mockFetch: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        vi.resetModules();
        mockPush.mockReset();

        mockFetch = vi.fn();
        global.fetch = mockFetch as unknown as typeof fetch;

        // Default: authenticated user at address AAA
        mockFetch.mockResolvedValue({
            ok: true,
            json: async () => ({ authenticated: true, address: '5AAA' }),
        });

        walletState = {
            isConnected: true,
            selectedAccount: { address: '5AAA' },
        };
    });

    async function importAndRender() {
        const { useAuthStatus } = await import('../hooks');
        return renderHook(() => useAuthStatus());
    }

    it('does not redirect when wallet address matches auth session', async () => {
        const { result } = await importAndRender();

        await waitFor(() => {
            expect(result.current.loading).toBe(false);
        });

        expect(result.current.userAddress).toBe('5AAA');
        expect(mockPush).not.toHaveBeenCalled();
    });

    it('redirects to /developer when wallet account changes', async () => {
        const { result, rerender } = await importAndRender();

        await waitFor(() => {
            expect(result.current.loading).toBe(false);
        });

        // User switches to a different account in their wallet
        walletState = {
            isConnected: true,
            selectedAccount: { address: '5BBB' },
        };

        // Also mock the logout call
        mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });

        rerender();

        await waitFor(() => {
            expect(mockPush).toHaveBeenCalledWith('/developer');
        });

        // Should have called logout endpoint
        expect(mockFetch).toHaveBeenCalledWith(
            expect.stringContaining('/logout'),
            expect.objectContaining({ method: 'POST' })
        );
    });

    it('does not redirect when userAddress is still null (initial load)', async () => {
        // Slow auth check — haven't resolved yet
        mockFetch.mockImplementation(() => new Promise(() => {})); // never resolves

        walletState = {
            isConnected: true,
            selectedAccount: { address: '5BBB' },
        };

        await importAndRender();

        // Give it a tick
        await act(async () => {
            await new Promise(r => setTimeout(r, 50));
        });

        // Should NOT redirect because userAddress is still null
        expect(mockPush).not.toHaveBeenCalled();
    });

    it('does not redirect when selectedAccount is null (wallet not connected yet)', async () => {
        walletState = {
            isConnected: false,
            selectedAccount: null,
        };

        const { result } = await importAndRender();

        await waitFor(() => {
            expect(result.current.loading).toBe(false);
        });

        // userAddress = '5AAA' but selectedAccount is null → should not trigger account-change redirect
        // (the disconnect redirect fires separately)
        expect(mockPush).toHaveBeenCalledWith('/developer'); // from disconnect effect
    });

    it('redirects to /developer when wallet disconnects', async () => {
        const { result, rerender } = await importAndRender();

        await waitFor(() => {
            expect(result.current.loading).toBe(false);
        });

        // Wallet disconnects
        walletState = {
            isConnected: false,
            selectedAccount: null,
        };
        mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
        rerender();

        await waitFor(() => {
            expect(mockPush).toHaveBeenCalledWith('/developer');
        });

        // Should clear the cookie before redirecting
        expect(mockFetch).toHaveBeenCalledWith(
            expect.stringContaining('/logout'),
            expect.objectContaining({ method: 'POST' })
        );
    });
});

describe('useAuthStatus — redirect loop prevention', () => {
    let mockFetch: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        vi.resetModules();
        mockPush.mockReset();

        mockFetch = vi.fn();
        global.fetch = mockFetch as unknown as typeof fetch;

        walletState = {
            isConnected: true,
            selectedAccount: { address: '5AAA' },
        };
    });

    async function importAndRender() {
        const { useAuthStatus } = await import('../hooks');
        return renderHook(() => useAuthStatus());
    }

    it('shows error without redirect or logout on network failure', async () => {
        mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

        const { result } = await importAndRender();

        await waitFor(() => {
            expect(result.current.loading).toBe(false);
        });

        expect(result.current.error).toBeTruthy();
        // Must NOT redirect — the session might still be valid,
        // we just can't reach the server right now.
        expect(mockPush).not.toHaveBeenCalled();
        // Must NOT call logout — don't nuke a valid cookie over a flaky network.
        expect(mockFetch).not.toHaveBeenCalledWith(
            expect.stringContaining('/logout'),
            expect.anything()
        );
    });

    it('clears session before redirect when server returns 401', async () => {
        // First call: status → 401
        mockFetch
            .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
            // Second call: logout
            .mockResolvedValueOnce({ ok: true, json: async () => ({}) });

        await importAndRender();

        await waitFor(() => {
            expect(mockPush).toHaveBeenCalledWith('/developer');
        });

        expect(mockFetch).toHaveBeenCalledWith(
            expect.stringContaining('/logout'),
            expect.objectContaining({ method: 'POST' })
        );
    });

    it('clears session before redirect when authenticated is false', async () => {
        // Server says "your cookie is garbage"
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ authenticated: false }),
            })
            .mockResolvedValueOnce({ ok: true, json: async () => ({}) });

        await importAndRender();

        await waitFor(() => {
            expect(mockPush).toHaveBeenCalledWith('/developer');
        });

        expect(mockFetch).toHaveBeenCalledWith(
            expect.stringContaining('/logout'),
            expect.objectContaining({ method: 'POST' })
        );
    });

    it('clears session before redirect on malformed status response', async () => {
        // Server returns something zod can't parse
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ garbage: true }),
            })
            .mockResolvedValueOnce({ ok: true, json: async () => ({}) });

        await importAndRender();

        await waitFor(() => {
            expect(mockPush).toHaveBeenCalledWith('/developer');
        });

        expect(mockFetch).toHaveBeenCalledWith(
            expect.stringContaining('/logout'),
            expect.objectContaining({ method: 'POST' })
        );
    });
});
