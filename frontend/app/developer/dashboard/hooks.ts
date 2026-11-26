import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useWallet } from '@/context/wallet-context';
import {
    ApiKey,
    KeyStats,
    AUTH_API_BASE_URL,
    DEV_API_BASE_URL,
    statusResponseSchema,
    keysResponseSchema,
    statsResponseSchema,
} from './types';

/** Nuke the auth cookie so /developer doesn't bounce us back here. */
async function clearSession() {
    try {
        await fetch(`${AUTH_API_BASE_URL}/logout`, { method: 'POST', credentials: 'include' });
    } catch {
        // Best-effort — if the server is down, the cookie will expire on its own.
    }
}

export function useAuthStatus() {
    const router = useRouter();
    const { isConnected, selectedAccount } = useWallet();
    const [loading, setLoading] = useState(true);
    const [userAddress, setUserAddress] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        async function checkAuth() {
            let res: Response;
            try {
                res = await fetch(`${AUTH_API_BASE_URL}/status`, {
                    credentials: 'include',
                });
            } catch {
                // Network is down or server unreachable — don't destroy the
                // session, just tell the user something went wrong.
                setError('Cannot reach the server. Check your connection.');
                setLoading(false);
                return;
            }

            if (!res.ok) {
                await clearSession();
                router.push('/developer');
                return;
            }

            let data;
            try {
                data = statusResponseSchema.parse(await res.json());
            } catch {
                await clearSession();
                router.push('/developer');
                return;
            }

            if (!data.authenticated) {
                // Cookie exists but JWT is expired or invalid.
                // Wipe it so /developer doesn't bounce us back.
                await clearSession();
                router.push('/developer');
                return;
            }

            setUserAddress(data.address || null);
            setLoading(false);
        }

        checkAuth();
    }, [router]);

    // Wallet disconnected — clear the cookie, then redirect.
    useEffect(() => {
        if (!isConnected && userAddress) {
            clearSession().then(() => {
                setUserAddress(null);
                router.push('/developer');
            });
        }
    }, [isConnected, userAddress, router]);

    // Wallet switched to a different account — same deal.
    useEffect(() => {
        if (userAddress && selectedAccount && selectedAccount.address !== userAddress) {
            clearSession().then(() => {
                setUserAddress(null);
                router.push('/developer');
            });
        }
    }, [selectedAccount?.address, userAddress, router]);

    async function handleLogout() {
        try {
            await fetch(`${AUTH_API_BASE_URL}/logout`, {
                method: 'POST',
                credentials: 'include',
            });
            setUserAddress(null);
            router.push('/developer');
        } catch (error: unknown) {
            console.error('Logout error:', error);
            const message =
                error instanceof Error ? error.message : 'Failed to log out. Please try again.';
            setError(message);
        }
    }

    return { loading, userAddress, error, handleLogout };
}

export function useApiKeys(userAddress: string | null) {
    const [keys, setKeys] = useState<ApiKey[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function fetchKeys() {
        if (!userAddress) return;

        setLoading(true);
        setError(null);
        try {
            const res = await fetch(`${DEV_API_BASE_URL}/keys`, {
                credentials: 'include',
            });

            // Handle 404 Not Found - treat as "no keys" instead of error
            if (res.status === 404) {
                setKeys([]);
                setLoading(false);
                return;
            }

            if (!res.ok) {
                throw new Error('Failed to fetch API keys');
            }

            const data = keysResponseSchema.parse(await res.json());
            const baseKeys = data.keys;

            // Enrich each key with plan status (next cycle + pending changes)
            const enriched: ApiKey[] = await Promise.all(
                baseKeys.map(async k => {
                    try {
                        const statusRes = await fetch(
                            `${DEV_API_BASE_URL}/keys/${k.key_id}/plan-status`,
                            { credentials: 'include' }
                        );
                        if (!statusRes.ok) return k;
                        const { status } = await statusRes.json();
                        return {
                            ...k,
                            next_billing_cycle: status.next_billing_cycle,
                            pending_plan_changes: status.pending_plan_changes || [],
                        } as ApiKey;
                    } catch {
                        return k;
                    }
                })
            );

            setKeys(enriched);
        } catch (error: unknown) {
            console.error('API keys fetch error:', error);
            const message = error instanceof Error ? error.message : 'Failed to fetch API keys';
            setError(message);
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        if (userAddress) {
            fetchKeys();
        }
    }, [userAddress]);

    async function regenerateKey(keyId: string): Promise<string | null> {
        try {
            const res = await fetch(`${DEV_API_BASE_URL}/keys/${keyId}/regenerate`, {
                method: 'POST',
                credentials: 'include',
            });

            if (!res.ok) {
                const errorData = await res.json();
                throw new Error(errorData.error || 'Failed to regenerate key');
            }

            const data = await res.json();

            // Refresh the keys list
            await fetchKeys();
            return data.key;
        } catch (error) {
            console.error('Error regenerating key:', error);
            return null;
        }
    }

    async function updateCORSOrigins(keyId: string, allowedOrigins: string[]): Promise<boolean> {
        try {
            const res = await fetch(`${DEV_API_BASE_URL}/keys/${keyId}/cors`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                },
                credentials: 'include',
                body: JSON.stringify({ allowed_origins: allowedOrigins }),
            });

            if (!res.ok) {
                const errorData = await res.json();
                throw new Error(errorData.error || 'Failed to update CORS origins');
            }

            // Refresh the keys list
            await fetchKeys();
            return true;
        } catch (error) {
            console.error('Error updating CORS origins:', error);
            return false;
        }
    }

    return { keys, loading, error, fetchKeys, regenerateKey, updateCORSOrigins };
}

export function useKeyStats(keyId: string | null) {
    const [stats, setStats] = useState<KeyStats | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function fetchStats() {
        if (!keyId) return;

        setLoading(true);
        setError(null);
        try {
            const res = await fetch(`${DEV_API_BASE_URL}/keys/${keyId}/stats`, {
                credentials: 'include',
            });

            if (!res.ok) {
                throw new Error('Failed to fetch key statistics');
            }

            const data = statsResponseSchema.parse(await res.json());
            setStats(data.stats);
        } catch (error: unknown) {
            console.error('API stats fetch error:', error);
            const message =
                error instanceof Error ? error.message : 'Failed to fetch key statistics';
            setError(message);
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        if (keyId) {
            fetchStats();
        }
    }, [keyId]);

    return { stats, loading, error, fetchStats };
}

// Helper functions moved from main component
export function isKeyExpired(expiryDate: string | undefined | null): boolean {
    if (!expiryDate || expiryDate === '0001-01-01T00:00:00Z') {
        return false;
    }
    return new Date() > new Date(expiryDate);
}

export function hasBasicTierKey(keys: ApiKey[]): boolean {
    return keys.some(key => key.tier === 'basic' || key.tier === 'free' || !key.tier);
}
