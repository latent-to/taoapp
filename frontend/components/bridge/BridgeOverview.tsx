'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import posthog from 'posthog-js';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { FiRefreshCw, FiCreditCard, FiChevronDown, FiShield } from 'react-icons/fi';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import Image from 'next/image';
import { usePlausible } from 'next-plausible';
import type { BridgeDisclaimerEvents } from '@/types/analytics';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import {
    TransactionStatus,
    transferTaoToAccount,
    getTxnWeightFee,
    RAO_PER_TAO,
} from '@/lib/subtensor-utils';
import { useWallet } from '@/context/wallet-context';
import { ChainKey, SelectedToken, Token, TokenKey } from '@/evm/types';

import {
    useAccount,
    useClient,
    useDisconnect,
    useWriteContract,
    useSendTransaction,
    useSwitchChain,
    useEstimateFeesPerGas,
    useSignMessage,
    useConfig,
} from 'wagmi';
import { waitForTransactionReceipt, simulateContract } from '@wagmi/core';

import { useAppKit } from '@reown/appkit/react';

import {
    CHAIN_IDS,
    LZ_CHAIN_NAMES,
    SS58_FORMAT,
    TOKEN_ADDRESSES,
    BRIDGE_ROUTES,
    TOKEN_LOGOS,
    CHAIN_INFO,
    TokenName,
    ChainName,
} from '@/evm/constants';
import { VTAOMetrics } from './vTAOMetrics';
import { ContractAddressesCard } from './ContractAddressesCard';
import { TRANSFER_PRECOMPILE_ADDRESS, transferAbi } from '@/evm/abi/transfer';
import {
    decodeAddress as decodeSS58Address,
    evmToAddress as evmToSubstrateAddress,
} from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { CopyButton } from '@/components/CopyButton';
import { Identicon } from '@polkadot/react-identicon';
import { parseUnits } from 'viem';
import { vTAOAbi } from '@/evm/abi/vTAO';
import { getLayerZeroScanLink } from '@/evm/lz/utils';
import { makeAndSendLzTx, checkApproval, doApproval, quoteSend } from '@/evm/lz/oft';
import { useReadContract } from 'wagmi';
import { useTokenBalances } from '@/hooks/evm/useBalances';

const REFRESH_INTERVAL_MS = 2000;

/** Minimum TAO per vTAO stake/unstake on Bittensor EVM (matches chain tx-size floor). */
const MIN_VTAO_STAKE_UNSTAKE_TAO = 0.002;
const MIN_VTAO_STAKE_UNSTAKE_HINT = `Min ${MIN_VTAO_STAKE_UNSTAKE_TAO} TAO`;

/**
 * TAO amount used for the on-chain min (0.002 TAO): msg.value for stake, TAO out for unstake.
 * For vTAO→TAO, prefers `toAmountStr` when set (TAO received); otherwise converts via exchange rate.
 */
function taoAmountForBtevmStakeUnstakeMin(
    fromToken: SelectedToken,
    toToken: SelectedToken,
    fromAmountStr: string,
    opts: { toAmountStr?: string; vTAOExchangeRate: bigint | undefined }
): number | null {
    const from = parseFloat(fromAmountStr);
    if (!fromAmountStr || from <= 0 || Number.isNaN(from)) {
        return null;
    }
    if (fromToken.token === 'tao' && toToken.token === 'vTAO') {
        return from;
    }
    if (fromToken.token === 'vTAO' && toToken.token === 'tao') {
        const toTrim = opts.toAmountStr?.trim() ?? '';
        if (toTrim !== '') {
            const toTao = parseFloat(toTrim);
            if (!Number.isNaN(toTao) && toTao >= 0) {
                return toTao;
            }
        }
        if (!opts.vTAOExchangeRate) {
            return null;
        }
        return from * (Number(opts.vTAOExchangeRate) / RAO_PER_TAO);
    }
    return from;
}

// Add type for transaction alerts
interface TransactionAlertType {
    id: string;
    type: 'success' | 'error' | 'warning';
    title: string;
    message: string;
    link?: string;
    isVisible: boolean;
}

// AppKit connection is handled by wagmi hooks

// ============= SHARED HELPER FUNCTIONS =============

/**
 * Calculate gas cost from gas estimate and current gas price
 * Handles both legacy (gasPrice) and EIP-1559 (maxFeePerGas) networks
 */
function calculateGasCost(gasEstimate: bigint, gasPrice: any): bigint {
    if (gasPrice?.gasPrice) {
        return gasEstimate * gasPrice.gasPrice;
    } else if (gasPrice?.maxFeePerGas) {
        return gasEstimate * gasPrice.maxFeePerGas;
    } else {
        const fallbackGasPrice = BigInt(10e9); // 10 gwei
        return gasEstimate * fallbackGasPrice;
    }
}

/**
 * Get native token symbol for a chain
 */
function getNativeTokenSymbol(chain: ChainKey): string {
    if (chain === 'substrate' || chain === 'btevm') return 'TAO';
    if (chain === 'eth' || chain === 'base' || chain === 'arbitrum' || chain === 'op') return 'ETH';
    if (chain === 'polygon') return 'MATIC';
    if (chain === 'bsc') return 'BNB';
    if (chain === 'gnosis') return 'xDAI';
    if (chain === 'bera') return 'BERA';
    return 'ETH'; // Default fallback
}

/**
 * Get native token balance key for a chain
 */
function getNativeTokenKey(chain: ChainKey): string {
    if (chain === 'substrate') return 'substrate-tao';
    if (chain === 'btevm') return 'btevm-tao';
    if (chain === 'eth') return 'eth-eth';
    if (chain === 'base') return 'base-eth';
    if (chain === 'arbitrum') return 'arbitrum-eth';
    if (chain === 'op') return 'op-eth';
    if (chain === 'polygon') return 'polygon-matic';
    if (chain === 'bsc') return 'bsc-bnb';
    if (chain === 'gnosis') return 'gnosis-xdai';
    if (chain === 'bera') return 'bera-bera';
    return 'eth-eth'; // Default fallback
}

/**
 * Check if a token is the native gas token for its chain
 */
function isNativeGasToken(chain: ChainKey, token: string): boolean {
    // TAO networks
    if ((chain === 'substrate' || chain === 'btevm') && token === 'tao') return true;
    // ETH networks
    if (
        (chain === 'eth' || chain === 'base' || chain === 'arbitrum' || chain === 'op') &&
        token === 'eth'
    )
        return true;
    // Other networks
    if (chain === 'polygon' && token === 'matic') return true;
    if (chain === 'bsc' && token === 'bnb') return true;
    if (chain === 'gnosis' && token === 'xdai') return true;
    if (chain === 'bera' && token === 'bera') return true;
    return false;
}

// ============= END SHARED HELPERS =============

// Bridge disclaimer localStorage helpers
const BRIDGE_DISCLAIMER_KEY = 'taoapp-bridge-disclaimer-signed';

function getBridgeDisclaimerStatus(walletAddress: string | undefined): boolean {
    if (!walletAddress || typeof window === 'undefined') return false;
    try {
        const stored = localStorage.getItem(`${BRIDGE_DISCLAIMER_KEY}-${walletAddress}`);
        return stored === 'true';
    } catch (error) {
        console.error('Error reading bridge disclaimer status:', error);
        return false;
    }
}

function saveBridgeDisclaimerStatus(walletAddress: string, signature: string): void {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(`${BRIDGE_DISCLAIMER_KEY}-${walletAddress}`, 'true');
        localStorage.setItem(`${BRIDGE_DISCLAIMER_KEY}-${walletAddress}-signature`, signature);
        localStorage.setItem(
            `${BRIDGE_DISCLAIMER_KEY}-${walletAddress}-timestamp`,
            new Date().toISOString()
        );
    } catch (error) {
        console.error('Error saving bridge disclaimer status:', error);
    }
}

