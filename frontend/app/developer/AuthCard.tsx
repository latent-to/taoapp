'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { env } from '@/lib/env';
import { useWallet } from '@/context/wallet-context';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { FiLock, FiAlertTriangle, FiCheckCircle } from 'react-icons/fi';
import { signInWithWallet } from '@/lib/wallet-auth';

const errorMessages: { [key: string]: string } = {
    'Failed to start wallet sign-in': 'Could not connect to the server. Please try again.',
    'Wallet does not support message signing':
        'Your wallet does not support signing. Please use Polkadot{.js} extension.',
    'Invalid or expired nonce token': 'The authentication session has expired. Please try again.',
    'Sign-in already used': 'This sign-in was already used. Please try again.',
    'Invalid signature': 'The signature is invalid. Please ensure you signed the correct message.',
    'No wallet extension found': 'Please install the Polkadot{.js} extension.',
};

const AUTH_API_BASE_URL = env('NEXT_PUBLIC_AUTH_API_BASE_URL') || '/api/auth';

export function AuthCard() {
    const router = useRouter();
    const { isConnected, selectedAccount, connect } = useWallet();
    const [isAuthenticating, setIsAuthenticating] = useState(false);
    const [authStatus, setAuthStatus] = useState<{ success: boolean; message: string } | null>(
        null
    );
    const [isAuthenticated, setIsAuthenticated] = useState(false);

    useEffect(() => {
        async function checkAuthStatus() {
            try {
                const res = await fetch(`${AUTH_API_BASE_URL}/status`, {
                    credentials: 'include',
                });
                if (res.ok) {
                    const data = await res.json();
                    if (data.authenticated) {
                        setIsAuthenticated(true);
                        router.push('/developer/dashboard');
                    }
                }
            } catch (error) {
                console.error('Error checking auth status:', error);
            }
        }
        checkAuthStatus();
    }, [router]);

    async function handleAuthenticate() {
        if (!isConnected || !selectedAccount) {
            try {
                await connect();
                return;
            } catch {
                setAuthStatus({
                    success: false,
                    message: 'Please install the Polkadot{.js} extension.',
                });
                return;
            }
        }

        try {
            setIsAuthenticating(true);
            setAuthStatus(null);

            await signInWithWallet(selectedAccount, AUTH_API_BASE_URL);

            setIsAuthenticated(true);
            setAuthStatus({
                success: true,
                message: 'Authentication successful!',
            });

            router.push('/developer/dashboard');
        } catch (error: unknown) {
            let message = 'Authentication failed';
            if (error instanceof Error) {
                message = errorMessages[error.message] || error.message;
            } else if (typeof error === 'string') {
                message = errorMessages[error] || error;
            }
            setAuthStatus({
                success: false,
                message,
            });
        } finally {
            setIsAuthenticating(false);
        }
    }

    return (
        <Card className="w-full max-w-md">
            <CardHeader>
                <CardTitle className="text-center">Get an API Key</CardTitle>
                <CardDescription className="text-center">
                    Connect your wallet to subscribe
                </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col items-center">
                {!isConnected ? (
                    <div className="w-full py-6 text-center">
                        <FiLock className="text-muted-foreground mx-auto mb-4" size={32} />
                        <p className="mb-4">Connect your wallet to authenticate</p>
                        <Button
                            onClick={handleAuthenticate}
                            className="w-full"
                            aria-label="Connect wallet"
                        >
                            Connect Wallet
                        </Button>
                    </div>
                ) : !isAuthenticated ? (
                    <div className="w-full py-6 text-center">
                        <p className="mb-4">Sign a message to verify your identity</p>
                        <Button
                            onClick={handleAuthenticate}
                            disabled={isAuthenticating}
                            className="w-full"
                            aria-label="Authenticate with wallet"
                        >
                            {isAuthenticating ? 'Authenticating...' : 'Authenticate with Wallet'}
                        </Button>
                    </div>
                ) : (
                    <div className="py-6 text-center">
                        <FiCheckCircle className="mx-auto mb-4 text-green-500" size={32} />
                        <p className="mb-4">You are authenticated</p>
                        <Button
                            onClick={() => router.push('/developer/dashboard')}
                            aria-label="Go to dashboard"
                        >
                            Go to Dashboard
                        </Button>
                    </div>
                )}
                {authStatus && (
                    <Alert
                        variant={authStatus.success ? 'default' : 'destructive'}
                        className="mt-4 w-full"
                    >
                        <AlertTitle>
                            {authStatus.success ? (
                                <FiCheckCircle className="size-icon-sm mr-2 inline" />
                            ) : (
                                <FiAlertTriangle className="size-icon-sm mr-2 inline" />
                            )}
                            {authStatus.success ? 'Success' : 'Error'}
                        </AlertTitle>
                        <AlertDescription>{authStatus.message}</AlertDescription>
                    </Alert>
                )}
            </CardContent>
        </Card>
    );
}
