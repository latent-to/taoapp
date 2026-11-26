import { useState } from 'react';
import { useWallet } from '@/context/wallet-context';
import { Button } from '@/components/ui/button';
import { signInWithWallet } from '@/lib/wallet-auth';
import { useAuthStatus } from '@/hooks/use-auth-status';

export function AuthCta() {
    const { isConnected, selectedAccount, connect } = useWallet();
    const { authenticated, address } = useAuthStatus();
    const [isSigning, setIsSigning] = useState(false);
    const connectedAddress = selectedAccount?.address;
    const hasMismatch =
        Boolean(authenticated) &&
        Boolean(isConnected) &&
        Boolean(connectedAddress) &&
        Boolean(address) &&
        connectedAddress !== address;

    async function handleAuthenticate() {
        if (!isConnected) {
            await connect();
            return;
        }
        if (!selectedAccount) {
            await connect();
            return;
        }
        try {
            setIsSigning(true);
            await signInWithWallet(selectedAccount);

            // Reload to ensure session cookie is available to server components
            window.location.reload();
        } catch (err: any) {
            console.error('[AuthCta] Authentication error:', err?.message || err);
            alert(err?.message || 'Authentication failed. Please try again.');
        } finally {
            setIsSigning(false);
        }
    }

    // Hide when authenticated and no mismatch
    if (authenticated && !hasMismatch) return null;

    return (
        <div className="border-border bg-muted/40 mx-4 mb-2 rounded-md border px-3 py-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="text-xs">
                    {hasMismatch ? (
                        <>
                            <div className="font-medium" suppressHydrationWarning>
                                Connected wallet differs from signed-in wallet
                            </div>
                            <div className="text-muted-foreground" suppressHydrationWarning>
                                You are signed in as {address?.slice(0, 8)}… but connected as{' '}
                                {connectedAddress?.slice(0, 8)}…. Re‑authenticate to switch.
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="font-medium" suppressHydrationWarning>
                                Sign in to save your chats
                            </div>
                            <div className="text-muted-foreground" suppressHydrationWarning>
                                Authenticate your wallet to keep a history of your Savant
                                conversations.
                            </div>
                        </>
                    )}
                </div>
                <Button
                    size="sm"
                    className="h-7 w-full px-2 text-xs sm:w-auto"
                    onClick={handleAuthenticate}
                    disabled={isSigning}
                >
                    <span suppressHydrationWarning>
                        {isConnected
                            ? isSigning
                                ? 'Signing...'
                                : hasMismatch
                                  ? 'Switch sign-in'
                                  : 'Authenticate'
                            : 'Connect Wallet'}
                    </span>
                </Button>
            </div>
        </div>
    );
}