function formatAddress(address: string) {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function evmAddressToSs58(address: string): string | null {
    try {
        return evmToSubstrateAddress(address as `0x${string}`, SS58_FORMAT);
    } catch {
        return null;
    }
}

function ConnectedEvmWallet({
    address,
    onDisconnect,
}: {
    address: string | undefined;
    onDisconnect: () => void;
}) {
    const ss58Address = address ? evmAddressToSs58(address) : null;

    return (
        <div className="bg-background flex items-start justify-between rounded-lg border p-3">
            <div className="min-w-0 space-y-1">
                <div className="flex items-center space-x-2">
                    <div className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-orange-500">
                        <FiCreditCard className="h-3 w-3 text-white" />
                    </div>
                    <span className="text-sm font-medium">
                        {address ? formatAddress(address) : 'Connected'}
                    </span>
                </div>
                {ss58Address && (
                    <div className="text-muted-foreground flex items-center gap-1 pl-8">
                        <Identicon value={ss58Address} size={16} theme="polkadot" />
                        <span className="font-mono text-xs" title={ss58Address}>
                            ({formatAddress(ss58Address)})
                        </span>
                        <CopyButton value={ss58Address} />
                        <ClickableInfoTooltip
                            ariaLabel="SS58 address explanation"
                            iconSize={12}
                            content={
                                <div className="max-w-xs text-xs">
                                    SS58 equivalent of this EVM address on the Bittensor chain.
                                </div>
                            }
                        />
                    </div>
                )}
            </div>
            <Button
                variant="ghost"
                size="sm"
                onClick={onDisconnect}
                className="h-6 shrink-0 px-2 text-xs"
            >
                Disconnect
            </Button>
        </div>
    );
}

export function BridgeOverview() {
    const [activeTab, setActiveTab] = useState<'tao-evm' | 'bridge'>('tao-evm');
    const [fromAmount, setFromAmount] = useState('');
    const [toAmount, setToAmount] = useState('');
    const [isMobile, setIsMobile] = useState(false);

    const [fromBalance, setFromBalance] = useState<number | bigint | undefined>(0);
    const [toBalance, setToBalance] = useState<number | bigint | undefined>(0);

    // Analytics
    const plausible = usePlausible<BridgeDisclaimerEvents>();

    // AppKit hooks
    const evmClient = useClient();
    const wagmiConfig = useConfig();
    const { writeContractAsync } = useWriteContract();
    const { address: evmAddress, isConnected: isEvmWalletConnected } = useAccount();
    const { disconnect: disconnectEvmWallet } = useDisconnect();
    const { sendTransactionAsync: sendEvmTransactionAsync } = useSendTransaction();
    const { switchChain } = useSwitchChain();
    const { data: gasPrice } = useEstimateFeesPerGas();
    const { signMessageAsync } = useSignMessage();

    // Bridge state
    const [fromToken, setFromToken] = useState<SelectedToken>({ chain: 'substrate', token: 'tao' });
    const [toToken, setToToken] = useState<SelectedToken>({ chain: 'btevm', token: 'tao' });

    const [isTokenModalOpen, setIsTokenModalOpen] = useState(false);
    const [modalType, setModalType] = useState<'from' | 'to'>('from');

    // Bridge disclaimer state
    const [isDisclaimerModalOpen, setIsDisclaimerModalOpen] = useState(false);
    const [isSigningDisclaimer, setIsSigningDisclaimer] = useState(false);
    const [disclaimerError, setDisclaimerError] = useState<string | null>(null);
    const [hasSignedDisclaimer, setHasSignedDisclaimer] = useState(false);

    // Transaction status and alerts
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [alerts, setAlerts] = useState<TransactionAlertType[]>([]);

    // Approval state
    const [approvalRequired, setApprovalRequired] = useState<boolean>(false);
    const [approvalTxHash, setApprovalTxHash] = useState<string | null>(null);
    const [approvalStatus, setApprovalStatus] = useState<
        'idle' | 'checking' | 'required' | 'approved' | 'error'
    >('idle');

    // Fee estimation state
    const [approvalGasEstimate, setApprovalGasEstimate] = useState<bigint | null>(null);
    const [bridgeGasEstimate, setBridgeGasEstimate] = useState<bigint | null>(null);
    const [layerZeroFee, setLayerZeroFee] = useState<{
        nativeFee: bigint;
        lzTokenFee: bigint;
    } | null>(null);
    const [bridgeFeeStatus, setBridgeFeeStatus] = useState<'idle' | 'loading' | 'error'>('idle');

    // TAO bridge fee estimation state (separate from LayerZero bridge)
    const [taoBridgeGasEstimate, setTaoBridgeGasEstimate] = useState<bigint | null>(null);
    const [taoFeeStatus, setTaoFeeStatus] = useState<'idle' | 'loading' | 'error'>('idle');

    // Wrapping fee estimation state
    const [wrappingGasEstimate, setWrappingGasEstimate] = useState<bigint | null>(null);
    const [wrappingFeeStatus, setWrappingFeeStatus] = useState<'idle' | 'loading' | 'error'>(
        'idle'
    );
    const [wrappingErrorMessage, setWrappingErrorMessage] = useState<string | null>(null); // Error message for wrapping fee estimation

    // Balance validation state
    const [insufficientBalance, setInsufficientBalance] = useState<boolean>(false);

    const maxSlippage: number = 0.005; // 0.05% TOOD: make this settable by the user

    const { api } = useSubtensorApi();
    const { selectedAccount: substrateAccount } = useWallet();

    const [balances, setBalances] = useState<{ [key: string]: number }>({});
    const [tokens, setTokens] = useState<Token[]>([]);

    const getAvailableTokens = useCallback(
        (type: 'from' | 'to'): SelectedToken[] => {
            const tokens: SelectedToken[] = [];

            if (type === 'from') {
                // For 'from', show all available tokens
                const tokens_ = Object.entries(BRIDGE_ROUTES).reduce((acc, [chain, tokens]) => {
                    Object.keys(tokens).map(token => {
                        acc.push({ chain, token } as SelectedToken);
                    });
                    return acc;
                }, [] as SelectedToken[]);
                tokens.push(...tokens_);
            } else {
                // Can bridge to self from self
                const tokens_ = (BRIDGE_ROUTES[fromToken.chain] as any)[fromToken.token].map(
                    (toChain: string) => {
                        return { chain: toChain, token: fromToken.token } as SelectedToken;
                    }
                );
                tokens.push(...tokens_);

                // Can swap tokens if on btevm and vTAO or tao "wrap/unwrap"
                if (fromToken.chain === 'btevm' && fromToken.token === 'vTAO') {
                    tokens.push({ chain: 'btevm', token: 'tao' });
                } else if (fromToken.chain === 'btevm' && fromToken.token === 'tao') {
                    tokens.push({ chain: 'btevm', token: 'vTAO' });
                }
            }

            return tokens;
        },
        [fromToken]
    );

    // Get all tokens from the bridge routes
    useEffect(() => {
        const allTokens = new Set<string>();
        const tokens_: Token[] = [];

        // Add all 'from' tokens
        Object.entries(BRIDGE_ROUTES).forEach(([chain, tokenRoutes]) => {
            Object.keys(tokenRoutes).forEach(token => {
                const key = `${chain}-${token}`;
                if (!allTokens.has(key)) {
                    allTokens.add(key);
                    const tokenAddress = TOKEN_ADDRESSES[token as TokenName]?.[chain as ChainName];
                    tokens_.push({ chain, token, tokenAddress } as Token);
                }
            });
        });

        // Add the native token for the from-chain
        tokens_.push({
            chain: fromToken.chain,
            token: getNativeTokenSymbol(fromToken.chain).toLowerCase() as TokenKey,
            tokenAddress: undefined, // native token has no address
        });
        console.debug('tokens_', tokens_);

        setTokens(tokens_);
    }, [fromToken.chain]);

    const { data: tokenBalances, refetch: refetchTokenBalances } = useTokenBalances(
        evmAddress || '0x',
        substrateAccount?.address || '',
        tokens,
        REFRESH_INTERVAL_MS
    );

    useEffect(() => {
        if (tokenBalances) {
            let balances_: { [key: string]: number } = {};
            for (const token of tokens) {
                const balanceKey = `${token.chain}-${token.token}`;
                const tokenBalanceData = tokenBalances[balanceKey];
                if (!tokenBalanceData) continue;
                balances_[balanceKey] =
                    Number(tokenBalanceData?.value || 0) / 10 ** tokenBalanceData?.decimals;
            }

            // Only update state if values have actually changed
            setBalances(prev => {
                const hasChanges = Object.entries(balances_).some(
                    ([key, value]) => prev[key] !== value
                );
                if (hasChanges) {
                    return { ...prev, ...balances_ };
                }
                return prev;
            });
        }
    }, [tokenBalances, tokens]);

    // Get vTAO exchange rate for conversions
    const { data: vTAOExchangeRate } = useReadContract({
        address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
        abi: vTAOAbi,
        functionName: 'vTAOtoTAO',
        args: [BigInt(1e18)],
        chainId: CHAIN_IDS['btevm']!,
        query: {
            refetchInterval: 5000, // 5 seconds
        },
    });

    // Check if we're on mobile
    useEffect(() => {
        const checkIsMobile = () => {
            setIsMobile(window.innerWidth < 768);
        };

        checkIsMobile();
        window.addEventListener('resize', checkIsMobile);
        return () => window.removeEventListener('resize', checkIsMobile);
    }, []);

    // Check if user has signed the disclaimer (for EVM wallet)
    useEffect(() => {
        const hasSignedForEvmWallet = getBridgeDisclaimerStatus(evmAddress);
        setHasSignedDisclaimer(hasSignedForEvmWallet);
    }, [evmAddress]);

    // AppKit connection is handled automatically by the hooks

    const handleSetFromToken = useCallback(
        (selectedToken: SelectedToken) => {
            setFromToken(selectedToken);

            // Switch the network for EVM, if needed
            if (selectedToken.chain === 'substrate') {
                switchChain({
                    chainId: CHAIN_IDS['btevm']!,
                });
            } else {
                switchChain({
                    chainId: CHAIN_IDS[selectedToken.chain]!,
                });
                if (selectedToken.chain !== 'btevm') {
                    if (toToken.token !== 'vTAO') {
                        // if fromToken is not vTAO.btevm,
                        // and toToken is not vTAO, set to vTAO.btevm
                        setToToken({ chain: 'btevm', token: 'vTAO' });
                    }
                }
            }
        },
        [switchChain, toToken]
    );

    const handleSetActiveTab = (value: string) => {
        // Check if trying to access bridge tab
        if (value === 'bridge') {
            // Check if disclaimer has been signed
            if (!hasSignedDisclaimer) {
                // Show disclaimer modal
                setIsDisclaimerModalOpen(true);
                return; // Don't switch tabs yet
            }
        }

        setActiveTab(value as 'tao-evm' | 'bridge');

        if (value === 'tao-evm') {
            // pick defaults on swap tab
            handleSetFromToken({ chain: 'substrate', token: 'tao' });
            handleSetToToken({ chain: 'btevm', token: 'tao' });
        } else {
            handleSetFromToken({ chain: 'btevm', token: 'tao' });
            handleSetToToken({ chain: 'btevm', token: 'vTAO' });
        }
    };

    const handleSignDisclaimer = async () => {
        if (!evmAddress || !isEvmWalletConnected) {
            setDisclaimerError('Please connect your EVM wallet to sign the disclaimer.');
            return;
        }

        setIsSigningDisclaimer(true);
        setDisclaimerError(null);

        try {
            const disclaimerMessage =
                'I acknowledge that I understand the risks associated with using cross-chain bridges, ' +
                'including but not limited to smart contract vulnerabilities, network failures, and potential loss of funds. ' +
                'I confirm that I have conducted my own research and accept full responsibility for any consequences ' +
                'arising from the use of this bridge.\n\n' +
                `Address: ${evmAddress}`;

            const signature = await signMessageAsync({ message: disclaimerMessage });

            // Save the signature status for this specific address
            saveBridgeDisclaimerStatus(evmAddress, signature);
            setHasSignedDisclaimer(true);
            setIsDisclaimerModalOpen(false);

            // Track the disclaimer signature in telemetry
            plausible('bridge_disclaimer_signed', {
                props: {
                    address: evmAddress,
                    message: disclaimerMessage,
                    signature: signature,
                    timestamp: new Date().toISOString(),
                },
            });
            posthog.capture('bridge_disclaimer_signed', {
                address: evmAddress,
                timestamp: new Date().toISOString(),
            });

            setActiveTab('bridge');
            handleSetFromToken({ chain: 'btevm', token: 'tao' });
            handleSetToToken({ chain: 'btevm', token: 'vTAO' });
        } catch (error) {
            console.error('Error signing disclaimer:', error);
            setDisclaimerError(
                error instanceof Error
                    ? error.message
                    : 'Failed to sign disclaimer. Please try again.'
            );
        } finally {
            setIsSigningDisclaimer(false);
        }
    };

    // Initial load: cache all page tokens
    useEffect(() => {
        if (!api) return;
    }, [api, evmAddress, substrateAccount?.address]);

    // Calculate to-amount based on from-amount and token pair
    const calculateToAmount = useCallback(
        (fromAmount: string, fromToken: SelectedToken, toToken: SelectedToken): string => {
            if (!fromAmount || parseFloat(fromAmount) <= 0) {
                return '';
            }

            const amount = parseFloat(fromAmount);

            // For vTAO to TAO conversion
            if (fromToken.token === 'vTAO' && toToken.token === 'tao' && vTAOExchangeRate) {
                const exchangeRate = Number(vTAOExchangeRate) / RAO_PER_TAO; // Convert from wei to TAO
                const toAmount = amount * exchangeRate;
                return toAmount.toFixed(9);
            }

            // For TAO to vTAO conversion
            if (fromToken.token === 'tao' && toToken.token === 'vTAO' && vTAOExchangeRate) {
                const exchangeRate = Number(vTAOExchangeRate) / RAO_PER_TAO; // Convert from wei to TAO
                const toAmount = amount / exchangeRate;
                return toAmount.toFixed(9);
            }

            // For all other cases (same token or different chains), use 1:1 ratio
            return fromAmount;
        },
        [vTAOExchangeRate]
    );

    // Calculate to-amount based on from-amount and token pair
    const calculateFromAmount = useCallback(
        (toAmount: string, fromToken: SelectedToken, toToken: SelectedToken): string => {
            if (!toAmount || parseFloat(toAmount) <= 0) {
                return '';
            }

            const parsedValue = parseFloat(toAmount);

            let calculatedFromAmount: string = toAmount;
            // For TAO to vTAO conversion (reverse of vTAO to TAO)
            if (fromToken.token === 'tao' && toToken.token === 'vTAO' && vTAOExchangeRate) {
                const exchangeRate = Number(vTAOExchangeRate) / RAO_PER_TAO; // Convert from wei to TAO
                const fromAmount = parsedValue * exchangeRate;
                calculatedFromAmount = fromAmount.toFixed(9);
            }
            // For vTAO to TAO conversion (reverse of TAO to vTAO)
            else if (fromToken.token === 'vTAO' && toToken.token === 'tao' && vTAOExchangeRate) {
                const exchangeRate = Number(vTAOExchangeRate) / RAO_PER_TAO; // Convert from wei to TAO
                const fromAmount = parsedValue / exchangeRate;
                calculatedFromAmount = fromAmount.toFixed(9);
            }

            // For all other cases (same token or different chains), use 1:1 ratio
            return calculatedFromAmount;
        },
        [vTAOExchangeRate]
    );

    // Update displayed balances when tokens change
    useEffect(() => {
        const fromKey = `${fromToken.chain}-${fromToken.token}`;
        const toKey = `${toToken.chain}-${toToken.token}`;
        console.log('fromKey', fromKey);
        console.log('toKey', toKey);
        console.log('balances', balances);

        setFromBalance(balances[fromKey] || 0);
        setToBalance(balances[toKey] || 0);
    }, [fromToken, toToken, balances]);

    // Check approval for vTAO to vTAO routes
    const checkApprovalForRoute = useCallback(
        async (fromToken: SelectedToken, _toToken: SelectedToken, amount: string) => {
            // Only check approval for vTAO to vTAO routes
            if (
                fromToken.chain === 'substrate' || // no approvals for substrate
                fromToken.token === 'tao' // no approvals for tao (native token)
            ) {
                setApprovalRequired(false);
                setApprovalStatus('idle');
                return;
            }

            if (!amount || parseFloat(amount) <= 0) {
                setApprovalRequired(false);
                setApprovalStatus('idle');
                return;
            }

            if (!evmAddress || !isEvmWalletConnected || !wagmiConfig || !evmClient) {
                setApprovalRequired(false);
                setApprovalStatus('idle');
                return;
            }

            try {
                setApprovalStatus('checking');

                // Check if we're on the correct chain
                const requiredChainId = CHAIN_IDS[fromToken.chain];
                if (requiredChainId && evmClient?.chain?.id !== requiredChainId) {
                    console.log(
                        `Need to switch to chain ${fromToken.chain} (${requiredChainId}), currently on ${evmClient?.chain?.id}`
                    );
                    setApprovalRequired(false);
                    setApprovalStatus('idle');
                    return;
                }

                const amountUnits = parseUnits(amount, 18);
                const gasLimit = BigInt(4_000_000);

                let oftAddress: `0x${string}` | null =
                    TOKEN_ADDRESSES['vTAO']?.[fromToken.chain] || null;
                if (fromToken.chain === 'btevm') {
                    // Use btevm oft adapter address for btevm
                    oftAddress = TOKEN_ADDRESSES['vTAO-oft-adapter']['btevm'] || null;
                }

                if (!oftAddress) {
                    setApprovalRequired(false);
                    setApprovalStatus('idle');
                    return;
                }

                const approvalResult = await checkApproval(
                    { wagmiConfig },
                    LZ_CHAIN_NAMES[fromToken.chain as keyof typeof LZ_CHAIN_NAMES],
                    oftAddress,
                    amountUnits,
                    evmAddress,
                    gasLimit
                );

                if (approvalResult.approval) {
                    setApprovalRequired(true);
                    setApprovalStatus('required');
                    console.log('Approval gas estimate:', approvalResult.gasEstimate);
                    setApprovalGasEstimate(approvalResult.gasEstimate || null);
                } else {
                    setApprovalRequired(false);
                    setApprovalStatus('approved');
                    setApprovalGasEstimate(null);
                }
            } catch (error) {
                console.error('Error checking approval:', error);
                setApprovalRequired(false);
                setApprovalStatus('error');
            }
        },
        [evmAddress, isEvmWalletConnected, wagmiConfig, evmClient]
    );

    // Estimate bridge fees using quoteSend
    const estimateBridgeFees = useCallback(
        async (fromToken: SelectedToken, toToken: SelectedToken, amount: string) => {
            // Only estimate fees for vTAO to vTAO routes
            if (
                fromToken.token !== 'vTAO' ||
                toToken.token !== 'vTAO' ||
                fromToken.chain === 'substrate' ||
                toToken.chain === 'substrate'
            ) {
                setBridgeGasEstimate(null);
                setLayerZeroFee(null);
                setBridgeFeeStatus('idle'); // don't impact fee status
                return;
            }

            if (!amount || parseFloat(amount) <= 0) {
                setBridgeGasEstimate(null);
                setLayerZeroFee(null);
                setBridgeFeeStatus('idle');
                return;
            }

            if (!evmAddress || !isEvmWalletConnected || !evmClient) {
                setBridgeGasEstimate(null);
                setLayerZeroFee(null);
                setBridgeFeeStatus('idle');
                return;
            }

            try {
                setBridgeFeeStatus('loading');

                const amountUnits = parseUnits(amount, 18);
                const gasLimit = BigInt(4_000_000);

                let oftAddress: `0x${string}` | null =
                    TOKEN_ADDRESSES['vTAO']?.[fromToken.chain] || null;
                if (fromToken.chain === 'btevm') {
                    oftAddress = TOKEN_ADDRESSES['vTAO-oft-adapter']['btevm'] || null;
                }

                if (!oftAddress) {
                    setBridgeGasEstimate(null);
                    setLayerZeroFee(null);
                    setBridgeFeeStatus('idle');
                    return;
                }

                const quoteResult = await quoteSend(
                    { wagmiConfig },
                    LZ_CHAIN_NAMES[fromToken.chain as keyof typeof LZ_CHAIN_NAMES],
                    LZ_CHAIN_NAMES[toToken.chain as keyof typeof LZ_CHAIN_NAMES],
                    oftAddress,
                    amountUnits,
                    maxSlippage,
                    evmAddress,
                    evmAddress,
                    gasLimit
                );

                if (quoteResult) {
                    console.log('Bridge gas estimate:', quoteResult.gasEstimate);
                    console.log('LayerZero fee:', quoteResult.msgFee);
                    setBridgeGasEstimate(quoteResult.gasEstimate || null);
                    setLayerZeroFee(quoteResult.msgFee);
                } else {
                    setBridgeGasEstimate(null);
                    setLayerZeroFee(null);
                }
                setBridgeFeeStatus('idle');
            } catch (error) {
                console.error('Error estimating bridge fees:', error);
                setBridgeGasEstimate(null);
                setLayerZeroFee(null);
                setBridgeFeeStatus('error');
            }
        },
        [evmAddress, isEvmWalletConnected, wagmiConfig, evmClient]
    );

    // Estimate gas for TAO bridge (Substrate <-> EVM)
    const estimateTaoBridgeFees = useCallback(
        async (fromToken: SelectedToken, toToken: SelectedToken, amount: string) => {
            // Only estimate fees for TAO bridge routes
            if (
                fromToken.token !== 'tao' ||
                toToken.token !== 'tao' ||
                (fromToken.chain !== 'substrate' && fromToken.chain !== 'btevm') ||
                (toToken.chain !== 'substrate' && toToken.chain !== 'btevm')
            ) {
                // exit early
                return;
            }

            if (!amount || parseFloat(amount) <= 0) {
                setTaoBridgeGasEstimate(null);
                return;
            }

            try {
                setTaoFeeStatus('loading');

                if (fromToken.chain === 'substrate' && toToken.chain === 'btevm') {
                    // Substrate to EVM: Estimate Substrate transaction fee
                    if (!api || !substrateAccount || !evmAddress) {
                        setTaoBridgeGasEstimate(null);
                        setTaoFeeStatus('idle');
                        return;
                    }

                    try {
                        // Get the EVM address as SS58 format for fee estimation
                        const evmAddressAsSS58 = evmToSubstrateAddress(
                            evmAddress as `0x${string}`,
                            SS58_FORMAT
                        );

                        const feeInRao = await getTxnWeightFee(
                            api,
                            substrateAccount.address,
                            'transfer',
                            { recipientAddress: evmAddressAsSS58, amount: parseFloat(amount) }
                        );

                        // Set TAO bridge gas estimate for Substrate transaction
                        setTaoBridgeGasEstimate(BigInt(feeInRao));
                    } catch (error) {
                        console.error('Error estimating Substrate transfer fee:', error);
                        setTaoBridgeGasEstimate(BigInt(0));
                        setTaoFeeStatus('error');
                        return;
                    }
                } else if (fromToken.chain === 'btevm' && toToken.chain === 'substrate') {
                    // EVM to Substrate: Estimate EVM transaction fee
                    if (!evmAddress || !isEvmWalletConnected || !evmClient || !substrateAccount) {
                        setTaoBridgeGasEstimate(null);
                        setTaoFeeStatus('idle');
                        return;
                    }

                    try {
                        // Convert substrate address to bytes32 format for the precompile
                        const substrateAddressAsBytes32 = decodeSS58Address(
                            substrateAccount.address
                        );
                        const substrateAddressAsBytes32Hex = u8aToHex(substrateAddressAsBytes32);

                        // Estimate gas for the transfer precompile call using wagmi
                        const gasEstimate = await simulateContract(wagmiConfig, {
                            address: TRANSFER_PRECOMPILE_ADDRESS,
                            abi: transferAbi,
                            functionName: 'transfer',
                            args: [
                                substrateAddressAsBytes32Hex, // to (substrate address in bytes32)
                            ],
                            value: parseUnits(amount, 18), // amount sent as msg.value
                            account: evmAddress,
                        });

                        // Extract gas estimate from simulation result
                        const gasLimit = gasEstimate.request?.gas || BigInt(200000); // fallback gas limit

                        setTaoBridgeGasEstimate(gasLimit);
                    } catch (error) {
                        console.error('Error estimating EVM transfer gas:', error);
                        setTaoBridgeGasEstimate(null);
                        setTaoFeeStatus('error');
                        return;
                    }
                }

                setTaoFeeStatus('idle');
            } catch (error) {
                console.error('Error estimating TAO bridge fees:', error);
                setTaoBridgeGasEstimate(null);
                setTaoFeeStatus('error');
            }
        },
        [api, substrateAccount, evmAddress, isEvmWalletConnected, wagmiConfig, evmClient]
    );

    const estimateWrappingFees = useCallback(
        async (
            fromToken: SelectedToken,
            toToken: SelectedToken,
            fromAmountStr: string,
            toAmountStr: string
        ) => {
            // Only estimate fees for wrapping routes
            if (
                fromToken.chain !== 'btevm' ||
                toToken.chain !== 'btevm' ||
                (fromToken.token === 'vTAO' && toToken.token !== 'tao') ||
                (fromToken.token === 'tao' && toToken.token !== 'vTAO')
            ) {
                setWrappingGasEstimate(null);
                setWrappingFeeStatus('idle');
                setWrappingErrorMessage(null);
                return;
            }

            if (!fromAmountStr || parseFloat(fromAmountStr) <= 0) {
                setWrappingGasEstimate(null);
                setWrappingFeeStatus('idle');
                setWrappingErrorMessage(null);
                return;
            }

            const taoForMin = taoAmountForBtevmStakeUnstakeMin(fromToken, toToken, fromAmountStr, {
                toAmountStr: toAmountStr,
                vTAOExchangeRate,
            });
            if (taoForMin !== null && taoForMin < MIN_VTAO_STAKE_UNSTAKE_TAO) {
                setWrappingGasEstimate(null);
                setWrappingFeeStatus('error');
                setWrappingErrorMessage(MIN_VTAO_STAKE_UNSTAKE_HINT);
                return;
            }

            if (!evmAddress || !isEvmWalletConnected || !wagmiConfig) {
                setWrappingGasEstimate(null);
                setWrappingFeeStatus('idle');
                setWrappingErrorMessage(null);
                return;
            }

            try {
                setWrappingFeeStatus('loading');

                let gasEstimate;

                // Different simulation based on wrap vs unwrap
                if (fromToken.token === 'tao' && toToken.token === 'vTAO') {
                    // Wrapping TAO -> vTAO: call stake with msg.value
                    gasEstimate = await simulateContract(wagmiConfig, {
                        address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
                        abi: vTAOAbi,
                        functionName: 'stake',
                        args: [evmAddress],
                        value: parseUnits(fromAmountStr, 18),
                        account: evmAddress,
                    });
                } else if (fromToken.token === 'vTAO' && toToken.token === 'tao') {
                    // Unwrapping vTAO -> TAO: call unstake with amount
                    gasEstimate = await simulateContract(wagmiConfig, {
                        address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
                        abi: vTAOAbi,
                        functionName: 'unstake',
                        args: [parseUnits(fromAmountStr, 18)],
                        account: evmAddress,
                    });
                }

                // Extract gas estimate from simulation result
                const gasLimit = gasEstimate?.request?.gas || BigInt(200000); // fallback gas limit

                setWrappingGasEstimate(gasLimit);
                setWrappingFeeStatus('idle');
                setWrappingErrorMessage(null);
            } catch (error) {
                const taoForMinCatch = taoAmountForBtevmStakeUnstakeMin(
                    fromToken,
                    toToken,
                    fromAmountStr,
                    { toAmountStr: toAmountStr, vTAOExchangeRate }
                );
                const belowMinStake =
                    taoForMinCatch !== null &&
                    taoForMinCatch > 0 &&
                    taoForMinCatch < MIN_VTAO_STAKE_UNSTAKE_TAO;

                // Parse error message from contract execution error
                let errorMessage = 'Error';
                if (error && typeof error === 'object' && 'message' in error) {
                    const errorStr = String(error.message);
                    const evmErrorMatch = errorStr.match(/evm error:\s*(\w+)/i);
                    if (evmErrorMatch && evmErrorMatch[1]) {
                        // Format the error by adding spaces before capital letters
                        errorMessage = evmErrorMatch[1].replace(/([A-Z])/g, ' $1').trim();
                    }
                }

                if (belowMinStake) {
                    errorMessage = MIN_VTAO_STAKE_UNSTAKE_HINT;
                } else {
                    console.error('Error estimating wrapping fees:', error);
                }

                setWrappingErrorMessage(errorMessage);
                setWrappingGasEstimate(null);
                setWrappingFeeStatus('error');
            }
        },
        [evmAddress, isEvmWalletConnected, wagmiConfig, vTAOExchangeRate]
    );

    useEffect(() => {
        setApprovalRequired(false);
        setApprovalStatus('idle');
        setApprovalTxHash(null);
        setInsufficientBalance(false); // Clear insufficient balance state when tokens change
    }, [fromToken, fromAmount]);

    useEffect(() => {
        // check fees and approval when amount changes
        // Check approval for vTAO to vTAO routes when amount changes
        checkApprovalForRoute(fromToken, toToken, fromAmount);

        // Estimate bridge fees when amount changes
        estimateBridgeFees(fromToken, toToken, fromAmount);

        // Estimate TAO bridge fees when amount changes
        estimateTaoBridgeFees(fromToken, toToken, fromAmount);

        // Estimate wrapping fees when amount changes
        estimateWrappingFees(fromToken, toToken, fromAmount, toAmount);
    }, [
        fromAmount,
        toAmount,
        fromToken,
        toToken,
        checkApprovalForRoute,
        estimateBridgeFees,
        estimateTaoBridgeFees,
        estimateWrappingFees,
    ]);

    // AppKit handles connection/disconnection automatically
    const handleDisconnect = useCallback(() => {
        disconnectEvmWallet();
    }, [disconnectEvmWallet]);

    const handleMaxClick = useCallback(() => {
        // Reserve amount for transaction fees only if sending the native gas token
        let feeReserve = 0;
        if (
            isNativeGasToken(fromToken.chain, fromToken.token as string) &&
            (activeTab === 'tao-evm' || activeTab === 'bridge')
        ) {
            feeReserve = 0.002;
        }

        console.log('feeReserve', feeReserve);

        let maxAmountNum = Number(fromBalance) - feeReserve;
        if (maxAmountNum < 0) maxAmountNum = 0;

        const maxAmountStr = maxAmountNum.toString();
        setFromAmount(maxAmountStr);
        setToAmount(calculateToAmount(maxAmountStr, fromToken, toToken));

        // Check approval for vTAO to vTAO routes when max amount is set
        checkApprovalForRoute(fromToken, toToken, maxAmountStr);
    }, [fromToken, toToken, fromBalance, activeTab, checkApprovalForRoute, calculateToAmount]);

    const handleFromAmountChange = useCallback(
        (value: string) => {
            // Prevent negative values - if the value is negative or starts with '-', don't update
            if (value.startsWith('-') || (value !== '' && parseFloat(value) < 0)) {
                return;
            }

            setFromAmount(value);

            // Clear insufficient balance state immediately when user starts typing
            setInsufficientBalance(false);

            // Calculate to-amount based on from-amount and token pair first
            const calculatedToAmount = calculateToAmount(value, fromToken, toToken);
            setToAmount(calculatedToAmount);

            // Validate amount against balance
            if (value && parseFloat(value) > 0) {
                const enteredAmount = parseFloat(value);
                const availableBalance = Number(fromBalance) || 0;

                if (enteredAmount > availableBalance) {
                    setInsufficientBalance(true);
                    // Don't return here - we want to show the calculated to-amount even if insufficient
                }
            }
        },
        [fromBalance, fromToken, toToken, calculateToAmount]
    );

    const handleToAmountChange = useCallback(
        (value: string) => {
            setToAmount(value);

            // Clear insufficient balance state immediately when user starts typing
            setInsufficientBalance(false);

            // Calculate from-amount based on to-amount and token pair
            if (!value || value.trim() === '') {
                setFromAmount('');
                return;
            }

            const parsedValue = parseFloat(value);
            if (isNaN(parsedValue) || parsedValue < 0) {
                setFromAmount('');
                return;
            }

            let calculatedFromAmount = '';

            calculatedFromAmount = calculateFromAmount(value, fromToken, toToken);

            // Set from-amount first so it's always displayed
            setFromAmount(calculatedFromAmount);

            // Validate calculated from-amount against balance
            if (calculatedFromAmount && parseFloat(calculatedFromAmount) > 0) {
                const calculatedAmount = parseFloat(calculatedFromAmount);
                const availableBalance = Number(fromBalance) || 0;

                if (calculatedAmount > availableBalance) {
                    setInsufficientBalance(true);
                    // Don't return here - we want to show the calculated amount even if insufficient
                }
            }
        },
        [fromBalance, fromToken, toToken, vTAOExchangeRate]
    );

    const handleRefreshBalance = useCallback(() => {
        refetchTokenBalances();
    }, [refetchTokenBalances]);

    const openTokenModal = useCallback((type: 'from' | 'to') => {
        setModalType(type);
        setIsTokenModalOpen(true);
    }, []);

    const handleSetToToken = useCallback((selectedToken: SelectedToken) => {
        if (selectedToken.token === 'tao' || selectedToken.chain === 'substrate') {
            setToToken(selectedToken);
            return;
        }

        // ignore
        const tokenAddress = (TOKEN_ADDRESSES[selectedToken.token] as any)[selectedToken.chain];
        setToToken({ ...selectedToken, tokenAddress });
    }, []);

    const handleSwapDirection = useCallback(() => {
        // Swap the amounts
        const tempFromAmount = fromAmount;
        const tempFromToken = fromToken;
        const tempFromBalance = fromBalance;
        const tempToAmount = toAmount;

        setFromAmount(tempToAmount);
        handleSetFromToken(toToken);
        setFromBalance(toBalance);

        setToAmount(tempFromAmount);
        handleSetToToken(tempFromToken);
        setToBalance(tempFromBalance);

        // Clear TAO bridge gas estimates when swapping direction
        setTaoBridgeGasEstimate(null);
        setTaoFeeStatus('idle');
    }, [
        fromToken,
        toToken,
        fromBalance,
        toBalance,
        handleSetFromToken,
        handleSetToToken,
        fromAmount,
        toAmount,
    ]);

    const handleTokenSelect = (selectedToken: SelectedToken) => {
        if (modalType === 'from') {
            handleSetFromToken(selectedToken);
            // update from-token balance

            // Auto-select a valid destination token - simplified approach
            const availableTokens = getAvailableTokens('to');
            if (availableTokens.length > 0) {
                const isInAvailableTokens = availableTokens.some(
                    token =>
                        token.chain === selectedToken.chain && token.token === selectedToken.token
                );
                if (isInAvailableTokens) {
                    setIsTokenModalOpen(false);
                    return; // already good!
                }
            }

            if (selectedToken.chain === 'substrate' && selectedToken.token === 'tao') {
                setToToken({ chain: 'btevm', token: 'tao' });
            } else if (selectedToken.chain === 'btevm' && selectedToken.token === 'tao') {
                setToToken({ chain: 'substrate', token: 'tao' });
            } else if (selectedToken.chain === 'btevm' && selectedToken.token === 'vTAO') {
                handleSetToToken({ chain: 'base', token: 'vTAO' }); // default
            } else {
                // Default fallback
                handleSetToToken({ chain: 'btevm', token: 'vTAO' });
            }
        } else {
            handleSetToToken(selectedToken);
        }
        setIsTokenModalOpen(false);
    };

    // Function to show an alert
    const showAlert = useCallback(
        (type: 'success' | 'error' | 'warning', title: string, message: string, link?: string) => {
            // For error alerts, check if we already have the same error message visible
            if (type === 'error') {
                const existingErrors = alerts.filter(
                    a =>
                        a.isVisible &&
                        a.type === 'error' &&
                        a.title === title &&
                        a.message === message &&
                        a.link === link
                );

                if (existingErrors.length > 0) {
                    // We already have this exact error alert showing, don't add another
                    return;
                }
            }

            const newAlert: TransactionAlertType = {
                id: Date.now().toString(), // Unique ID for each alert
                type,
                title,
                message,
                link,
                isVisible: true,
            };

            // Add the new alert
            setAlerts(prev => [...prev, newAlert]);

            // Auto-hide only success alerts after 20 seconds
            if (type === 'success') {
                setTimeout(() => {
                    setAlerts(prev =>
                        prev.map(alert =>
                            alert.id === newAlert.id ? { ...alert, isVisible: false } : alert
                        )
                    );
                }, 20000);
            }
        },
        [alerts]
    );

    // Function to hide an alert by ID
    const hideAlert = (alertId: string) => {
        setAlerts(prev =>
            prev.map(alert => (alert.id === alertId ? { ...alert, isVisible: false } : alert))
        );
    };

    // Handle approval transaction
    const handleApproval = useCallback(async () => {
        if (!fromAmount || !evmAddress || !isEvmWalletConnected) return;

        try {
            setApprovalStatus('checking');
            showAlert(
                'warning',
                'Approving Tokens',
                'Please approve the transaction in your wallet'
            );

            const amountUnits = parseUnits(fromAmount, 18);
            const gasLimit = BigInt(4_000_000);

            let oftAddress: `0x${string}` | null =
                TOKEN_ADDRESSES['vTAO']?.[fromToken.chain] || null;
            if (fromToken.chain === 'btevm') {
                oftAddress = TOKEN_ADDRESSES['vTAO-oft-adapter']['btevm'] || null;
            }

            if (!oftAddress) {
                showAlert('error', 'Approval Failed', 'Invalid token address');
                setApprovalStatus('error');
                return;
            }

            const approvalTxHash = await doApproval(
                {
                    waitForTransactionReceipt,
                    wagmiConfig,
                },
                LZ_CHAIN_NAMES[fromToken.chain as keyof typeof LZ_CHAIN_NAMES],
                oftAddress,
                amountUnits,
                evmAddress,
                gasLimit
            );

            if (approvalTxHash) {
                setApprovalTxHash(approvalTxHash);

                // Clear any existing approval-related alerts before showing success
                setAlerts(prev =>
                    prev.map(alert => {
                        if (alert.title.includes('Approving') || alert.title.includes('Approval')) {
                            return { ...alert, isVisible: false };
                        }
                        return alert;
                    })
                );

                showAlert('success', 'Approval Confirmed', 'Tokens approved for bridging');

                // Wait for transaction confirmation
                await waitForTransactionReceipt(wagmiConfig, {
                    hash: approvalTxHash,
                    confirmations: 1,
                });

                setApprovalRequired(false);
                setApprovalStatus('approved');
                setApprovalGasEstimate(null);
            }
        } catch (error: any) {
            console.error('Approval failed:', error);

            // Clear any existing approval-related alerts before showing new alert
            setAlerts(prev =>
                prev.map(alert => {
                    if (alert.title.includes('Approving') || alert.title.includes('Approval')) {
                        return { ...alert, isVisible: false };
                    }
                    return alert;
                })
            );

            if (isUserCancellation(error)) {
                showAlert('error', 'Approval Cancelled', 'Transaction was cancelled by user');

                // Auto-hide the cancelled alert after 3 seconds
                setTimeout(() => {
                    setAlerts(prev =>
                        prev.map(alert => {
                            if (alert.title === 'Approval Cancelled') {
                                return { ...alert, isVisible: false };
                            }
                            return alert;
                        })
                    );
                }, 3000);

                setApprovalStatus('idle');
            } else {
                showAlert(
                    'error',
                    'Approval Failed',
                    error.message || error.shortMessage || 'There was an error approving the tokens'
                );
                setApprovalStatus('error');
            }
        }
    }, [fromAmount, evmAddress, isEvmWalletConnected, fromToken, showAlert, wagmiConfig]);

    // Helper function to clear transaction status alerts
    const clearTransactionAlerts = () => {
        setAlerts(prev =>
            prev.map(alert => {
                if (
                    alert.title.includes('Transaction') ||
                    alert.title.includes('Waiting') ||
                    alert.title.includes('Preparing') ||
                    alert.title.includes('Broadcasting')
                ) {
                    return { ...alert, isVisible: false };
                }
                return alert;
            })
        );
    };

    // Helper function to check if error is user cancellation
    const isUserCancellation = (error: any): boolean => {
        return (
            error.message?.includes('User rejected') ||
            error.message?.includes('User denied') ||
            error.message?.includes('cancelled') ||
            error.message?.includes('rejected') ||
            error.message?.includes('denied') ||
            error.message?.includes('aborted') ||
            error.message?.includes('User cancelled') ||
            error.message?.includes('Transaction was rejected') ||
            error.shortMessage?.includes('User rejected') ||
            error.shortMessage?.includes('User denied') ||
            error.shortMessage?.includes('cancelled') ||
            error.shortMessage?.includes('rejected') ||
            error.shortMessage?.includes('denied') ||
            error.shortMessage?.includes('aborted') ||
            error.reason?.includes('User rejected') ||
            error.reason?.includes('User denied') ||
            error.reason?.includes('cancelled') ||
            error.reason?.includes('rejected') ||
            error.reason?.includes('denied') ||
            error.reason?.includes('aborted') ||
            error.code === 4001 || // MetaMask user rejection
            error.code === 'ACTION_REJECTED' ||
            error.code === 'USER_REJECTED' ||
            error.name === 'UserRejectedRequestError' ||
            error.name === 'TransactionRejectedError' ||
            error.name === 'AbortError'
        );
    };

    // Helper function to check if error is rate limiting
    const isRateLimitError = (error: any): boolean => {
        const errorString = JSON.stringify(error).toLowerCase();
        const messageString = (error.message || error.shortMessage || '').toLowerCase();

        return (
            messageString.includes('rate limit') ||
            errorString.includes('rate limit') ||
            messageString.includes('being rate limited') ||
            errorString.includes('rate-limit')
        );
    };

    // Helper function to handle transaction errors consistently
    const handleTransactionError = useCallback(
        (error: any, _context: string) => {
            clearTransactionAlerts();

            if (isUserCancellation(error)) {
                showAlert('error', 'Transaction Cancelled', 'Transaction was cancelled by user');

                // Auto-hide the cancelled alert after 3 seconds
                setTimeout(() => {
                    setAlerts(prev =>
                        prev.map(alert => {
                            if (alert.title === 'Transaction Cancelled') {
                                return { ...alert, isVisible: false };
                            }
                            return alert;
                        })
                    );
                }, 3000);
            } else if (isRateLimitError(error)) {
                showAlert(
                    'error',
                    'Rate Limited',
                    'Your request is being rate limited. Please wait a moment and try again.'
                );
            } else {
                showAlert(
                    'error',
                    'Transaction Failed',
                    error.message ||
                        error.shortMessage ||
                        'There was an error processing your transaction'
                );
            }

            setTxStatus('idle');
        },
        [showAlert]
    );

    // Helper function to update transaction status and show alerts
    const updateTxStatus = useCallback(
        async (status: TransactionStatus, message?: string, link?: string) => {
            setTxStatus(status);
            clearTransactionAlerts();

            switch (status) {
                case 'signing':
                    showAlert(
                        'warning',
                        'Waiting to Sign',
                        'Please approve the transaction in your wallet extension'
                    );
                    break;
                case 'broadcasting':
                    showAlert(
                        'warning',
                        'Transaction Sent',
                        message || 'Confirming in 2 to 12 seconds...',
                        link
                    );
                    break;
                case 'inBlock':
                    showAlert(
                        'warning',
                        'Transaction In Block',
                        message || 'Included in a block — waiting for finalization...'
                    );
                    break;
                case 'finalized':
                    showAlert(
                        'success',
                        'Transaction Confirmed',
                        message || 'Your transaction is successful'
                    );
                    await handleRefreshBalance();
                    break;
            }
        },
        [showAlert, handleRefreshBalance]
    );

    // Wrapper for updateTxStatus to match the expected callback signature
    const handleTxStatus = useCallback(() => {
        return async (status: TransactionStatus, message?: string) => {
            await updateTxStatus(status, message);
        };
    }, [updateTxStatus]);

    const bridgeLZ = async (
        fromToken: SelectedToken,
        toToken: SelectedToken
    ): Promise<{ txHash: `0x${string}`; scanLink: string } | undefined> => {
        if (
            fromToken.token !== 'vTAO' ||
            toToken.token !== 'vTAO' ||
            fromToken.chain === 'substrate' ||
            toToken.chain === 'substrate'
        ) {
            console.error('bridgeLZ', 'fromToken or toToken is not vTAO');
            showAlert('error', 'Invalid Bridge Route', 'This bridge route is not supported');
            return;
        }

        if (fromToken.chain === toToken.chain) {
            console.error('bridgeLZ', 'fromToken and toToken chains are the same');
            showAlert('error', 'Invalid Bridge Route', 'This bridge route is not supported');
            return;
        }

        let oftAddress: `0x${string}` | null = TOKEN_ADDRESSES['vTAO']?.[fromToken.chain] || null;
        if (fromToken.chain === 'btevm') {
            // Replace with btevm oft adapter address
            oftAddress = TOKEN_ADDRESSES['vTAO-oft-adapter']['btevm'] || null;
        }
        if (!oftAddress) {
            console.error('bridgeLZ', 'No oft address found');
            showAlert('error', 'Invalid Bridge Route', 'This bridge route is not supported');
            return;
        }
        if (!evmAddress) {
            console.error('bridgeLZ', 'No evm address found');
            showAlert('error', 'Wallet Error', 'No EVM address found');
            return;
        }
        if (!isEvmWalletConnected) {
            console.error('bridgeLZ', 'No evm wallet connected');
            showAlert('error', 'Wallet Error', 'No EVM wallet connected');
            return;
        }

        const chainId = CHAIN_IDS[fromToken.chain];
        if (chainId === null) {
            console.error('bridgeLZ', 'No chain id found');
            showAlert('error', 'Invalid Bridge Route', 'This bridge route is not supported');
            return;
        }

        if (chainId !== evmClient?.chain?.id) {
            console.error('bridgeLZ', 'fromToken chain is not the same as the current chain');
            showAlert(
                'error',
                'Switch network',
                `Please switch to the correct network:${fromToken.chain}`
            );
            return;
        }

        const wagmiArgs = {
            sendEvmTransactionAsync,
            waitForTransactionReceipt,
            wagmiConfig,
        };

        const gasLimit = BigInt(4_000_000);
        const txHash = await makeAndSendLzTx(
            wagmiArgs,
            LZ_CHAIN_NAMES[fromToken.chain],
            LZ_CHAIN_NAMES[toToken.chain],
            oftAddress,
            parseUnits(fromAmount, 18),
            maxSlippage,
            evmAddress,
            evmAddress,
            gasLimit
        );
        if (!txHash) {
            console.error('bridgeLZ', 'No txHash found');
            showAlert(
                'error',
                'Transaction Failed',
                'There was an error processing your transaction'
            );
            return;
        }

        const scanLink = getLayerZeroScanLink(txHash, chainId >= 40_000 && chainId < 50_000);

        return { txHash, scanLink };
    };

    const wrapUnwrapVTAO = async (
        fromToken: SelectedToken,
        _toToken: SelectedToken
    ): Promise<`0x${string}` | undefined> => {
        let tx_hash: `0x${string}` | undefined;
        switch (fromToken.token) {
            case 'vTAO':
                // Unwrap vTAO
                tx_hash = await writeContractAsync({
                    address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
                    abi: vTAOAbi,
                    functionName: 'unstake',
                    args: [parseUnits(fromAmount, 18)], // to EVM address
                });

                break;
            case 'tao':
                // Wrap tao
                tx_hash = await writeContractAsync({
                    address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
                    abi: vTAOAbi,
                    functionName: 'stake',
                    args: [evmAddress as `0x${string}`], // to EVM address
                    value: parseUnits(fromAmount, 18),
                });

                break;
        }

        return tx_hash;
    };

    const handleBridgeClick = async () => {
        if (fromToken.chain === 'substrate' || toToken.chain === 'substrate') {
            console.error('handleBridgeClick', 'fromToken or toToken is substrate');
            showAlert('error', 'Invalid Bridge Route', 'This bridge route is not supported');
            return;
        }

        if (!fromAmount || parseFloat(fromAmount) <= 0) {
            showAlert('warning', 'Invalid Amount', 'Please enter a valid amount to bridge');
            return;
        }

        const isBtevmStakeOrUnstake =
            fromToken.chain === 'btevm' &&
            toToken.chain === 'btevm' &&
            ((fromToken.token === 'tao' && toToken.token === 'vTAO') ||
                (fromToken.token === 'vTAO' && toToken.token === 'tao'));
        const taoForMinSubmit = taoAmountForBtevmStakeUnstakeMin(fromToken, toToken, fromAmount, {
            toAmountStr: toAmount,
            vTAOExchangeRate,
        });
        if (
            isBtevmStakeOrUnstake &&
            taoForMinSubmit !== null &&
            taoForMinSubmit < MIN_VTAO_STAKE_UNSTAKE_TAO
        ) {
            showAlert('warning', 'Amount too low', MIN_VTAO_STAKE_UNSTAKE_HINT);
            return;
        }

        if (!isEvmWalletConnected) {
            showAlert('warning', 'Wallet Not Connected', 'Please connect your wallet first');
            return;
        }

        try {
            // PostHog: Track bridge transaction initiated
            posthog.capture('bridge_transaction_initiated', {
                from_chain: fromToken.chain,
                to_chain: toToken.chain,
                from_token: fromToken.token,
                to_token: toToken.token,
                amount: fromAmount,
                is_wrap_unwrap: fromToken.chain === 'btevm' && toToken.chain === 'btevm',
            });

            await updateTxStatus('signing');

            let txHash: `0x${string}` | undefined;
            let scanLink: string | undefined;

            if (fromToken.chain === 'btevm' && toToken.chain === 'btevm') {
                txHash = await wrapUnwrapVTAO(fromToken, toToken);
            } else {
                const result = await bridgeLZ(fromToken, toToken);
                txHash = result?.txHash;
                scanLink = result?.scanLink;
            }

            if (!txHash) {
                console.error('handleBridgeClick', 'No tx_hash found');
                setTxStatus('idle');
                clearTransactionAlerts();
                showAlert(
                    'error',
                    'Transaction Failed',
                    'There was an error processing your transaction'
                );
                return;
            }

            await updateTxStatus(
                'broadcasting',
                scanLink ? 'View on LayerZero Scan' : undefined,
                scanLink
            );

            await waitForTransactionReceipt(wagmiConfig, {
                confirmations: 1,
                hash: txHash,
            });

            // PostHog: Track bridge transaction completed
            posthog.capture('bridge_transaction_completed', {
                from_chain: fromToken.chain,
                to_chain: toToken.chain,
                from_token: fromToken.token,
                to_token: toToken.token,
                amount: fromAmount,
                tx_hash: txHash,
                is_wrap_unwrap: fromToken.chain === 'btevm' && toToken.chain === 'btevm',
            });

            await updateTxStatus('finalized');

            setTxStatus('idle');
        } catch (error: any) {
            // PostHog: Track bridge transaction failed
            posthog.capture('bridge_transaction_failed', {
                from_chain: fromToken.chain,
                to_chain: toToken.chain,
                from_token: fromToken.token,
                to_token: toToken.token,
                amount: fromAmount,
                error_message: error instanceof Error ? error.message : 'Unknown error',
            });
            handleTransactionError(error, 'Bridge');
        }
    };

    const handleSubstrateBridgeClick = useCallback(async () => {
        if (!fromAmount || parseFloat(fromAmount) <= 0) {
            showAlert('warning', 'Invalid Amount', 'Please enter a valid amount to bridge');
            return;
        }

        if (!isEvmWalletConnected) {
            showAlert('warning', 'Wallet Not Connected', 'Please connect your wallet first');
            return;
        }

        try {
            if (
                fromToken.chain === 'substrate' &&
                fromToken.token === 'tao' &&
                toToken.chain === 'btevm' &&
                toToken.token === 'tao'
            ) {
                if (!api) {
                    console.error('handleSubstrateBridgeClick', 'No API found');
                    showAlert('error', 'API Error', 'No API connection found');
                    return;
                }
                if (!substrateAccount) {
                    console.error('handleSubstrateBridgeClick', 'No substrate account found');
                    showAlert('error', 'Wallet Error', 'No substrate account found');
                    return;
                }
                if (!evmAddress) {
                    console.error('handleSubstrateBridgeClick', 'No EVM address found');
                    showAlert('error', 'Wallet Error', 'No EVM address found');
                    return;
                }

                // Get the ss58 address of the EVM key
                const evmAddressAsSS58 = evmToSubstrateAddress(
                    evmAddress as `0x${string}`,
                    SS58_FORMAT
                );

                // Sign and send tx
                await transferTaoToAccount(api, evmAddressAsSS58, Number(fromAmount), {
                    account: substrateAccount,
                    onStatusChange: handleTxStatus(),
                });
            } else if (
                fromToken.chain === 'btevm' &&
                fromToken.token === 'tao' &&
                toToken.chain === 'substrate' &&
                toToken.token === 'tao'
            ) {
                // Signing with the EVM wallet
                if (!evmAddress) {
                    console.error('handleSubstrateBridgeClick', 'No EVM address found');
                    showAlert('error', 'Wallet Error', 'No EVM address found');
                    return;
                }
                if (!substrateAccount) {
                    console.error('handleSubstrateBridgeClick', 'No substrate account found');
                    showAlert('error', 'Wallet Error', 'No substrate account found');
                    return;
                }

                // Update to signing status
                await updateTxStatus('signing');

                const substrateAddressAsBytes32 = decodeSS58Address(substrateAccount?.address);
                const substrateAddressAsBytes32Hex = u8aToHex(substrateAddressAsBytes32);

                const tx_hash = await writeContractAsync({
                    address: TRANSFER_PRECOMPILE_ADDRESS,
                    abi: transferAbi,
                    functionName: 'transfer',
                    args: [substrateAddressAsBytes32Hex],
                    value: parseUnits(fromAmount, 18),
                });

                await updateTxStatus('broadcasting');

                await waitForTransactionReceipt(wagmiConfig, {
                    confirmations: 1,
                    hash: tx_hash,
                });

                await updateTxStatus('finalized');

                setTxStatus('idle');
            } else {
                console.error(
                    'handleSubstrateBridgeClick',
                    'fromToken is not substrate or btevm and tao'
                );
                showAlert('error', 'Invalid Bridge Route', 'This bridge route is not supported');
            }
        } catch (error: any) {
            handleTransactionError(error, 'Substrate Bridge');
        }
    }, [
        fromAmount,
        isEvmWalletConnected,
        showAlert,
        fromToken.chain,
        fromToken.token,
        toToken.chain,
        toToken.token,
        api,
        substrateAccount,
        evmAddress,
        handleTxStatus,
        updateTxStatus,
        writeContractAsync,
        wagmiConfig,
        handleTransactionError,
    ]);

    const getTabContent = () => {
        switch (activeTab) {
            case 'tao-evm':
                return (
                    <div className="space-y-6">
                        <div className="text-center">
                            <h3 className="mb-2 text-xl font-semibold">TAO EVM</h3>
                            <p className="text-muted-foreground">
                                Convert native TAO to EVM-compatible TAO
                            </p>
                        </div>

                        <FixedBridgeInterface
                            fromToken={fromToken}
                            toToken={toToken}
                            fromBalance={fromBalance}
                            toBalance={toBalance}
                            buttonText="Bridge"
                            onButtonClick={handleSubstrateBridgeClick}
                            fromAmount={fromAmount}
                            toAmount={toAmount}
                            onFromAmountChange={handleFromAmountChange}
                            onToAmountChange={setToAmount}
                            onSwapDirection={handleSwapDirection}
                            onMaxClick={handleMaxClick}
                            onRefreshBalance={handleRefreshBalance}
                            isEvmWalletConnected={isEvmWalletConnected}
                            address={evmAddress}
                            onDisconnect={handleDisconnect}
                            txStatus={txStatus}
                            insufficientBalance={insufficientBalance}
                            taoBridgeGasEstimate={taoBridgeGasEstimate}
                            taoFeeStatus={taoFeeStatus}
                            gasPrice={gasPrice}
                            balances={balances}
                            wrappingErrorMessage={wrappingErrorMessage}
                        />
                    </div>
                );
            case 'bridge':
                return (
                    <div className="space-y-6">
                        <div className="text-center">
                            <h3 className="mb-2 text-xl font-semibold">Cross-Chain Bridge</h3>
                            <p className="text-muted-foreground">
                                Bridge tokens across different networks
                            </p>
                        </div>

                        <BridgeInterface
                            fromToken={fromToken}
                            toToken={toToken}
                            fromBalance={fromBalance}
                            toBalance={toBalance}
                            buttonText={hasSignedDisclaimer ? 'Bridge' : 'Sign Disclaimer'}
                            onButtonClick={
                                hasSignedDisclaimer
                                    ? handleBridgeClick
                                    : () => setIsDisclaimerModalOpen(true)
                            }
                            fromAmount={fromAmount}
                            toAmount={toAmount}
                            onFromAmountChange={handleFromAmountChange}
                            onToAmountChange={handleToAmountChange}
                            onSwapDirection={handleSwapDirection}
                            onMaxClick={handleMaxClick}
                            onRefreshBalance={handleRefreshBalance}
                            onTokenClick={openTokenModal}
                            isEvmWalletConnected={isEvmWalletConnected}
                            address={evmAddress}
                            onDisconnect={handleDisconnect}
                            isSwappable={true}
                            txStatus={txStatus}
                            approvalRequired={approvalRequired}
                            approvalStatus={approvalStatus}
                            onApproval={handleApproval}
                            approvalGasEstimate={approvalGasEstimate}
                            bridgeGasEstimate={bridgeGasEstimate}
                            balances={balances}
                            wrappingGasEstimate={wrappingGasEstimate}
                            layerZeroFee={layerZeroFee}
                            bridgeFeeStatus={bridgeFeeStatus}
                            wrappingFeeStatus={wrappingFeeStatus}
                            gasPrice={gasPrice}
                            insufficientBalance={insufficientBalance}
                            wrappingErrorMessage={wrappingErrorMessage}
                        />
                    </div>
                );
            default:
                return null;
        }
    };

    return (
        <div className="mx-auto max-w-6xl">
            {/* Transaction alerts container */}
            <div className="fixed top-12 right-8 z-50 flex max-w-md flex-col items-end space-y-3">
                {alerts
                    .filter(alert => alert.isVisible)
                    .map(alert => (
                        <TransactionAlert
                            key={alert.id}
                            type={alert.type}
                            title={alert.title}
                            message={alert.message}
                            link={alert.link}
                            isVisible={true}
                            onClose={() => hideAlert(alert.id)}
                        />
                    ))}
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Bridge Interface */}
                <Card className="border-border bg-card relative overflow-hidden">
                    {/* Animated Water Stream Background */}
                    <div className="pointer-events-none absolute inset-0">
                        <svg
                            className="absolute inset-0 h-full w-full"
                            viewBox="0 0 400 600"
                            preserveAspectRatio="xMidYMid slice"
                        >
                            <defs>
                                <linearGradient
                                    id="streamGradient"
                                    x1="0%"
                                    y1="0%"
                                    x2="100%"
                                    y2="100%"
                                >
                                    <stop offset="0%" stopColor="rgba(59, 130, 246, 0.1)" />
                                    <stop offset="50%" stopColor="rgba(147, 51, 234, 0.15)" />
                                    <stop offset="100%" stopColor="rgba(59, 130, 246, 0.1)" />
                                </linearGradient>
                                <linearGradient
                                    id="streamGradient2"
                                    x1="0%"
                                    y1="0%"
                                    x2="100%"
                                    y2="100%"
                                >
                                    <stop offset="0%" stopColor="rgba(147, 51, 234, 0.08)" />
                                    <stop offset="50%" stopColor="rgba(59, 130, 246, 0.12)" />
                                    <stop offset="100%" stopColor="rgba(147, 51, 234, 0.08)" />
                                </linearGradient>
                                <radialGradient id="particleGlow" cx="50%" cy="50%" r="50%">
                                    <stop offset="0%" stopColor="rgba(59, 130, 246, 0.8)" />
                                    <stop offset="50%" stopColor="rgba(147, 51, 234, 0.4)" />
                                    <stop offset="100%" stopColor="rgba(59, 130, 246, 0)" />
                                </radialGradient>
                                <filter id="glow">
                                    <feGaussianBlur stdDeviation="3" result="coloredBlur" />
                                    <feMerge>
                                        <feMergeNode in="coloredBlur" />
                                        <feMergeNode in="SourceGraphic" />
                                    </feMerge>
                                </filter>
                            </defs>

                            {/* Main flowing streams */}
                            <path
                                d="M-50,100 Q100,150 200,120 T450,140"
                                stroke="url(#streamGradient)"
                                strokeWidth="3"
                                fill="none"
                                opacity="0.6"
                                style={{
                                    strokeDasharray: '0 100',
                                    strokeDashoffset: '0',
                                    animation: 'flow-1 4s ease-in-out infinite',
                                }}
                            />
                            <path
                                d="M-50,200 Q150,250 250,220 T450,240"
                                stroke="url(#streamGradient)"
                                strokeWidth="2"
                                fill="none"
                                opacity="0.4"
                                style={{
                                    strokeDasharray: '0 80',
                                    strokeDashoffset: '0',
                                    animation: 'flow-2 5s ease-in-out infinite 0.5s',
                                }}
                            />
                            <path
                                d="M-50,300 Q120,350 220,320 T450,340"
                                stroke="url(#streamGradient2)"
                                strokeWidth="2"
                                fill="none"
                                opacity="0.3"
                                style={{
                                    strokeDasharray: '0 120',
                                    strokeDashoffset: '0',
                                    animation: 'flow-3 6s ease-in-out infinite 1s',
                                }}
                            />
                            <path
                                d="M-50,400 Q180,450 280,420 T450,440"
                                stroke="url(#streamGradient2)"
                                strokeWidth="1"
                                fill="none"
                                opacity="0.2"
                                style={{
                                    strokeDasharray: '0 100',
                                    strokeDashoffset: '0',
                                    animation: 'flow-4 7s ease-in-out infinite 1.5s',
                                }}
                            />

                            {/* Glowing particles flowing along streams */}
                            <circle
                                r="3"
                                fill="url(#particleGlow)"
                                filter="url(#glow)"
                                opacity="0.8"
                            >
                                <animateMotion dur="8s" repeatCount="indefinite">
                                    <path d="M-50,100 Q100,150 200,120 T450,140" />
                                </animateMotion>
                                <animate
                                    attributeName="opacity"
                                    values="0.3;0.8;0.3"
                                    dur="2s"
                                    repeatCount="indefinite"
                                />
                            </circle>
                            <circle
                                r="2"
                                fill="url(#particleGlow)"
                                filter="url(#glow)"
                                opacity="0.6"
                            >
                                <animateMotion dur="10s" repeatCount="indefinite">
                                    <path d="M-50,200 Q150,250 250,220 T450,240" />
                                </animateMotion>
                                <animate
                                    attributeName="opacity"
                                    values="0.2;0.6;0.2"
                                    dur="3s"
                                    repeatCount="indefinite"
                                />
                            </circle>
                            <circle
                                r="1"
                                fill="url(#particleGlow)"
                                filter="url(#glow)"
                                opacity="0.4"
                            >
                                <animateMotion dur="12s" repeatCount="indefinite">
                                    <path d="M-50,300 Q120,350 220,320 T450,340" />
                                </animateMotion>
                                <animate
                                    attributeName="opacity"
                                    values="0.1;0.4;0.1"
                                    dur="4s"
                                    repeatCount="indefinite"
                                />
                            </circle>
                            <circle
                                r="2.5"
                                fill="url(#particleGlow)"
                                filter="url(#glow)"
                                opacity="0.7"
                            >
                                <animateMotion dur="15s" repeatCount="indefinite">
                                    <path d="M-50,400 Q180,450 280,420 T450,440" />
                                </animateMotion>
                                <animate
                                    attributeName="opacity"
                                    values="0.2;0.7;0.2"
                                    dur="2.5s"
                                    repeatCount="indefinite"
                                />
                            </circle>
                            <circle
                                r="1.5"
                                fill="url(#particleGlow)"
                                filter="url(#glow)"
                                opacity="0.5"
                            >
                                <animateMotion dur="9s" repeatCount="indefinite">
                                    <path d="M-50,150 Q80,200 180,170 T450,190" />
                                </animateMotion>
                                <animate
                                    attributeName="opacity"
                                    values="0.1;0.5;0.1"
                                    dur="3.5s"
                                    repeatCount="indefinite"
                                />
                            </circle>
                            <circle
                                r="1"
                                fill="url(#particleGlow)"
                                filter="url(#glow)"
                                opacity="0.3"
                            >
                                <animateMotion dur="11s" repeatCount="indefinite">
                                    <path d="M-50,350 Q200,400 300,370 T450,390" />
                                </animateMotion>
                                <animate
                                    attributeName="opacity"
                                    values="0.1;0.3;0.1"
                                    dur="5s"
                                    repeatCount="indefinite"
                                />
                            </circle>
                        </svg>
                    </div>

                    <CardContent className="relative z-10 space-y-6 pt-6">
                        <Tabs
                            value={activeTab}
                            onValueChange={handleSetActiveTab}
                            className="w-full"
                        >
                            <TabsList className="grid w-full grid-cols-2">
                                <TabsTrigger value="tao-evm">TAO EVM</TabsTrigger>
                                <TabsTrigger value="bridge">Bridge</TabsTrigger>
                            </TabsList>

                            <TabsContent value="tao-evm" className="mt-6">
                                {getTabContent()}
                            </TabsContent>

                            <TabsContent value="bridge" className="mt-6">
                                {getTabContent()}
                            </TabsContent>
                        </Tabs>

                        {/* Token Selection Modal */}
                        <Dialog open={isTokenModalOpen} onOpenChange={setIsTokenModalOpen}>
                            <DialogContent className="w-[90vw] md:max-w-md">
                                <DialogHeader>
                                    <DialogTitle className="!text-sm md:!text-lg">
                                        Select token
                                    </DialogTitle>
                                    <DialogDescription className="sr-only">
                                        Select a token for bridge transaction
                                    </DialogDescription>
                                </DialogHeader>

                                <div className="space-y-4">
                                    <div className="space-y-1">
                                        <div className="text-sm font-medium">Token</div>
                                        <div
                                            className="space-y-1 overflow-y-auto"
                                            style={{
                                                height: `${Math.min(getAvailableTokens(modalType).length * 70 + (getAvailableTokens(modalType).length - 1) * 4, 400)}px`,
                                            }}
                                        >
                                            {getAvailableTokens(modalType).map((token, _index) => {
                                                const key = `${token.chain}-${token.token}`;
                                                const tokenBalance = balances[key] || 0;
                                                return (
                                                    <TokenOption
                                                        key={key}
                                                        token={token}
                                                        onSelect={handleTokenSelect}
                                                        tokenBalance={tokenBalance}
                                                    />
                                                );
                                            })}
                                        </div>
                                    </div>
                                </div>
                            </DialogContent>
                        </Dialog>

                        {/* Bridge Disclaimer Modal */}
                        <Dialog
                            open={isDisclaimerModalOpen}
                            onOpenChange={open => {
                                if (!open) {
                                    // Clear error when closing
                                    setDisclaimerError(null);
                                }
                                setIsDisclaimerModalOpen(open);
                            }}
                        >
                            <DialogContent className="flex max-h-[90vh] w-[90vw] flex-col md:max-w-2xl">
                                <DialogHeader className="flex-shrink-0">
                                    <DialogTitle className="flex items-center gap-2 !text-lg md:!text-xl">
                                        <FiShield className="h-5 w-5 flex-shrink-0 text-yellow-500" />
                                        <span>Bridge Disclaimer</span>
                                    </DialogTitle>
                                    <DialogDescription className="sr-only">
                                        Bridge transaction details
                                    </DialogDescription>
                                </DialogHeader>

                                <div className="flex-1 space-y-4 overflow-y-auto pr-2">
                                    <div className="space-y-3 rounded-md border border-yellow-500/20 bg-yellow-500/5 p-4 pt-2">
                                        <p className="mt-0 text-sm leading-relaxed">
                                            By using this cross-chain bridge, you acknowledge and
                                            accept the following risks:
                                        </p>
                                        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed">
                                            <li>
                                                <strong>Smart Contract Risk:</strong> The bridge
                                                relies on smart contracts that may contain
                                                vulnerabilities or bugs that could result in loss of
                                                funds.
                                            </li>
                                            <li>
                                                <strong>Network Risk:</strong> Cross-chain
                                                operations depend on multiple blockchain networks.
                                                Network failures, congestion, or attacks could delay
                                                or prevent transactions.
                                            </li>
                                            <li>
                                                <strong>LayerZero DVN Risk:</strong> The bridge
                                                relies on LayerZero&apos;s Decentralized Verifier
                                                Networks (DVNs) for cross-chain message
                                                verification. While DVNs provide security through
                                                decentralization, they could potentially experience
                                                downtime, consensus failures, or security
                                                vulnerabilities.{' '}
                                                <a
                                                    href="https://docs.layerzero.network/v2/home/modular-security/security-stack-dvns"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-blue-500 underline hover:text-blue-600"
                                                >
                                                    Learn more about DVNs
                                                </a>
                                            </li>
                                            <li>
                                                <strong>Liquidity Risk:</strong> There may be
                                                insufficient liquidity on the destination chain,
                                                which could impact your ability to complete
                                                transactions.
                                            </li>
                                            <li>
                                                <strong>Irreversibility:</strong> Blockchain
                                                transactions are generally irreversible. Errors
                                                cannot be undone.
                                            </li>
                                        </ul>
                                        <p className="text-sm leading-relaxed font-semibold text-yellow-600 dark:text-yellow-400">
                                            You accept full responsibility for any losses or damages
                                            that may occur from using this bridge. Only proceed if
                                            you understand and accept these risks.
                                        </p>
                                    </div>

                                    {!isEvmWalletConnected && (
                                        <div className="rounded-md border border-red-500/20 bg-red-500/5 p-3">
                                            <p className="text-sm text-red-600 dark:text-red-400">
                                                Please connect your EVM wallet to continue.
                                            </p>
                                        </div>
                                    )}

                                    {isEvmWalletConnected && evmAddress && (
                                        <div className="rounded-md border border-blue-500/20 bg-blue-500/5 p-3 pt-2">
                                            <p className="text-muted-foreground mt-0 text-xs">
                                                Signing with address:
                                            </p>
                                            <p className="overflow-wrap-anywhere mt-1 font-mono text-sm break-all">
                                                {evmAddress}
                                            </p>
                                        </div>
                                    )}

                                    {disclaimerError && (
                                        <div className="rounded-md border border-red-500/20 bg-red-500/5 p-3">
                                            <p className="text-sm text-red-600 dark:text-red-400">
                                                {disclaimerError}
                                            </p>
                                        </div>
                                    )}
                                </div>

                                <div className="flex-shrink-0 space-y-3 border-t pt-4">
                                    <div className="flex gap-3">
                                        <Button
                                            variant="outline"
                                            onClick={() => {
                                                setIsDisclaimerModalOpen(false);
                                                setDisclaimerError(null);
                                            }}
                                            disabled={isSigningDisclaimer}
                                            className="flex-1"
                                        >
                                            Cancel
                                        </Button>
                                        <Button
                                            onClick={handleSignDisclaimer}
                                            disabled={!isEvmWalletConnected || isSigningDisclaimer}
                                            className="flex-1"
                                        >
                                            {isSigningDisclaimer ? (
                                                <>
                                                    <FiRefreshCw className="mr-2 h-4 w-4 animate-spin" />
                                                    Signing...
                                                </>
                                            ) : (
                                                'Sign & Accept'
                                            )}
                                        </Button>
                                    </div>

                                    <p className="text-muted-foreground text-xs">
                                        By clicking &quot;Sign & Accept&quot;, you will be asked to
                                        sign a message with your connected EVM wallet. This
                                        signature confirms your acceptance of the disclaimer and
                                        allows you to use the bridge.
                                    </p>
                                </div>
                            </DialogContent>
                        </Dialog>
                    </CardContent>
                </Card>

                {/* vTAO Metrics Panel */}
                <div className="hidden space-y-6 lg:block">
                    <VTAOMetrics />
                    <ContractAddressesCard />
                    <AuditBadge />
                </div>
            </div>

            {/* Mobile vTAO Metrics - shown below on mobile */}
            <div className="mt-6 space-y-6 lg:hidden">
                <VTAOMetrics />
                <ContractAddressesCard />
                <AuditBadge />
            </div>
        </div>
    );
}

