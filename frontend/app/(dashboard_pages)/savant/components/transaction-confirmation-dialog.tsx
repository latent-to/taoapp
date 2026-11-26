import { AddressDisplay } from '@/components/ui/address-display';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { usePortfolioAllocation } from '@/context/portfolio-context';
import { useWallet } from '@/context/wallet-context';
import React, { useState, useEffect } from 'react';
import { FiAlertTriangle, FiRefreshCw, FiChevronDown } from 'react-icons/fi';
import { PolkadotPayload } from '@/types';
import { getColdkeyBalance } from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

interface TransactionConfirmationDialogProps {
    transactionData: any;
    onApprove: (polkadotPayload: PolkadotPayload) => void;
    onReject: () => void;
    isProcessing?: boolean;
    className?: string;
}

export function TransactionConfirmationDialog({
    transactionData,
    onApprove,
    onReject,
    isProcessing = false,
    className = '',
}: TransactionConfirmationDialogProps) {
    const { isConnected, selectedAccount, connect } = useWallet();
    const {
        data: allocationData,
        loading: allocationLoading,
        error: allocationError,
    } = usePortfolioAllocation();
    const { api, isConnected: isSubtensorApiConnected, reconnect } = useSubtensorApi();

    // State for validator selection
    const [selectedValidator, setSelectedValidator] = useState<any>(null);
    const [showValidatorDropdown, setShowValidatorDropdown] = useState(false);
    const [availableValidators, setAvailableValidators] = useState<any[]>([]);
    const [polkadotPayload, setPolkadotPayload] = useState<PolkadotPayload>(
        transactionData.polkadot_payload
    );
    const [inputAmount, setInputAmount] = useState<string>(() => {
        const isStake = transactionData.transaction_type.toLowerCase() === 'stake';
        const amount = isStake
            ? transactionData.estimated_amounts?.estimated_tao
            : transactionData.estimated_amounts?.estimated_alpha;
        return Number(amount).toFixed(3);
    });

    // Add this state near the top of the component with other state variables
    const [coldkeyBalance, setColdkeyBalance] = useState<number>(0);

    // Handle amount change
    const handleAmountChange = (value: string) => {
        setInputAmount(value);
        setPolkadotPayload(prev => ({
            ...prev,
            params: {
                ...prev.params,
                amount: Number(value),
            },
        }));
    };

    // Handle validator selection
    const handleValidatorSelect = (validator: any) => {
        setSelectedValidator(validator);
        setPolkadotPayload(prev => ({
            ...prev,
            params: {
                ...prev.params,
                hotkey: validator.hotkey,
            },
        }));
        setShowValidatorDropdown(false);
    };

    // Add this useEffect to fetch the balance whenever the selected account changes
    useEffect(() => {
        if (!selectedAccount?.address || !api) return;

        const fetchBalance = async () => {
            try {
                const balance = await getColdkeyBalance(api, selectedAccount.address);
                setColdkeyBalance(balance);
            } catch (error) {
                console.error('Error fetching coldkey balance');
            }
        };

        fetchBalance();

        // Update every 30 seconds
        const intervalId = setInterval(fetchBalance, 30000);

        return () => clearInterval(intervalId);
    }, [selectedAccount?.address, api]);

    // Get available validators for the current subnet when allocation data changes
    useEffect(() => {
        if (!allocationData || !polkadotPayload.params.netuid || !selectedAccount) {
            setAvailableValidators([]);
            return;
        }

        // Find allocations for the current subnet and wallet address
        const subnetAllocations = allocationData.positions
            .filter(
                (allocation: any) =>
                    allocation.netuid === polkadotPayload.params.netuid &&
                    allocation.coldkey === selectedAccount?.address &&
                    allocation.stake > 0 // Only show validators with actual stake
            )
            .sort((a, b) => b.stake - a.stake); // Sort by stake descending

        setAvailableValidators(subnetAllocations);

        if (subnetAllocations.length > 0) {
            setSelectedValidator(subnetAllocations[0]);
            // Update the payload with the first validator's hotkey
            setPolkadotPayload(prev => ({
                ...prev,
                params: {
                    ...prev.params,
                    hotkey: subnetAllocations[0].hotkey,
                },
            }));
        }
    }, [allocationData, polkadotPayload.params.netuid, selectedAccount]);

    // Close dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (showValidatorDropdown && event.target) {
                const target = event.target as Element;
                if (!target.closest('.validator-dropdown-container')) {
                    setShowValidatorDropdown(false);
                }
            }
        };

        if (showValidatorDropdown) {
            document.addEventListener('mousedown', handleClickOutside);
            return () => document.removeEventListener('mousedown', handleClickOutside);
        }
    }, [showValidatorDropdown]);

    // Update polkadot payload when transaction data changes
    useEffect(() => {
        setPolkadotPayload(transactionData.polkadot_payload);

        // Update input amount
        const isStake = transactionData.transaction_type.toLowerCase() === 'stake';
        const amount = isStake
            ? transactionData.estimated_amounts?.estimated_tao
            : transactionData.estimated_amounts?.estimated_alpha;
        setInputAmount(Number(amount).toFixed(3));
    }, [transactionData]);

    if (!transactionData) return null;

    const isUnstakeOperation = transactionData?.polkadot_payload?.operation === 'unstake';

    // Handle approval with potentially updated validator and transaction data
    const handleApprove = () => {
        onApprove(polkadotPayload);
    };

    return (
        <div
            className={`mt-2 rounded-lg border border-amber-100 p-3 dark:border-amber-900/50 ${className}`}
        >
            <div className="mb-2 flex items-center gap-2">
                <FiAlertTriangle className="text-amber-500 dark:text-amber-400" size={16} />
                <h4 className="font-medium text-amber-700 dark:text-amber-300">
                    Trade Confirmation Required
                </h4>
            </div>

            <div className="space-y-3">
                {/* Transaction Details */}
                <div>
                    {allocationLoading && isUnstakeOperation && (
                        <div className="bg-muted/50 mb-2 flex items-center gap-2 rounded-lg p-2">
                            <FiRefreshCw className="animate-spin" size={14} />
                            <span className="text-sm">Loading your staking positions...</span>
                        </div>
                    )}

                    {isUnstakeOperation &&
                        !allocationLoading &&
                        availableValidators.length === 0 && (
                            <div className="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-900 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                                <div className="flex items-start gap-2">
                                    <FiAlertTriangle className="mt-0.5 flex-none" size={14} />
                                    <div className="text-sm">
                                        <div className="font-medium">
                                            No staking positions found
                                        </div>
                                        <div className="mt-1">
                                            You don't have any staked tokens on this subnet that can
                                            be unstaked.
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}

                    <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                        {/* Left Column - Wallet, Subnet, Operation */}
                        <div className="grid grid-cols-1 gap-2 border-r border-amber-100 pr-4 dark:border-amber-900/50">
                            <div className="flex h-7 items-center justify-between">
                                <span className="font-medium text-amber-700 dark:text-amber-300">
                                    Wallet:
                                </span>
                                <span className="text-gray-700 dark:text-gray-300">
                                    {isConnected && selectedAccount
                                        ? `${selectedAccount.address.slice(0, 6)}...${selectedAccount.address.slice(-4)}`
                                        : 'Not connected'}
                                </span>
                            </div>

                            <div className="flex h-7 items-center justify-between">
                                <span className="font-medium text-amber-700 dark:text-amber-300">
                                    Subnet:
                                </span>
                                <span className="flex items-center gap-2 text-gray-700 dark:text-gray-300">
                                    <SubnetLogo netuid={polkadotPayload.params.netuid} size="sm" />
                                    <span>
                                        SN{polkadotPayload.params.netuid}{' '}
                                        {transactionData.subnet_info?.name}
                                    </span>
                                </span>
                            </div>

                            <div className="flex h-7 items-center justify-between">
                                <span className="font-medium text-amber-700 dark:text-amber-300">
                                    Operation:
                                </span>
                                <span className="text-gray-700 capitalize dark:text-gray-300">
                                    <span
                                        className={`capitalize ${
                                            transactionData.polkadot_payload?.operation.toLowerCase() ===
                                            'stake'
                                                ? 'text-green-600 dark:text-green-400'
                                                : 'text-red-600 dark:text-red-400'
                                        }`}
                                    >
                                        {transactionData.polkadot_payload?.operation.toLowerCase()}
                                    </span>
                                </span>
                            </div>
                        </div>

                        {/* Right Column - Amount and Validator */}
                        <div className="grid grid-cols-1 gap-2">
                            <div className="flex h-7 items-center justify-between">
                                <span className="font-medium text-amber-700 dark:text-amber-300">
                                    Amount:
                                </span>
                                <div className="flex items-center gap-2">
                                    <input
                                        type="number"
                                        value={inputAmount}
                                        onChange={e => handleAmountChange(e.target.value)}
                                        step="0.001"
                                        min="0"
                                        className="w-24 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-right text-sm text-gray-700 focus:border-amber-500 focus:outline-none dark:border-amber-800 dark:bg-amber-900/30 dark:text-gray-300"
                                    />
                                    <span className="text-sm text-gray-700 dark:text-gray-300">
                                        {polkadotPayload.operation.toLowerCase() === 'stake'
                                            ? 'TAO'
                                            : transactionData.subnet_info?.symbol}
                                    </span>
                                </div>
                            </div>

                            <div className="flex h-7 items-center justify-between">
                                <span className="font-medium text-amber-700 dark:text-amber-300">
                                    Validator:
                                </span>

                                {isUnstakeOperation ? (
                                    <div className="h-full flex-1 text-right">
                                        <div className="validator-dropdown-container relative h-full">
                                            <button
                                                onClick={() =>
                                                    setShowValidatorDropdown(!showValidatorDropdown)
                                                }
                                                className="inline-flex h-full w-[200px] items-center justify-between rounded-md border border-amber-200 bg-amber-50 px-2.5 text-sm transition-colors hover:bg-amber-100 focus:ring-2 focus:ring-amber-500 focus:ring-offset-1 focus:outline-none dark:border-amber-800 dark:bg-amber-900/30 dark:hover:bg-amber-900/50"
                                                disabled={isProcessing}
                                                type="button"
                                            >
                                                <span className="truncate text-gray-700 dark:text-gray-300">
                                                    {selectedValidator?.validator_name ||
                                                        (selectedValidator?.hotkey ? (
                                                            <AddressDisplay
                                                                address={selectedValidator.hotkey}
                                                                variant="hotkey"
                                                                href={null}
                                                                avatar={false}
                                                                textClassName="text-gray-700 dark:text-gray-300"
                                                            />
                                                        ) : (
                                                            'Select Validator'
                                                        ))}
                                                </span>
                                                <FiChevronDown
                                                    className={`ml-2 flex-shrink-0 text-amber-600 transition-transform dark:text-amber-400 ${showValidatorDropdown ? 'rotate-180' : ''}`}
                                                    size={14}
                                                />
                                            </button>

                                            {showValidatorDropdown && (
                                                <div className="absolute top-full right-0 z-10 mt-1 max-h-32 w-[200px] overflow-y-auto rounded-md border border-amber-200 bg-white shadow-lg dark:border-amber-800 dark:bg-gray-900">
                                                    {availableValidators.map((validator, index) => (
                                                        <button
                                                            key={index}
                                                            onClick={() =>
                                                                handleValidatorSelect(validator)
                                                            }
                                                            className="w-full px-2.5 py-1 text-right text-sm transition-colors hover:bg-amber-50 dark:hover:bg-amber-900/30"
                                                            type="button"
                                                        >
                                                            <div className="flex items-center justify-between">
                                                                <span className="truncate text-gray-700 dark:text-gray-300">
                                                                    {validator.validator_name ||
                                                                        (validator.hotkey ? (
                                                                            <AddressDisplay
                                                                                address={
                                                                                    validator.hotkey
                                                                                }
                                                                                variant="hotkey"
                                                                                href={null}
                                                                                avatar={false}
                                                                                textClassName="text-gray-700 dark:text-gray-300"
                                                                            />
                                                                        ) : (
                                                                            'Unknown Validator'
                                                                        ))}
                                                                </span>
                                                                <span className="ml-3 flex-shrink-0 text-xs text-amber-600 dark:text-amber-400">
                                                                    {validator.stake?.toFixed(4) ||
                                                                        '0'}{' '}
                                                                    {
                                                                        transactionData.subnet_info
                                                                            ?.symbol
                                                                    }
                                                                </span>
                                                            </div>
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                ) : (
                                    <span className="text-gray-700 dark:text-gray-300">
                                        {transactionData.validator_info?.validator_name ||
                                            'Auto-selected'}
                                    </span>
                                )}
                            </div>

                            {isUnstakeOperation && selectedValidator?.stake ? (
                                <div className="flex h-7 items-center justify-between">
                                    <span className="font-medium text-amber-700 dark:text-amber-300">
                                        Available to Unstake:
                                    </span>
                                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                                        {selectedValidator.stake.toFixed(4)}{' '}
                                        {transactionData.subnet_info?.symbol}
                                    </span>
                                </div>
                            ) : (
                                <div className="flex h-7 items-center justify-between">
                                    <span className="font-medium text-amber-700 dark:text-amber-300">
                                        Available to Stake:
                                    </span>
                                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                                        {coldkeyBalance.toFixed(4)} TAO
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Actions */}
                <div className="flex gap-2 pt-1">
                    {!isConnected || !selectedAccount ? (
                        <>
                            <button
                                onClick={onReject}
                                className="flex-1 rounded-md border border-red-200 bg-red-50 px-4 py-1.5 text-sm text-red-700 transition-colors hover:bg-red-100 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300 dark:hover:bg-red-900/30"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={connect}
                                className="flex-1 rounded-md bg-amber-600 px-4 py-1.5 text-sm text-white transition-colors hover:bg-amber-700 dark:bg-amber-700 dark:hover:bg-amber-800"
                            >
                                Connect Wallet
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                onClick={onReject}
                                className="flex-1 rounded-md border border-red-200 bg-red-50 px-4 py-1.5 text-sm text-red-700 transition-colors hover:bg-red-100 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300 dark:hover:bg-red-900/30"
                                disabled={isProcessing}
                            >
                                Reject
                            </button>
                            <button
                                onClick={handleApprove}
                                disabled={
                                    isProcessing ||
                                    (isUnstakeOperation && availableValidators.length === 0)
                                }
                                className="flex-1 rounded-md bg-emerald-600 px-4 py-1.5 text-sm text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-500 dark:bg-emerald-700 dark:hover:bg-emerald-800"
                            >
                                {isProcessing ? (
                                    <div className="flex items-center justify-center gap-2">
                                        <FiRefreshCw className="animate-spin" size={14} />
                                        Processing...
                                    </div>
                                ) : (
                                    'Approve'
                                )}
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}

export type { TransactionConfirmationDialogProps };
