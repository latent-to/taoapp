/**
 * Reusable position info display component
 * Shows position size and claimable fees
 */

'use client';

import React from 'react';
import { SubnetLogo } from '@/components/ui/subnet-logo';

interface PositionInfoProps {
    netuid: number;
    taoAmount: number;
    alphaAmount: number;
    feesTao: number;
    feesAlpha: number;
    currentPrice: number;
}

export function PositionInfo({
    netuid,
    taoAmount,
    alphaAmount,
    feesTao,
    feesAlpha,
    currentPrice,
}: PositionInfoProps) {
    return (
        <div className="row-span-2 rounded-lg border border-gray-800 bg-gray-900/20 p-2">
            <div className="space-y-3 text-xs">
                {/* Position Size */}
                <div>
                    <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-muted-foreground font-medium">Position Size:</span>
                        <span className="font-mono font-semibold text-white">
                            {(taoAmount + alphaAmount * currentPrice).toFixed(6)} τ
                        </span>
                    </div>
                    <div className="ml-2 space-y-1">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1">
                                <SubnetLogo netuid={0} size="sm" />
                                <span className="text-gray-400">TAO</span>
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="font-mono text-white">{taoAmount.toFixed(6)}</span>
                                <span className="w-4 text-center text-white">τ</span>
                            </div>
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1">
                                <SubnetLogo netuid={netuid} size="sm" />
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="font-mono text-white">
                                    {(alphaAmount * currentPrice).toFixed(6)}
                                </span>
                                <span className="w-4 text-center text-white">τ</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Claimable Fees */}
                <div>
                    <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-muted-foreground font-medium">Claimable Fees:</span>
                        <span className="font-mono font-semibold text-white">
                            {(feesTao + feesAlpha * currentPrice).toFixed(6)} τ
                        </span>
                    </div>
                    <div className="ml-2 space-y-1">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1">
                                <SubnetLogo netuid={0} size="sm" />
                                <span className="text-gray-400">TAO</span>
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="font-mono text-white">{feesTao.toFixed(6)}</span>
                                <span className="w-4 text-center text-white">τ</span>
                            </div>
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1">
                                <SubnetLogo netuid={netuid} size="sm" />
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="font-mono text-white">{feesAlpha.toFixed(6)}</span>
                                <SubnetLogo netuid={netuid} size="sm" />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