interface FixedBridgeInterfaceProps {
    fromToken: SelectedToken;
    toToken: SelectedToken;
    fromBalance: number | bigint | undefined;
    toBalance: number | bigint | undefined;
    buttonText: string;
    onButtonClick: () => void;
    fromAmount: string;
    toAmount: string;
    onFromAmountChange: (value: string) => void;
    onToAmountChange: (value: string) => void;
    onSwapDirection: () => void;
    onMaxClick: () => void;
    onRefreshBalance: () => void;
    isEvmWalletConnected: boolean;
    address: string | undefined;
    onDisconnect: () => void;
    txStatus: TransactionStatus;
    insufficientBalance: boolean;
    taoBridgeGasEstimate: bigint | null;
    taoFeeStatus: 'idle' | 'loading' | 'error';
    gasPrice: any;
    balances: { [key: string]: number };
    wrappingErrorMessage: string | null;
}

interface BridgeInterfaceProps {
    fromToken: SelectedToken;
    toToken: SelectedToken;
    fromBalance: number | bigint | undefined;
    toBalance: number | bigint | undefined;
    buttonText: string;
    onButtonClick: () => void;
    fromAmount: string;
    toAmount: string;
    onFromAmountChange: (value: string) => void;
    onToAmountChange: (value: string) => void;
    onSwapDirection: () => void;
    onMaxClick: () => void;
    onRefreshBalance: () => void;
    onTokenClick: (type: 'from' | 'to') => void;
    isEvmWalletConnected: boolean;
    address: string | undefined;
    onDisconnect: () => void;
    isSwappable: boolean;
    txStatus: TransactionStatus;
    approvalRequired: boolean;
    approvalStatus: 'idle' | 'checking' | 'required' | 'approved' | 'error';
    onApproval: () => void;
    approvalGasEstimate: bigint | null;
    bridgeGasEstimate: bigint | null;
    wrappingGasEstimate: bigint | null;
    layerZeroFee: { nativeFee: bigint; lzTokenFee: bigint } | null;
    bridgeFeeStatus: 'idle' | 'loading' | 'error';
    wrappingFeeStatus: 'idle' | 'loading' | 'error';
    gasPrice: any;
    insufficientBalance: boolean;
    balances: { [key: string]: number };
    wrappingErrorMessage: string | null;
}

