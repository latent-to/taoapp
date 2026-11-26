'use client';

import React, { useState, useEffect } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/ui/badge';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { FiLoader, FiAlertCircle, FiCheckCircle, FiDroplet, FiChevronDown } from 'react-icons/fi';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useSubnetContext } from '@/context/subnet-context';
import {
    getStakeInfoForColdkey,
    type TransactionStatus,
    batchUnstakeMultipleSubnets,
} from '@/lib/subtensor-utils';
import type { ApiPromise } from '@polkadot/api';
import { cn } from '@/lib/utils';
import { Identicon } from '@polkadot/react-identicon';
import { formatAddress } from '@/lib/wallet-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { dataErrorMessage, logDataError } from '@/lib/data-error';

interface LiquidateAlphaDialogProps {
    isOpen: boolean;
    onClose: () => void;
}

export function LiquidateAlphaDialog({ isOpen, onClose }: LiquidateAlphaDialogProps) {
    const { selectedAccount, accounts: walletAccounts } = useWallet();
    const { api, isConnected } = useSubtensorApi();
    const { subnetScreenerItems } = useSubnetContext();

    const [threshold, setThreshold] = useState<string>('0.01');
    const [selectedSubnets, setSelectedSubnets] = useState<number[]>([]);
    const [isSubnetSelectorOpen, setIsSubnetSelectorOpen] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [isLoadingStakeInfo, setIsLoadingStakeInfo] = useState(false);
    const [stakeInfo, setStakeInfo] = useState<
        Array<{ netuid: number; stake: number; validator: string }>
    >([]);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState<string>('');

    useEffect(() => {
        if (isOpen && api && isConnected && selectedAccount) {
            loadStakeInfo();
        }
    }, [isOpen, api, isConnected, selectedAccount]);

    async function loadStakeInfo() {
        if (!api || !isConnected || !selectedAccount) {
            return;
        }

        setIsLoadingStakeInfo(true);
        setError('');
        try {
            const info = await getStakeInfoForColdkey(api, selectedAccount.address);
            setStakeInfo(info);
        } catch (err: unknown) {
            logDataError(err, 'stake info');
            setError(dataErrorMessage(err, 'stake info'));
        } finally {
            setIsLoadingStakeInfo(false);
        }
    }

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) {
            setError(message);
        } else if (status === 'inBlock' || status === 'finalized') {
            setError('');
        }
    }

    function getSubnetsBelowThreshold(): number[] {
        if (!stakeInfo.length) {
            return [];
        }

        const thresholdNum = parseFloat(threshold) || 0;

        // Create a mapping of netuid to price from subnet screener
        const priceMap: { [netuid: number]: number } = {};
        subnetScreenerItems.forEach(item => {
            priceMap[item.netuid] = item.price;
        });

        // Calculate total stake per subnet
        const subnetStakes: { [netuid: number]: number } = {};
        stakeInfo.forEach(item => {
            if (!subnetStakes[item.netuid]) {
                subnetStakes[item.netuid] = 0;
            }
            subnetStakes[item.netuid] += item.stake;
        });

        // Filter subnets where (alpha stake * price) < threshold in TAO
        return Object.entries(subnetStakes)
            .filter(([netuid, totalAlphaStake]) => {
                const netuidNum = parseInt(netuid);
                if (netuidNum === 0) return false; // Exclude Root subnet
                const price = priceMap[netuidNum] || 1;
                const totalTaoValue = totalAlphaStake * price;
                return totalTaoValue < thresholdNum;
            })
            .map(([netuid]) => parseInt(netuid));
    }

    async function liquidateSubnets(api: ApiPromise, netuids: number[]) {
        if (!selectedAccount) {
            throw new Error('No wallet account selected');
        }

        handleStatusChange('preparing', 'Loading stake information...');
        const stakeInfo = await getStakeInfoForColdkey(api, selectedAccount.address);

        const relevantStakes = stakeInfo.filter(
            item => netuids.includes(item.netuid) && item.netuid !== 0
        );

        if (relevantStakes.length === 0) {
            throw new Error('No stake found for the selected subnets');
        }

        // Build a single array of all unstake requests with netuid included
        const unstakeRequests = relevantStakes.map(stake => ({
            netuid: stake.netuid,
            hotkey: stake.validator,
            amount: stake.stake,
            limitPrice: '0',
            allowPartial: false,
        }));

        await batchUnstakeMultipleSubnets(api, unstakeRequests, {
            account: selectedAccount,
            allAccounts: walletAccounts,
            onStatusChange: handleStatusChange,
        });
    }

    async function handleLiquidateAll() {
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }

        if (!selectedAccount) {
            setError('No wallet account selected. Please connect your wallet.');
            return;
        }

        const subnetsToLiquidate = getSubnetsBelowThreshold();

        if (subnetsToLiquidate.length === 0) {
            setError('No subnets found below the threshold.');
            return;
        }

        setIsLoading(true);
        setError('');
        setTxStatus('preparing');

        try {
            await liquidateSubnets(api, subnetsToLiquidate);

            setTxStatus('finalized');
            setTimeout(() => {
                onClose();
                setTxStatus('idle');
                setIsLoading(false);
                loadStakeInfo();
            }, 2000);
        } catch (err: any) {
            setError(err.message || 'Failed to liquidate alpha');
            setTxStatus('error');
            setIsLoading(false);
        }
    }

    async function handleLiquidateSelected() {
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }

        if (!selectedAccount) {
            setError('No wallet account selected. Please connect your wallet.');
            return;
        }

        if (selectedSubnets.length === 0) {
            setError('Please select at least one subnet to liquidate.');
            return;
        }

        setIsLoading(true);
        setError('');
        setTxStatus('preparing');

        try {
            await liquidateSubnets(
                api,
                [...selectedSubnets].sort((a, b) => a - b)
            );

            setTxStatus('finalized');
            setTimeout(() => {
                onClose();
                setTxStatus('idle');
                setIsLoading(false);
                setSelectedSubnets([]);
                loadStakeInfo();
            }, 2000);
        } catch (err: any) {
            setError(err.message || 'Failed to liquidate alpha');
            setTxStatus('error');
            setIsLoading(false);
        }
    }

    function handleClose() {
        if (isLoading) {
            return;
        }
        setSelectedSubnets([]);
        setError('');
        setTxStatus('idle');
        setIsSubnetSelectorOpen(false);
        onClose();
    }

    function toggleSubnet(netuid: number) {
        setSelectedSubnets(prev =>
            prev.includes(netuid) ? prev.filter(n => n !== netuid) : [...prev, netuid]
        );
    }

    function clearSelection() {
        setSelectedSubnets([]);
    }

    function selectSubnetsBelowThreshold() {
        const subnetsBelow = getSubnetsBelowThreshold();
        setSelectedSubnets(subnetsBelow);
    }

    const isSubmitting = isLoading && txStatus !== 'idle' && txStatus !== 'error';
    const isSuccess = txStatus === 'finalized';
    const subnetsBelowThreshold = getSubnetsBelowThreshold();

    const availableSubnets = Array.from(new Set(stakeInfo.map(item => item.netuid))).sort(
        (a, b) => a - b
    );

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="max-w-[calc(100vw-2rem)] overflow-x-hidden sm:max-w-[600px]">
                <DialogHeader>
                    <DialogTitle className="text-lg sm:text-xl">Liquidate Alpha</DialogTitle>
                    <DialogDescription className="text-sm break-words">
                        Instantly unstake from multiple subnets in one action. Select all subnets
                        below your chosen threshold, or manually pick which to liquidate.
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 overflow-x-hidden sm:space-y-6">
                    {isLoadingStakeInfo ? (
                        <div className="flex items-center justify-center gap-2 py-6 sm:py-8">
                            <LoadingSpinner message="Loading stake info..." size="md" />
                        </div>
                    ) : (
                        <>
                            {selectedAccount && (
                                <div className="bg-muted/30 border-border space-y-1.5 rounded-md border px-2.5 py-1.5 sm:space-y-2 sm:px-3 sm:py-2">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <span className="text-muted-foreground shrink-0 text-xs sm:text-sm">
                                            Wallet:
                                        </span>
                                        <div className="flex min-w-0 items-center gap-2">
                                            <Identicon
                                                value={selectedAccount.address}
                                                size={16}
                                                className="shrink-0"
                                            />
                                            <span className="truncate font-mono text-xs sm:text-sm">
                                                {formatAddress(selectedAccount.address)}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            )}

                            <div className="space-y-2">
                                <div className="flex items-center gap-2">
                                    <Label htmlFor="threshold" className="text-xs sm:text-sm">
                                        Threshold (TAO)
                                    </Label>
                                    <ClickableInfoTooltip
                                        content="Subnets with total stake below this threshold will be liquidated when using 'Sell All'."
                                        iconSize={14}
                                    />
                                </div>
                                <Input
                                    id="threshold"
                                    type="number"
                                    step="0.001"
                                    min="0"
                                    value={threshold}
                                    onChange={e => setThreshold(e.target.value)}
                                    disabled={isSubmitting || isSuccess}
                                    className="text-xs sm:text-sm"
                                    placeholder="0.01"
                                />
                                {subnetsBelowThreshold.length > 0 && (
                                    <p className="text-muted-foreground text-xs">
                                        {subnetsBelowThreshold.length} subnet
                                        {subnetsBelowThreshold.length === 1 ? '' : 's'} below
                                        threshold
                                    </p>
                                )}
                            </div>

                            <div className="flex min-w-0 flex-col items-stretch gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                                <Button
                                    type="button"
                                    onClick={handleLiquidateAll}
                                    disabled={
                                        isSubmitting ||
                                        isSuccess ||
                                        !selectedAccount ||
                                        !isConnected ||
                                        isLoadingStakeInfo ||
                                        subnetsBelowThreshold.length === 0
                                    }
                                    variant="default"
                                    className="w-full sm:w-auto"
                                >
                                    {isSubmitting && selectedSubnets.length === 0 ? (
                                        <>
                                            <FiLoader className="mr-2 h-4 w-4 shrink-0 animate-spin" />
                                            <span>
                                                {txStatus === 'signing' && 'Signing...'}
                                                {txStatus === 'broadcasting' && 'Broadcasting...'}
                                                {txStatus === 'preparing' && 'Preparing...'}
                                                {txStatus === 'inBlock' && 'Finalizing...'}
                                                {txStatus === 'finalized' && 'Done!'}
                                            </span>
                                        </>
                                    ) : (
                                        <>
                                            <FiDroplet className="mr-2 h-4 w-4 shrink-0" />
                                            <span>Sell All ({subnetsBelowThreshold.length})</span>
                                        </>
                                    )}
                                </Button>

                                <div className="flex items-center gap-2 sm:gap-3">
                                    <div className="hidden flex-1 border-t sm:block"></div>
                                    <span className="text-muted-foreground shrink-0 text-xs whitespace-nowrap">
                                        or
                                    </span>
                                    <div className="hidden flex-1 border-t sm:block"></div>
                                </div>

                                <div className="flex w-full min-w-0 flex-col items-stretch gap-3 sm:w-auto sm:flex-row sm:items-center">
                                    <Popover
                                        open={isSubnetSelectorOpen}
                                        onOpenChange={setIsSubnetSelectorOpen}
                                    >
                                        <PopoverTrigger asChild>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                disabled={
                                                    isSubmitting ||
                                                    !selectedAccount ||
                                                    !isConnected ||
                                                    isLoadingStakeInfo
                                                }
                                                className="w-full justify-between sm:w-auto sm:min-w-[160px]"
                                            >
                                                <span>
                                                    {selectedSubnets.length === 0
                                                        ? 'Select Subnets'
                                                        : `${selectedSubnets.length} SN${selectedSubnets.length === 1 ? '' : 's'} Selected`}
                                                </span>
                                                <FiChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                                            </Button>
                                        </PopoverTrigger>
                                        <PopoverContent
                                            className="w-[calc(100vw-3rem)] max-w-[520px] p-0"
                                            align="start"
                                        >
                                            <div className="p-3 sm:p-4">
                                                <div className="mb-3 flex flex-col gap-2 sm:mb-4 sm:flex-row sm:items-center sm:justify-between">
                                                    <h4 className="text-xs font-semibold sm:text-sm">
                                                        Select Subnets
                                                    </h4>
                                                    <div className="flex gap-1.5">
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="sm"
                                                            onClick={selectSubnetsBelowThreshold}
                                                            className="h-7 flex-1 px-2 text-xs sm:flex-initial sm:px-2.5"
                                                        >
                                                            Below Threshold
                                                        </Button>
                                                        {selectedSubnets.length > 0 && (
                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="sm"
                                                                onClick={clearSelection}
                                                                className="h-7 flex-1 px-2 text-xs sm:flex-initial sm:px-2.5"
                                                            >
                                                                Clear
                                                            </Button>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="bg-muted/20 overflow-hidden rounded-lg border">
                                                    <div
                                                        className="h-[240px] overflow-x-hidden overflow-y-auto sm:h-[320px]"
                                                        onWheel={e => {
                                                            e.stopPropagation();
                                                            const element = e.currentTarget;
                                                            const {
                                                                scrollTop,
                                                                scrollHeight,
                                                                clientHeight,
                                                            } = element;
                                                            const isScrollingDown = e.deltaY > 0;
                                                            const isScrollingUp = e.deltaY < 0;
                                                            const isAtTop = scrollTop === 0;
                                                            const isAtBottom =
                                                                scrollTop + clientHeight >=
                                                                scrollHeight - 1;

                                                            if (
                                                                (isScrollingDown && !isAtBottom) ||
                                                                (isScrollingUp && !isAtTop)
                                                            ) {
                                                                e.preventDefault();
                                                                element.scrollTop += e.deltaY;
                                                            }
                                                        }}
                                                    >
                                                        <div className="p-2 sm:p-3">
                                                            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 sm:gap-2">
                                                                {Array.from(
                                                                    { length: 128 },
                                                                    (_, i) => i + 1
                                                                ).map(netuid => {
                                                                    const isSelected =
                                                                        selectedSubnets.includes(
                                                                            netuid
                                                                        );
                                                                    const hasStake =
                                                                        availableSubnets.includes(
                                                                            netuid
                                                                        );
                                                                    return (
                                                                        <label
                                                                            key={netuid}
                                                                            className={cn(
                                                                                'group flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1.5 transition-colors sm:gap-2.5 sm:px-2.5 sm:py-2',
                                                                                isSelected
                                                                                    ? 'bg-primary/10 hover:bg-primary/15'
                                                                                    : hasStake
                                                                                      ? 'hover:bg-muted/60'
                                                                                      : 'cursor-not-allowed opacity-50'
                                                                            )}
                                                                        >
                                                                            <Checkbox
                                                                                checked={isSelected}
                                                                                onCheckedChange={() =>
                                                                                    hasStake &&
                                                                                    toggleSubnet(
                                                                                        netuid
                                                                                    )
                                                                                }
                                                                                disabled={!hasStake}
                                                                                className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4"
                                                                            />
                                                                            <SubnetLogo
                                                                                netuid={netuid}
                                                                                size="sm"
                                                                                className="shrink-0"
                                                                            />
                                                                            <span
                                                                                className={cn(
                                                                                    'font-mono text-[10px] transition-colors sm:text-xs',
                                                                                    isSelected
                                                                                        ? 'text-primary font-semibold'
                                                                                        : hasStake
                                                                                          ? 'text-foreground/80'
                                                                                          : 'text-muted-foreground'
                                                                                )}
                                                                            >
                                                                                {netuid}
                                                                            </span>
                                                                        </label>
                                                                    );
                                                                })}
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                                {selectedSubnets.length > 0 && (
                                                    <div className="mt-2 flex items-center gap-2 border-t pt-2 sm:mt-3 sm:pt-3">
                                                        <span className="text-muted-foreground text-[10px] sm:text-xs">
                                                            {selectedSubnets.length} Selected
                                                        </span>
                                                    </div>
                                                )}
                                            </div>
                                        </PopoverContent>
                                    </Popover>

                                    <Button
                                        type="button"
                                        onClick={handleLiquidateSelected}
                                        disabled={
                                            isSubmitting ||
                                            !selectedAccount ||
                                            !isConnected ||
                                            isLoadingStakeInfo ||
                                            selectedSubnets.length === 0
                                        }
                                        variant="outline"
                                        className="w-full sm:w-auto"
                                    >
                                        {isSubmitting && selectedSubnets.length > 0 ? (
                                            <>
                                                <FiLoader className="mr-2 h-4 w-4 shrink-0 animate-spin" />
                                                <span>
                                                    {txStatus === 'signing' && 'Signing...'}
                                                    {txStatus === 'broadcasting' &&
                                                        'Broadcasting...'}
                                                    {txStatus === 'preparing' && 'Preparing...'}
                                                    {txStatus === 'inBlock' && 'Finalizing...'}
                                                    {txStatus === 'finalized' && 'Done!'}
                                                </span>
                                            </>
                                        ) : (
                                            <span>Sell Selected</span>
                                        )}
                                    </Button>
                                </div>
                            </div>

                            {selectedSubnets.length > 0 && (
                                <div className="bg-muted/30 flex min-w-0 flex-wrap items-center gap-1 rounded-md border px-2 py-1 sm:gap-1.5 sm:px-2 sm:py-1.5">
                                    <span className="text-muted-foreground shrink-0 text-[9px] font-medium sm:text-[10px]">
                                        Selected:
                                    </span>
                                    <div className="flex min-w-0 flex-1 flex-wrap gap-0.5 sm:gap-1">
                                        {[...selectedSubnets]
                                            .sort((a, b) => a - b)
                                            .slice(0, 12)
                                            .map(netuid => (
                                                <Badge
                                                    key={netuid}
                                                    variant="secondary"
                                                    className="px-1 py-0 font-mono text-[9px] sm:px-1.5 sm:text-[10px]"
                                                >
                                                    {netuid}
                                                </Badge>
                                            ))}
                                        {selectedSubnets.length > 12 && (
                                            <Badge
                                                variant="outline"
                                                className="px-1 py-0 text-[9px] sm:px-1.5 sm:text-[10px]"
                                            >
                                                +{selectedSubnets.length - 12}
                                            </Badge>
                                        )}
                                    </div>
                                </div>
                            )}
                        </>
                    )}

                    {error && (
                        <div className="bg-destructive/10 text-destructive border-destructive/20 flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiAlertCircle className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0 sm:h-5 sm:w-5" />
                            <span className="min-w-0 text-xs break-words sm:text-sm">{error}</span>
                        </div>
                    )}

                    {isSuccess && (
                        <div className="flex min-w-0 items-start gap-2 rounded-lg border border-green-500/20 bg-green-500/10 px-3 py-2 text-green-500 sm:items-center sm:gap-3 sm:px-4 sm:py-3">
                            <FiCheckCircle className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0 sm:h-5 sm:w-5" />
                            <span className="m-0 min-w-0 text-xs break-words sm:text-sm">
                                Success! Alpha has been liquidated successfully.
                            </span>
                        </div>
                    )}

                    <DialogFooter className="gap-2 sm:gap-0">
                        <Button
                            type="button"
                            variant="outline"
                            onClick={handleClose}
                            disabled={isSubmitting}
                            className="w-full sm:w-auto"
                        >
                            {isSuccess ? 'Close' : 'Cancel'}
                        </Button>
                    </DialogFooter>
                </div>
            </DialogContent>
        </Dialog>
    );
}
