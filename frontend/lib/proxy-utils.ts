'use client';

import type { WalletAccount } from '@/types/wallet';
import { retrieveProxyAccount } from './tao-api-service';
import { ensureWalletAuthenticated } from './wallet-auth';
import {
    checkProxyExists,
    addStakingProxyWithConsent,
    type TransactionStatus,
} from './subtensor-utils';
import type { ProxySigningParams, ProxySigningResult, ProxyError } from '@/types';
import type { ApiPromise } from '@polkadot/api';

/**
 * Complete proxy setup flow with single-signature UX using system.remarkWithEvent
 *
 * @param params - Parameters for the proxy authorization
 * @param account - Wallet account to sign with
 * @param onStatusChange - Status change callback
 * @returns Promise resolving to the complete proxy setup result
 */
export async function setupProxy(
    api: ApiPromise,
    params: ProxySigningParams,
    account: WalletAccount,
    onStatusChange?: (status: TransactionStatus, message?: string) => void
): Promise<{
    proxyAccountAddress: string;
    isNewAccount: boolean;
    transactionHash: string | null;
    signedConsent: ProxySigningResult;
}> {
    try {
        // Step 0: The proxy API only serves the wallet the session is
        // authenticated as, so sign in first if needed
        await ensureWalletAuthenticated(account);

        // Step 1: Retrieve or generate proxy account (stored immediately in Infisical)
        let proxyAccountData;
        try {
            proxyAccountData = await retrieveProxyAccount({
                controllerAccount: params.controllerAccount,
                proxyType: params.proxyType,
                delay: params.delay,
            });
        } catch (error) {
            const proxyError: ProxyError = {
                type: 'api',
                message: 'Failed to retrieve proxy account',
                details: error,
            };
            throw proxyError;
        }

        // Step 2: Check if proxy already exists on-chain
        const proxyExists = await checkProxyExists(
            api,
            params.controllerAccount,
            proxyAccountData.proxyAccountAddress
        );

        if (!proxyExists) {
            // Step 3: Create a compact but complete consent message
            const timestamp = new Date().toISOString();
            const consentMessage = `BITTENSOR PROXY CONSENT
                Controller: ${params.controllerAccount}
                Proxy: ${proxyAccountData.proxyAccountAddress}
                Type: ${params.proxyType}
                Delay: ${params.delay}
                Purpose: Automated staking operations
                Timestamp: ${timestamp}`;

            // Step 4: Submit combined transaction (consent + proxy setup)
            // This replaces the two separate signatures with a single on-chain transaction
            const transactionHash = await addStakingProxyWithConsent(
                api,
                proxyAccountData.proxyAccountAddress,
                params.proxyType,
                params.delay,
                consentMessage,
                {
                    account,
                    onStatusChange,
                }
            );

            // Create the signed consent result for compatibility with existing code
            const signedConsent: ProxySigningResult = {
                originalMessage: consentMessage,
                messageBytes: new TextEncoder().encode(consentMessage),
                signature: transactionHash, // Use transaction hash as signature proof
                proxyAccountAddress: proxyAccountData.proxyAccountAddress,
                controllerAccount: params.controllerAccount,
            };

            return {
                proxyAccountAddress: proxyAccountData.proxyAccountAddress,
                isNewAccount: true,
                transactionHash,
                signedConsent,
            };
        } else {
            const signedConsent: ProxySigningResult = {
                originalMessage: 'Proxy already exists',
                messageBytes: new TextEncoder().encode('Proxy already exists'),
                signature: 'existing',
                proxyAccountAddress: proxyAccountData.proxyAccountAddress,
                controllerAccount: params.controllerAccount,
            };

            return {
                proxyAccountAddress: proxyAccountData.proxyAccountAddress,
                isNewAccount: false,
                transactionHash: null,
                signedConsent,
            };
        }
    } catch (error) {
        // Sanitize error messages for known cases
        let userMessage = 'Failed to setup proxy';
        if (error instanceof Error) {
            if (error.message.toLowerCase().includes('insufficientbalance')) {
                userMessage = 'Your balance is too low to complete this transaction.';
            } else if (error.message.toLowerCase().includes('cancelled')) {
                userMessage = 'Transaction was cancelled.';
            } else {
                userMessage = error.message;
            }
        }

        const proxyError: ProxyError = {
            type: 'network',
            message: error instanceof Error ? error.message : 'Failed to setup proxy',
            details: error,
        };
        throw proxyError;
    }
}