function FixedBridgeInterface({
    fromToken,
    toToken,
    fromBalance,
    toBalance,
    buttonText,
    onButtonClick,
    fromAmount,
    toAmount,
    onFromAmountChange,
    onToAmountChange,
    onSwapDirection,
    onMaxClick,
    onRefreshBalance,
    isEvmWalletConnected,
    address,
    onDisconnect,
    txStatus,
    insufficientBalance,
    taoBridgeGasEstimate,
    taoFeeStatus,
    gasPrice,
    balances,
    wrappingErrorMessage: _,
}: FixedBridgeInterfaceProps) {
    const appkit = useAppKit();

    // Calculate total fees
    const getTotalFees = useCallback(() => {
        if (!taoBridgeGasEstimate) return '0';

        const costInNative =
            fromToken.chain === 'substrate'
                ? Number(taoBridgeGasEstimate) / RAO_PER_TAO
                : Number(calculateGasCost(taoBridgeGasEstimate, gasPrice)) / 1e18; // wei to native

        return costInNative === 0 ? '0' : costInNative.toFixed(6);
    }, [taoBridgeGasEstimate, gasPrice, fromToken.chain]);

    // Get native token balance for the source chain
    const nativeBalance = balances[getNativeTokenKey(fromToken.chain)] || 0;

    // Check if native balance is insufficient for fees
    const hasInsufficientNativeBalance = (): boolean => {
        const fees = parseFloat(getTotalFees());
        return nativeBalance === 0 || (fees > 0 && nativeBalance < fees);
    };

    // Generate fee breakdown tooltip content
    const feeTooltipContent = useMemo(() => {
        if (!taoBridgeGasEstimate) return 'No fees estimated yet';

        const nativeSymbol = getNativeTokenSymbol(fromToken.chain);
        const feeType =
            fromToken.chain === 'substrate' ? 'Substrate Transaction Fee' : 'EVM Gas Fee';

        return `${feeType}: ${getTotalFees()} ${nativeSymbol}`;
    }, [getTotalFees, fromToken.chain, taoBridgeGasEstimate]);

    return (
        <div className="space-y-4">
            {/* From Section */}
            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <div className="space-y-1">
                        <span className="text-muted-foreground text-sm">
                            From {CHAIN_INFO[fromToken.chain].name}
                        </span>
                    </div>
                    <div className="flex items-center space-x-2">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={onRefreshBalance}
                            className="h-6 w-6 p-0"
                        >
                            <FiRefreshCw className="h-3 w-3" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={onMaxClick}
                            className="h-6 px-2 text-xs"
                        >
                            MAX
                        </Button>
                    </div>
                </div>
                <div className="relative">
                    <div className="bg-background flex items-center space-x-2 rounded-lg border p-4">
                        <Button
                            variant="ghost"
                            className="flex h-auto cursor-default items-center justify-start space-x-2 p-0 !pl-0"
                        >
                            <div className="relative h-8 w-8">
                                <Image
                                    src={TOKEN_LOGOS[fromToken.token].logo}
                                    alt={TOKEN_LOGOS[fromToken.token].name}
                                    width={32}
                                    height={32}
                                    className="rounded-full"
                                    unoptimized
                                />
                                {/* Chain logo as subscript */}
                                <div className="absolute -right-1 -bottom-1 h-4 w-4">
                                    <Image
                                        src={CHAIN_INFO[fromToken.chain].logo}
                                        alt={CHAIN_INFO[fromToken.chain].name}
                                        width={16}
                                        height={16}
                                        className="border-background rounded-full border-2"
                                        unoptimized
                                    />
                                </div>
                            </div>
                            <span className="text-lg font-medium">
                                {TOKEN_LOGOS[fromToken.token].name}
                            </span>
                            <div className="ml-2 h-4 w-4 opacity-0" />
                        </Button>
                        <Input
                            type="number"
                            placeholder="0.00"
                            value={fromAmount}
                            onChange={e => onFromAmountChange(e.target.value)}
                            className={`flex-1 border-0 bg-transparent text-right text-lg font-medium focus-visible:ring-0 ${insufficientBalance ? 'text-red-500' : ''}`}
                        />
                    </div>
                </div>
                <div
                    className={`text-xs ${insufficientBalance ? 'text-red-500' : 'text-muted-foreground'}`}
                >
                    Balance:{' '}
                    {fromBalance !== undefined && fromBalance !== null
                        ? Number(fromBalance).toFixed(8)
                        : '0'}{' '}
                    {TOKEN_LOGOS[fromToken.token].name}
                </div>
            </div>

            {/* Swap Direction Button */}
            <div className="flex justify-center">
                <Button
                    variant="outline"
                    size="icon"
                    onClick={onSwapDirection}
                    className="h-10 w-10 rounded-full"
                >
                    <FiRefreshCw className="h-4 w-4" />
                </Button>
            </div>

            {/* To Section */}
            <div className="space-y-2">
                <div className="space-y-1">
                    <span className="text-muted-foreground text-sm">
                        To {CHAIN_INFO[toToken.chain].name}
                    </span>
                </div>
                <div className="relative">
                    <div className="bg-background flex items-center space-x-2 rounded-lg border p-4">
                        <Button
                            variant="ghost"
                            className="flex h-auto cursor-default items-center justify-start space-x-2 p-0 !pl-0"
                        >
                            <div className="relative h-8 w-8">
                                <Image
                                    src={TOKEN_LOGOS[toToken.token].logo}
                                    alt={TOKEN_LOGOS[toToken.token].name}
                                    width={32}
                                    height={32}
                                    className="rounded-full"
                                    unoptimized
                                />
                                {/* Chain logo as subscript */}
                                <div className="absolute -right-1 -bottom-1 h-4 w-4">
                                    <Image
                                        src={CHAIN_INFO[toToken.chain].logo}
                                        alt={CHAIN_INFO[toToken.chain].name}
                                        width={16}
                                        height={16}
                                        className="border-background rounded-full border-2"
                                        unoptimized
                                    />
                                </div>
                            </div>
                            <span className="text-lg font-medium">
                                {TOKEN_LOGOS[toToken.token].name}
                            </span>
                            <div className="ml-2 h-4 w-4 opacity-0" />
                        </Button>
                        <Input
                            type="number"
                            placeholder="0.00"
                            value={toAmount}
                            onChange={e => onToAmountChange(e.target.value)}
                            className="flex-1 border-0 bg-transparent text-right text-lg font-medium focus-visible:ring-0"
                            readOnly
                        />
                    </div>
                </div>
                <div className="text-muted-foreground text-xs">
                    Balance:{' '}
                    {toBalance !== undefined && toBalance !== null
                        ? Number(toBalance).toFixed(8)
                        : '0'}{' '}
                    {TOKEN_LOGOS[toToken.token].name}
                </div>
            </div>

            {/* Transaction Details */}
            <div className="bg-muted/50 space-y-2 rounded-lg p-4">
                <div className="flex items-center justify-between text-sm">
                    <div className="flex items-center space-x-2">
                        <span className="text-muted-foreground">Estimated Fees</span>
                        <ClickableInfoTooltip
                            content={
                                <div className="text-xs whitespace-pre-line">
                                    {feeTooltipContent}
                                </div>
                            }
                            iconSize={12}
                        />
                    </div>
                    <span>
                        {taoFeeStatus === 'loading' ? (
                            <span className="text-muted-foreground">Loading...</span>
                        ) : taoFeeStatus === 'error' ? (
                            <span className="text-red-500">Error</span>
                        ) : (
                            `${getTotalFees()} TAO`
                        )}
                    </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center space-x-2">
                        <span className="text-muted-foreground">Native Balance</span>
                        <ClickableInfoTooltip
                            content={
                                <div className="text-xs whitespace-pre-line">
                                    Transaction fees are paid using the native gas token of the
                                    source chain. For example, TAO is used on Substrate/btEVM
                                    networks, and ETH is used on EVMs.
                                </div>
                            }
                            iconSize={12}
                        />
                    </div>
                    <span
                        className={
                            hasInsufficientNativeBalance() && nativeBalance > 0
                                ? 'text-red-500'
                                : 'text-muted-foreground'
                        }
                    >
                        {nativeBalance.toFixed(6)} {getNativeTokenSymbol(fromToken.chain)}
                    </span>
                </div>
                {hasInsufficientNativeBalance() && nativeBalance > 0 && (
                    <div className="text-xs text-red-500">
                        Insufficient {getNativeTokenSymbol(fromToken.chain)} for transaction fees
                    </div>
                )}
            </div>

            {/* Wallet Connection */}
            {!isEvmWalletConnected ? (
                <Button className="w-full" size="lg" onClick={() => appkit.open?.()}>
                    Connect EVM Wallet
                </Button>
            ) : (
                <div className="space-y-3">
                    <ConnectedEvmWallet address={address} onDisconnect={onDisconnect} />

                    <Button
                        onClick={onButtonClick}
                        className="w-full"
                        size="lg"
                        disabled={
                            !fromAmount ||
                            parseFloat(fromAmount) <= 0 ||
                            txStatus === 'signing' ||
                            txStatus === 'broadcasting' ||
                            txStatus === 'inBlock' ||
                            insufficientBalance ||
                            hasInsufficientNativeBalance() ||
                            taoFeeStatus === 'error'
                        }
                    >
                        {txStatus === 'signing'
                            ? 'Signing...'
                            : txStatus === 'broadcasting'
                              ? 'Broadcasting...'
                              : txStatus === 'inBlock'
                                ? 'Finalizing...'
                                : hasInsufficientNativeBalance()
                                  ? 'Insufficient Fees'
                                  : buttonText}
                    </Button>
                </div>
            )}

            {/* Footer Note */}
            <div className="bg-muted/30 text-muted-foreground space-y-1 rounded-lg p-3 text-xs">
                <p className="font-medium">TAO EVM Transfer Fees:</p>
                <ul className="ml-2 space-y-1">
                    <li>
                        • <strong>Gas Fee:</strong> Network gas cost for EVM transaction processing
                    </li>
                    <li>
                        • <strong>Transaction Weight Fee:</strong> Minimal fee for Substrate network
                        transaction weight
                    </li>
                    <li>
                        • <strong>No Platform Fees:</strong> We don't charge any additional fees
                    </li>
                </ul>
                <p className="text-muted-foreground/80 mt-2 text-xs">
                    Note: TAO EVM transfers only require standard network gas/transaction weight
                    fees. No platform fees are charged.
                </p>
            </div>
        </div>
    );
}

