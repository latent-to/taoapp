import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { FiLoader, FiCheck, FiAlertCircle } from 'react-icons/fi';
import { formatAddress } from '@/lib/wallet-utils';
import { sanitizeErrorMessage } from '@/lib/utils';
import { setupProxy } from '@/lib/proxy-utils';
import { type TransactionStatus, getColdkeyBalance } from '@/lib/subtensor-utils';
import type { ProxySigningResult, ProxyError } from '@/types';
import type { WalletAccount } from '@/types/wallet';
import { CopyButton } from './CopyButton';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

interface ProxyAuthProps {
    selectedAccount: WalletAccount | null;
    onAuthorizationComplete: (data: ProxySigningResult) => void;
    onReset: () => void;
}

const MIN_PROXY_BALANCE = 0.0931;

export default function ProxyAuth({
    selectedAccount,
    onAuthorizationComplete,
    onReset,
}: ProxyAuthProps) {
    const { api, isConnected: isSubtensorApiConnected, reconnect } = useSubtensorApi();

    const [proxyAuthStatus, setProxyAuthStatus] = useState<
        'idle' | 'authorizing' | 'authorized' | 'error'
    >('idle');
    const [proxyAuthData, setProxyAuthData] = useState<ProxySigningResult | null>(null);
    const [authError, setAuthError] = useState<string>('');
    const [transactionStatus, setTransactionStatus] = useState<string>('');
    const [taoBalance, setTaoBalance] = useState<number | null>(null);
    const [balanceLoading, setBalanceLoading] = useState(false);

    useEffect(() => {
        if (!selectedAccount?.address || !api) {
            setTaoBalance(null);
            return;
        }
        setBalanceLoading(true);
        getColdkeyBalance(api, selectedAccount.address)
            .then(balance => setTaoBalance(balance))
            .catch(() => setTaoBalance(null))
            .finally(() => setBalanceLoading(false));
    }, [selectedAccount, api]);

    const hasInsufficientBalance =
        taoBalance !== null && taoBalance < MIN_PROXY_BALANCE && !balanceLoading;

    const handleTransactionStatusChange = (status: TransactionStatus, message?: string) => {
        const statusMessages: Record<TransactionStatus, string> = {
            idle: '',
            preparing: 'Preparing proxy authorization with consent...',
            signing: 'Please approve the proxy authorization in your wallet extension',
            broadcasting: 'Proxy authorization sent to network - confirming in ~12 seconds...',
            inBlock: 'Proxy authorization in a block - waiting for finalization...',
            finalized: 'Proxy authorization completed successfully!',
            announcing: 'Announcing proxy authorization...',
            announced: 'Proxy authorization announced!',
            delay: message || 'Waiting for proxy delay...',
            error: message ? sanitizeErrorMessage(message) : 'Proxy authorization failed',
            // MEV Shield statuses (not used in ProxyAuth, but required for type completeness)
            mev_signing_original: 'Please sign your transaction...',
            mev_encrypting: 'Encrypting transaction...',
            mev_signing_encrypted: 'Please approve the protected transaction...',
            // Relay statuses (not used in ProxyAuth, but required for type completeness)
            relay_preparing: 'Preparing encrypted transaction...',
            relay_submitting: 'Submitting via relay service...',
            relay_verifying: 'Verifying transaction on-chain...',
        };

        setTransactionStatus(statusMessages[status] || sanitizeErrorMessage(message) || '');
    };

    const handleProxyAuthorization = async () => {
        if (!selectedAccount || !api) {
            setAuthError('Please connect your wallet');
            return;
        }

        try {
            setProxyAuthStatus('authorizing');
            setAuthError('');
            setTransactionStatus('');

            // Use the complete proxy setup flow
            const result = await setupProxy(
                api,
                {
                    controllerAccount: selectedAccount.address,
                    proxyType: 'Staking',
                    delay: 0,
                },
                selectedAccount,
                handleTransactionStatusChange
            );

            // Create the result data that matches TwapProxySigningResult
            const authResult: ProxySigningResult = {
                ...result.signedConsent,
                proxyAccountAddress: result.proxyAccountAddress,
            };

            setProxyAuthData(authResult);
            setProxyAuthStatus('authorized');
            setTransactionStatus('Proxy setup completed successfully!');
            onAuthorizationComplete(authResult);
        } catch (error) {
            const twapError = error as ProxyError;
            setProxyAuthStatus('error');

            // Use the sanitized error message instead of raw technical details
            console.log(twapError);
            const userFriendlyMessage = sanitizeErrorMessage(twapError);

            // Provide more specific guidance based on error type
            switch (twapError.type) {
                case 'validation':
                    setAuthError(`Validation failed: ${userFriendlyMessage}`);
                    break;
                case 'api':
                    setAuthError('Service temporarily unavailable. Please try again in a moment.');
                    break;
                case 'wallet':
                    setAuthError(
                        'Wallet connection issue. Please reconnect your wallet and try again.'
                    );
                    break;
                case 'signing':
                    setAuthError(
                        'Transaction signing failed. Please try again when ready to sign.'
                    );
                    break;
                case 'network':
                    setAuthError(twapError.message);
                    break;
                default:
                    setAuthError(
                        userFriendlyMessage || 'An unexpected error occurred. Please try again.'
                    );
            }
            setTransactionStatus('');
        }
    };

    const resetProxyAuthorization = () => {
        setProxyAuthStatus('idle');
        setProxyAuthData(null);
        setAuthError('');
        setTransactionStatus('');
        onReset();
    };

    if (proxyAuthStatus === 'authorized' && proxyAuthData) {
        return (
            <div className="mb-4 rounded-lg border border-green-200 bg-green-50 p-4 dark:border-green-800 dark:bg-green-950">
                <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center text-green-600 dark:text-green-400">
                        <FiCheck className="mr-2 h-4 w-4" />
                        <span className="font-semibold">Proxy Authorized</span>
                    </div>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={resetProxyAuthorization}
                        className="text-muted-foreground hover:text-foreground"
                    >
                        Reset
                    </Button>
                </div>

                <div className="text-xs">
                    <span className="text-muted-foreground font-medium">Proxy Account: </span>
                    <span className="font-mono">
                        {proxyAuthData.proxyAccountAddress.substring(0, 8)}...
                        {proxyAuthData.proxyAccountAddress.substring(
                            proxyAuthData.proxyAccountAddress.length - 8
                        )}
                    </span>
                </div>
            </div>
        );
    }

    return (
        <div className="bg-background border-border mb-4 rounded-lg border p-4">
            <div className="mb-3 flex items-center justify-between">
                <h4 className="font-semibold">Step 1: Authorize Proxy</h4>
            </div>

            <p className="text-muted-foreground mb-3 text-xs">
                Approve one transaction to:
                <br />
                <span className="font-medium">1.</span> Record on-chain consent for proxy staking
                <br />
                <span className="font-medium">2.</span> Authorize a secure{' '}
                <a
                    href="https://wiki.polkadot.network/learn/learn-proxies/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 underline hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
                >
                    proxy account
                </a>{' '}
                to act on your behalf. This proxy account is unique to you for security.
                <br />
                One-time setup per account. You remain in control and can revoke access anytime via
                the UI. Your funds stay in your wallet.
                <br />
                <br />
                <b>Refundable deposit of 0.0931 TAO required by the chain</b> and returned when you
                revoke proxy access.
            </p>

            <div className="mb-3">
                <div className="mb-1 flex items-center justify-between">
                    <label className="text-sm font-medium">Your Account</label>
                    <div className="flex items-center gap-2">
                        <span className="bg-muted text-muted-foreground flex items-center rounded px-2 py-1 font-mono text-sm">
                            {selectedAccount?.address
                                ? formatAddress(selectedAccount.address, 4)
                                : 'Please connect your wallet'}
                        </span>
                        {selectedAccount?.address && <CopyButton value={selectedAccount.address} />}
                    </div>
                </div>
                {taoBalance !== null && !balanceLoading && (
                    <div className="text-muted-foreground mt-1 text-xs">
                        Balance: {taoBalance.toFixed(4)} TAO
                    </div>
                )}
            </div>

            {hasInsufficientBalance && (
                <div className="mb-3 rounded-md border border-yellow-200 bg-yellow-50 p-3 dark:border-yellow-800 dark:bg-yellow-950">
                    <div className="flex items-start">
                        <FiAlertCircle className="mt-0.5 mr-2 h-4 w-4 flex-shrink-0 text-yellow-600" />
                        <span className="text-xs text-yellow-800 dark:text-yellow-200">
                            Insufficient balance: at least {MIN_PROXY_BALANCE} TAO is required to
                            set up a proxy.
                        </span>
                    </div>
                </div>
            )}

            {authError && (
                <div className="mb-3 rounded-md border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-950">
                    <div className="flex items-start">
                        <FiAlertCircle className="mt-0.5 mr-2 h-4 w-4 flex-shrink-0 text-red-500" />
                        <span className="text-xs text-red-700 dark:text-red-300">{authError}</span>
                    </div>
                </div>
            )}

            {transactionStatus && !authError && (
                <div className="mb-3 flex items-center text-blue-500">
                    <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                    <span className="text-xs">{transactionStatus}</span>
                </div>
            )}

            <Button
                onClick={handleProxyAuthorization}
                disabled={
                    !selectedAccount ||
                    proxyAuthStatus === 'authorizing' ||
                    hasInsufficientBalance ||
                    balanceLoading
                }
                className="w-full"
            >
                {proxyAuthStatus === 'authorizing' ? (
                    <>
                        <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                        Setting up Proxy...
                    </>
                ) : (
                    'Authorize Proxy Account'
                )}
            </Button>
        </div>
    );
}
