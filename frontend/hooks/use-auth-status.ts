'use client';

import { useCallback, useEffect, useState } from 'react';

interface AuthStatus {
    authenticated: boolean;
    address?: string;
    issued_at?: string;
    expires_at?: string;
}

export function useAuthStatus() {
    const [status, setStatus] = useState<AuthStatus>({ authenticated: false });
    const [isLoading, setIsLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        setIsLoading(true);
        setError(null);
        try {
            const res = await fetch('/api/auth/status', { cache: 'no-store' });
            if (!res.ok) {
                throw new Error(`Auth status error ${res.status}`);
            }
            const data = (await res.json()) as AuthStatus & { error?: string };
            setStatus({
                authenticated: !!data.authenticated,
                address: data.address,
                issued_at: data.issued_at,
                expires_at: data.expires_at,
            });
        } catch (err: any) {
            setError(err?.message || 'Failed to load auth status');
            setStatus({ authenticated: false });
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        refresh();
    }, [refresh]);

    return { ...status, isLoading, error, refresh };
}