function BridgeInterface({
    fromToken,
    toToken,
    balances,
    buttonText,
    onButtonClick,
    fromAmount,
    toAmount,
    onFromAmountChange,
    onToAmountChange,
    onSwapDirection,
    onMaxClick,
    onRefreshBalance,
    onTokenClick,
    isEvmWalletConnected,
    address,
    onDisconnect,
    isSwappable,
    txStatus,
    approvalRequired,
    approvalStatus,
    onApproval,
    approvalGasEstimate,
    bridgeGasEstimate,
    wrappingGasEstimate,
    layerZeroFee,
    bridgeFeeStatus,
    wrappingFeeStatus,
    gasPrice,
    insufficientBalance,
    wrappingErrorMessage,
}: BridgeInterfaceProps) {
    const appkit = useAppKit();

    const feeEstimateError = bridgeFeeStatus === 'error' || wrappingFeeStatus === 'error';

    const [nativeBalance, setNativeBalance] = useState<number>(0);
    const [fromBalance, setFromBalance] = useState<number>(0);
    const [toBalance, setToBalance] = useState<number>(0);

    useEffect(() => {
        const nativeBalanceKey = getNativeTokenKey(fromToken.chain);
        const nativeBalanceData = balances?.[nativeBalanceKey];
        setNativeBalance(nativeBalanceData || 0);
    }, [balances, fromToken.chain]);

    useEffect(() => {
        const fromBalanceKey = fromToken.chain + '-' + fromToken.token;
        const fromBalanceData = balances?.[fromBalanceKey];
        setFromBalance(fromBalanceData || 0);
    }, [balances, fromToken.chain, fromToken.token]);

    useEffect(() => {
        const toBalanceKey = toToken.chain + '-' + toToken.token;
        const toBalanceData = balances?.[toBalanceKey];
        setToBalance(toBalanceData || 0);
    }, [balances, toToken.chain, toToken.token]);

    // Calculate total fees
    const getTotalFees = useCallback(() => {
        let total = 0;

        if (approvalGasEstimate) {
            total += Number(calculateGasCost(approvalGasEstimate, gasPrice)) / 1e18;
        }
        if (bridgeGasEstimate) {
            total += Number(calculateGasCost(bridgeGasEstimate, gasPrice)) / 1e18;
        }
        if (wrappingGasEstimate) {
            total += Number(calculateGasCost(wrappingGasEstimate, gasPrice)) / 1e18;
        }
        if (layerZeroFee?.nativeFee) {
            total += Number(layerZeroFee.nativeFee) / 1e18;
        }

        return total.toFixed(6);
    }, [approvalGasEstimate, bridgeGasEstimate, wrappingGasEstimate, layerZeroFee, gasPrice]);

    // Check if native balance is insufficient for fees
    const hasInsufficientNativeBalance = (): boolean => {
        const fees = parseFloat(getTotalFees());
        return nativeBalance === 0 || (fees > 0 && nativeBalance < fees);
    };

    // Generate fee breakdown tooltip content
    const feeTooltipContent = useMemo(() => {
        const fees = [];
        const nativeSymbol = getNativeTokenSymbol(fromToken.chain);

        if (approvalGasEstimate) {
            const cost = (Number(calculateGasCost(approvalGasEstimate, gasPrice)) / 1e18).toFixed(
                6
            );
            fees.push(`Approval Gas: ${cost} ${nativeSymbol}`);
        }
        if (bridgeGasEstimate) {
            const cost = (Number(calculateGasCost(bridgeGasEstimate, gasPrice)) / 1e18).toFixed(6);
            fees.push(`Source Chain Gas: ${cost} ${nativeSymbol}`);
        }
        if (layerZeroFee?.nativeFee) {
            const cost = (Number(layerZeroFee.nativeFee) / 1e18).toFixed(6);
            fees.push(`LayerZero Fee: ${cost} ${nativeSymbol}`);
        }
        if (wrappingGasEstimate) {
            const cost = (Number(calculateGasCost(wrappingGasEstimate, gasPrice)) / 1e18).toFixed(
                6
            );
            fees.push(`Wrapping Gas: ${cost} ${nativeSymbol}`);
        }

        return fees.length === 0 ? 'No fees estimated yet' : fees.join('\n');
    }, [
        fromToken,
        approvalGasEstimate,
        bridgeGasEstimate,
        layerZeroFee,
        wrappingGasEstimate,
        gasPrice,
    ]);

    return (
        <div className="space-y-4">
            {/* From Section */}
            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <div className="space-y-1">
                        <span className="text-muted-foreground text-sm">
                            From {CHAIN_INFO[fromToken.chain].name}
                        </span>
                    </div>
                    <div className="flex items-center space-x-2">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={onRefreshBalance}
                            className="h-6 w-6 p-0"
                        >
                            <FiRefreshCw className="h-3 w-3" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={onMaxClick}
                            className="h-6 px-2 text-xs"
                        >
                            MAX
                        </Button>
                    </div>
                </div>
                <div className="relative">
                    <div className="bg-background flex items-center space-x-2 rounded-lg border p-4">
                        <Button
                            variant="ghost"
                            className="flex h-auto items-center justify-start space-x-2 p-0 !pl-0"
                            onClick={() => onTokenClick('from')}
                        >
                            <div className="relative h-8 w-8">
                                <Image
                                    src={TOKEN_LOGOS[fromToken.token].logo}
                                    alt={TOKEN_LOGOS[fromToken.token].name}
                                    width={32}
                                    height={32}
                                    className="rounded-full"
                                    unoptimized
                                />
                                {/* Chain logo as subscript */}
                                <div className="absolute -right-1 -bottom-1 h-4 w-4">
                                    <Image
                                        src={CHAIN_INFO[fromToken.chain].logo}
                                        alt={CHAIN_INFO[fromToken.chain].name}
                                        width={16}
                                        height={16}
                                        className="border-background rounded-full border-2"
                                        unoptimized
                                    />
                                </div>
                            </div>
                            <span className="text-lg font-medium">
                                {TOKEN_LOGOS[fromToken.token].name}
                            </span>
                            <FiChevronDown className="ml-2 h-4 w-4" />
                        </Button>
                        <Input
                            type="number"
                            placeholder="0.00"
                            value={fromAmount}
                            onChange={e => onFromAmountChange(e.target.value)}
                            className={`flex-1 border-0 bg-transparent text-right text-lg font-medium focus-visible:ring-0 ${insufficientBalance ? 'text-red-500' : ''}`}
                        />
                    </div>
                </div>
                <div
                    className={`text-xs ${insufficientBalance ? 'text-red-500' : 'text-muted-foreground'}`}
                >
                    Balance:{' '}
                    {fromBalance !== undefined && fromBalance !== null
                        ? Number(fromBalance).toFixed(8)
                        : '0'}{' '}
                    {TOKEN_LOGOS[fromToken.token].name}
                </div>
            </div>

            {/* Swap Direction Button */}
            {isSwappable && (
                <div className="flex justify-center">
                    <Button
                        variant="outline"
                        size="icon"
                        onClick={onSwapDirection}
                        className="h-10 w-10 rounded-full"
                    >
                        <FiRefreshCw className="h-4 w-4" />
                    </Button>
                </div>
            )}

            {/* To Section */}
            <div className="space-y-2">
                <div className="space-y-1">
                    <span className="text-muted-foreground text-sm">
                        To {CHAIN_INFO[toToken.chain].name}
                    </span>
                </div>
                <div className="relative">
                    <div className="bg-background flex items-center space-x-2 rounded-lg border p-4">
                        <Button
                            variant="ghost"
                            className="flex h-auto items-center justify-start space-x-2 p-0 !pl-0"
                            onClick={() => onTokenClick('to')}
                        >
                            <div className="relative h-8 w-8">
                                <Image
                                    src={TOKEN_LOGOS[toToken.token].logo}
                                    alt={TOKEN_LOGOS[toToken.token].name}
                                    width={32}
                                    height={32}
                                    className="rounded-full"
                                    unoptimized
                                />
                                {/* Chain logo as subscript */}
                                <div className="absolute -right-1 -bottom-1 h-4 w-4">
                                    <Image
                                        src={CHAIN_INFO[toToken.chain].logo}
                                        alt={CHAIN_INFO[toToken.chain].name}
                                        width={16}
                                        height={16}
                                        className="border-background rounded-full border-2"
                                        unoptimized
                                    />
                                </div>
                            </div>
                            <span className="text-lg font-medium">
                                {TOKEN_LOGOS[toToken.token].name}
                            </span>
                            <FiChevronDown className="ml-2 h-4 w-4" />
                        </Button>
                        <Input
                            type="number"
                            placeholder="0.00"
                            value={toAmount}
                            onChange={e => onToAmountChange(e.target.value)}
                            className="flex-1 border-0 bg-transparent text-right text-lg font-medium focus-visible:ring-0"
                        />
                    </div>
                </div>
                <div className="text-muted-foreground text-xs">
                    Balance:{' '}
                    {toBalance !== undefined && toBalance !== null
                        ? Number(toBalance).toFixed(8)
                        : '0'}{' '}
                    {TOKEN_LOGOS[toToken.token].name}
                </div>
            </div>

            {/* Transaction Details */}
            <div className="bg-muted/50 space-y-2 rounded-lg p-4">
                <div className="flex items-center justify-between text-sm">
                    <div className="flex items-center space-x-2">
                        <span className="text-muted-foreground">Estimated Fees</span>
                        <ClickableInfoTooltip
                            content={
                                <div className="text-xs whitespace-pre-line">
                                    {feeTooltipContent}
                                </div>
                            }
                            iconSize={12}
                        />
                    </div>
                    <span>
                        {bridgeFeeStatus === 'loading' || wrappingFeeStatus === 'loading' ? (
                            <span className="text-muted-foreground">Calculating...</span>
                        ) : bridgeFeeStatus === 'error' || wrappingFeeStatus === 'error' ? (
                            <span className="text-red-500">
                                {wrappingFeeStatus === 'error' && wrappingErrorMessage
                                    ? wrappingErrorMessage
                                    : 'Error'}
                            </span>
                        ) : (
                            `${getTotalFees()} ${getNativeTokenSymbol(fromToken.chain)}`
                        )}
                    </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Native Balance</span>
                    <span
                        className={
                            hasInsufficientNativeBalance() && nativeBalance > 0
                                ? 'text-red-500'
                                : 'text-muted-foreground'
                        }
                    >
                        {nativeBalance.toFixed(6)} {getNativeTokenSymbol(fromToken.chain)}
                    </span>
                </div>
                {hasInsufficientNativeBalance() && nativeBalance > 0 && (
                    <div className="text-xs text-red-500">
                        Insufficient {getNativeTokenSymbol(fromToken.chain)} for transaction fees
                    </div>
                )}
            </div>

            {/* Wallet Connection */}
            {!isEvmWalletConnected ? (
                <Button className="w-full" size="lg" onClick={() => appkit.open?.()}>
                    Connect EVM Wallet
                </Button>
            ) : (
                <div className="space-y-3">
                    <ConnectedEvmWallet address={address} onDisconnect={onDisconnect} />

                    {/* Combined Approval and Bridge Button */}
                    {approvalRequired &&
                    approvalStatus === 'required' &&
                    buttonText !== 'Sign Disclaimer' ? (
                        <Button
                            className="w-full"
                            size="lg"
                            onClick={onApproval}
                            disabled={
                                !fromAmount ||
                                parseFloat(fromAmount) <= 0 ||
                                insufficientBalance ||
                                hasInsufficientNativeBalance() ||
                                feeEstimateError
                            }
                        >
                            {hasInsufficientNativeBalance() ? 'Insufficient Fees' : 'Approve vTAO'}
                        </Button>
                    ) : approvalStatus === 'checking' && buttonText !== 'Sign Disclaimer' ? (
                        <Button className="w-full" size="lg" disabled>
                            {approvalRequired ? 'Approving...' : 'Checking approval...'}
                        </Button>
                    ) : approvalStatus === 'error' && buttonText !== 'Sign Disclaimer' ? (
                        <div className="space-y-2">
                            <div className="text-center text-sm text-red-600">
                                Error checking approval status - please ensure you're on the correct
                                network
                            </div>
                            <Button
                                className="w-full"
                                size="lg"
                                onClick={onButtonClick}
                                disabled={
                                    buttonText === 'Sign Disclaimer'
                                        ? false
                                        : !fromAmount ||
                                          parseFloat(fromAmount) <= 0 ||
                                          txStatus === 'signing' ||
                                          txStatus === 'broadcasting' ||
                                          txStatus === 'inBlock' ||
                                          hasInsufficientNativeBalance() ||
                                          feeEstimateError
                                }
                            >
                                {buttonText === 'Sign Disclaimer' ? (
                                    <>
                                        <FiShield className="mr-2 h-5 w-5" />
                                        {buttonText}
                                    </>
                                ) : txStatus === 'signing' ? (
                                    'Signing...'
                                ) : txStatus === 'broadcasting' ? (
                                    'Broadcasting...'
                                ) : txStatus === 'inBlock' ? (
                                    'Finalizing...'
                                ) : hasInsufficientNativeBalance() ? (
                                    'Insufficient Fees'
                                ) : (
                                    buttonText
                                )}
                            </Button>
                        </div>
                    ) : (
                        <Button
                            className="w-full"
                            size="lg"
                            onClick={onButtonClick}
                            disabled={
                                buttonText === 'Sign Disclaimer'
                                    ? false
                                    : !fromAmount ||
                                      parseFloat(fromAmount) <= 0 ||
                                      txStatus === 'signing' ||
                                      txStatus === 'broadcasting' ||
                                      txStatus === 'inBlock' ||
                                      insufficientBalance ||
                                      hasInsufficientNativeBalance() ||
                                      feeEstimateError
                            }
                        >
                            {buttonText === 'Sign Disclaimer' ? (
                                <>
                                    <FiShield className="mr-2 h-5 w-5" />
                                    {buttonText}
                                </>
                            ) : txStatus === 'signing' ? (
                                'Signing...'
                            ) : txStatus === 'broadcasting' ? (
                                'Broadcasting...'
                            ) : txStatus === 'inBlock' ? (
                                'Finalizing...'
                            ) : hasInsufficientNativeBalance() ? (
                                'Insufficient Fees'
                            ) : (
                                buttonText
                            )}
                        </Button>
                    )}
                </div>
            )}

            {/* Footer Note */}
            <div className="bg-muted/30 text-muted-foreground space-y-1 rounded-lg p-3 text-xs">
                <p className="font-medium">Cross-Chain Bridge Fees:</p>

                {/* vTAO to vTAO bridging */}
                {fromToken.token === 'vTAO' &&
                    toToken.token === 'vTAO' &&
                    fromToken.chain !== toToken.chain && (
                        <div className="space-y-1">
                            <p className="text-xs font-medium text-blue-400">
                                LayerZero Cross-Chain Bridge:
                            </p>
                            <ul className="ml-2 space-y-1">
                                <li>
                                    • <strong>LayerZero Bridge Fee:</strong> Fee charged by
                                    LayerZero protocol for cross-chain message passing
                                </li>
                                <li>
                                    • <strong>Source Chain Gas:</strong> Gas fees for the bridge
                                    transaction on the source blockchain
                                </li>
                                <li>
                                    • <strong>Approval Gas:</strong> One-time approval transaction
                                    (if needed)
                                </li>
                            </ul>
                            <p className="text-muted-foreground/80 mt-1 text-xs">
                                <strong>Note:</strong> LayerZero charges bridging fees, but our
                                platform charges no additional fees. Estimated fees are calculated
                                in real-time and displayed above. Fees vary by network congestion.
                            </p>
                        </div>
                    )}

                {/* TAO to vTAO wrapping */}
                {fromToken.token === 'tao' &&
                    toToken.token === 'vTAO' &&
                    fromToken.chain === 'btevm' &&
                    toToken.chain === 'btevm' && (
                        <div className="space-y-1">
                            <p className="text-xs font-medium text-green-400">TAO Wrapping:</p>
                            <ul className="ml-2 space-y-1">
                                <li>
                                    • <strong>Wrapping Gas:</strong> Gas fee for staking TAO to
                                    receive vTAO
                                </li>
                                <li>
                                    • <strong>No Platform Fees:</strong> Our platform charges no
                                    additional fees
                                </li>
                            </ul>
                            <p className="text-muted-foreground/80 mt-1 text-xs">
                                Wrapping TAO to vTAO is a direct staking operation with only network
                                gas fees.
                            </p>
                        </div>
                    )}

                {/* vTAO to TAO unwrapping */}
                {fromToken.token === 'vTAO' &&
                    toToken.token === 'tao' &&
                    fromToken.chain === 'btevm' &&
                    toToken.chain === 'btevm' && (
                        <div className="space-y-1">
                            <p className="text-xs font-medium text-orange-400">vTAO Unwrapping:</p>
                            <ul className="ml-2 space-y-1">
                                <li>
                                    • <strong>Wrapping Gas:</strong> Gas fee for unstaking vTAO to
                                    receive TAO
                                </li>
                                <li>
                                    • <strong>No Platform Fees:</strong> Our platform charges no
                                    additional fees
                                </li>
                            </ul>
                            <p className="text-muted-foreground/80 mt-1 text-xs">
                                Unwrapping vTAO to TAO is a direct unstaking operation with only
                                network gas fees.
                            </p>
                        </div>
                    )}

                <div className="border-border/50 mt-2 border-t pt-2">
                    <p className="text-muted-foreground/80 text-xs">
                        <strong>Important:</strong> All fees are paid in the native token of the
                        source chain. Ensure you have sufficient balance for gas fees before
                        initiating any transaction.
                    </p>
                </div>
            </div>
        </div>
    );
}

