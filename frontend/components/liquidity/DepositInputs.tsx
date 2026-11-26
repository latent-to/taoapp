/**
 * Reusable deposit input components
 * Handles TAO and subnet token deposit inputs with balance display
 */

'use client';

import React from 'react';
import { Input } from '@/components/ui/input';
import { AddressDisplay } from '@/components/ui/address-display';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { FiAlertOctagon, FiUser } from 'react-icons/fi';

interface DepositInputsProps {
    netuid: number;
    depositTao: string;
    depositAlpha: string;
    onDepositTaoChange: (value: string) => void;
    onDepositAlphaChange: (value: string) => void;
    taoBalance: number;
    alphaBalance?: number;
    validatorName?: string;
    validatorAddress?: string;
    currentPrice: number;
    taoDisabled?: boolean;
    alphaDisabled?: boolean;
}

export function DepositInputs({
    netuid,
    depositTao,
    depositAlpha,
    onDepositTaoChange,
    onDepositAlphaChange,
    taoBalance,
    alphaBalance = 0,
    validatorName,
    validatorAddress,
    currentPrice,
    taoDisabled = false,
    alphaDisabled = false,
}: DepositInputsProps) {
    // Handle deposit TAO change and auto-calculate alpha
    const handleTaoChange = (value: string) => {
        if (value && (parseFloat(value) < 0 || parseFloat(value) > taoBalance)) {
            return;
        }
        onDepositTaoChange(value);
        if (value && !isNaN(parseFloat(value)) && currentPrice > 0) {
            const taoAmount = parseFloat(value);
            const alphaAmount = taoAmount / currentPrice;
            onDepositAlphaChange(alphaAmount.toFixed(8));
        } else if (!value) {
            onDepositAlphaChange('');
        }
    };

    // Handle deposit alpha change and auto-calculate TAO
    const handleAlphaChange = (value: string) => {
        if (value && (parseFloat(value) < 0 || parseFloat(value) > alphaBalance)) {
            return;
        }
        onDepositAlphaChange(value);
        if (value && !isNaN(parseFloat(value)) && currentPrice > 0) {
            const alphaAmount = parseFloat(value);
            const taoAmount = alphaAmount * currentPrice;
            onDepositTaoChange(taoAmount.toFixed(8));
        } else if (!value) {
            onDepositTaoChange('');
        }
    };

    return (
        <>
            {/* Deposit TAO */}
            {taoDisabled ? (
                <div className="flex items-center justify-center rounded-lg border border-gray-800 bg-gray-900/20 p-2">
                    <div className="flex items-center gap-2">
                        <FiAlertOctagon className="h-5 w-5 text-blue-300" />
                        <div className="text-left">
                            <div className="text-xs font-semibold text-blue-300">
                                Price is below range
                            </div>
                            <div className="text-xs text-blue-400/80">
                                Position will be 100% Alpha
                            </div>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="rounded-lg border border-gray-800 bg-gray-900/20 p-2">
                    <div className="mb-1 flex items-center justify-between text-xs">
                        <label className="font-medium text-gray-400">Deposit TAO</label>
                        <span className="text-gray-500">MAX: {taoBalance.toFixed(4)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <Input
                            type="number"
                            value={depositTao}
                            onChange={e => handleTaoChange(e.target.value)}
                            className="h-9 flex-1 border-gray-700 bg-black/30 text-center font-mono text-sm"
                            min={0}
                            max={taoBalance}
                            step={0.01}
                        />
                        <div className="bg-primary text-primary-foreground flex h-9 w-12 items-center justify-center rounded text-xs font-semibold">
                            TAO
                        </div>
                    </div>
                </div>
            )}

            {/* Deposit subnet token */}
            {alphaDisabled ? (
                <div className="flex items-center justify-center rounded-lg border border-gray-800 bg-gray-900/20 p-2">
                    <div className="flex items-center gap-2">
                        <FiAlertOctagon className="h-5 w-5 text-blue-300" />
                        <div className="text-left">
                            <div className="text-xs font-semibold text-blue-300">
                                Price is above range
                            </div>
                            <div className="text-xs text-blue-400/80">
                                Position will be 100% TAO
                            </div>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="rounded-lg border border-gray-800 bg-gray-900/20 p-2">
                    <div className="mb-1 flex items-center justify-between text-xs">
                        <label className="flex items-center gap-1 font-medium text-gray-400">
                            Deposit
                            <SubnetLogo netuid={netuid} size="sm" />
                        </label>
                        <div className="flex items-center gap-1">
                            <span className="text-gray-500">MAX: {alphaBalance.toFixed(4)}</span>
                            {validatorName && validatorAddress && (
                                <ClickableInfoTooltip
                                    content={
                                        <div className="text-xs">
                                            <div className="font-medium">{validatorName}</div>
                                            <div className="text-gray-400">
                                                <AddressDisplay
                                                    address={validatorAddress}
                                                    href={null}
                                                    avatar={false}
                                                    head={4}
                                                    tail={4}
                                                    // The name above falls back to the full
                                                    // address when no identity is set; only then
                                                    // does a label add anything here.
                                                    tag={
                                                        validatorName === validatorAddress
                                                            ? 'replace'
                                                            : 'none'
                                                    }
                                                />
                                            </div>
                                        </div>
                                    }
                                    icon={<FiUser />}
                                    iconSize={8}
                                    side="top"
                                    buttonClassName="p-0 h-auto w-auto"
                                />
                            )}
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <Input
                            type="number"
                            value={depositAlpha}
                            onChange={e => handleAlphaChange(e.target.value)}
                            className="h-9 flex-1 border-gray-700 bg-black/30 text-center font-mono text-sm"
                            step={0.01}
                            min={0}
                            max={alphaBalance}
                        />
                        <div className="flex h-9 w-12 items-center justify-center rounded">
                            <SubnetLogo netuid={netuid} size="md" />
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