// TokenOption component for the modal
interface TokenOptionProps {
    token: SelectedToken;
    onSelect: (token: SelectedToken) => void;
    tokenBalance: number;
}

function TokenOption({ token, onSelect, tokenBalance }: TokenOptionProps) {
    return (
        <Button
            variant="ghost"
            className="hover:bg-muted/50 flex h-auto w-full items-center justify-between p-3"
            onClick={() => onSelect(token)}
        >
            <div className="flex items-center space-x-3">
                <div className="relative h-8 w-8">
                    <Image
                        src={TOKEN_LOGOS[token.token].logo}
                        alt={TOKEN_LOGOS[token.token].name}
                        width={32}
                        height={32}
                        className="rounded-full"
                        unoptimized
                    />
                    {/* Chain logo as subscript */}
                    <div className="absolute -right-1 -bottom-1 h-4 w-4">
                        <Image
                            src={CHAIN_INFO[token.chain].logo}
                            alt={CHAIN_INFO[token.chain].name}
                            width={16}
                            height={16}
                            className="border-background rounded-full border-2"
                            unoptimized
                        />
                    </div>
                </div>
                <div className="text-left">
                    <div className="font-medium">{TOKEN_LOGOS[token.token].name}</div>
                    <div className="text-muted-foreground text-sm">
                        {CHAIN_INFO[token.chain].name}
                    </div>
                </div>
            </div>
            <div className="text-right">
                <div className="text-sm">{tokenBalance === 0 ? '0' : tokenBalance.toFixed(9)}</div>
            </div>
        </Button>
    );
}

// Audit Badge Component
function AuditBadge() {
    return (
        <Card className="border-border bg-card">
            <CardContent className="p-4">
                <div className="flex items-center justify-between gap-3">
                    {/* Zellic Branding Link */}
                    <a
                        href="https://zellic.io"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group flex flex-1 items-center gap-3 transition-opacity hover:opacity-80"
                    >
                        <div className="relative flex h-10 w-10 flex-shrink-0 items-center justify-center">
                            <Image
                                src="/other-logos/zellic.png"
                                alt="Zellic"
                                width={40}
                                height={40}
                                className="rounded"
                                unoptimized
                            />
                            {/* Green shield badge overlay */}
                            <div className="ring-card absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full bg-green-500 shadow-md ring-2">
                                <FiShield className="h-3 w-3 text-white" />
                            </div>
                        </div>
                        <div className="flex-1">
                            <div className="text-sm font-semibold">Audited by Zellic</div>
                            <div className="text-muted-foreground group-hover:text-foreground text-xs transition-colors">
                                Learn more →
                            </div>
                        </div>
                    </a>

                    {/* PDF Report Button */}
                    <Button
                        size="sm"
                        className="h-8 flex-shrink-0 px-3 text-xs"
                        onClick={() =>
                            window.open(
                                'https://latent.to/Wrapped%20Staked%20TAO%20-%20Zellic%20Audit%20Report.pdf',
                                '_blank',
                                'noopener,noreferrer'
                            )
                        }
                    >
                        View Report
                    </Button>
                </div>
            </CardContent>
        </Card>
    );
}
