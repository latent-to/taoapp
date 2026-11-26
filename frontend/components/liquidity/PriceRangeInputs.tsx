/**
 * Reusable price range input component
 * Provides inputs for lower and upper price bounds
 */

'use client';

import React from 'react';
import { Input } from '@/components/ui/input';

interface PriceRangeInputsProps {
    minPrice: string;
    maxPrice: string;
    onMinPriceChange: (value: string) => void;
    onMaxPriceChange: (value: string) => void;
    currentPrice: number;
}

export function PriceRangeInputs({
    minPrice,
    maxPrice,
    onMinPriceChange,
    onMaxPriceChange,
    currentPrice,
}: PriceRangeInputsProps) {
    const minPriceNum = parseFloat(minPrice);
    const maxPriceNum = parseFloat(maxPrice);

    const lowerBoundPercentage =
        !isNaN(minPriceNum) && currentPrice > 0
            ? ((minPriceNum - currentPrice) / currentPrice) * 100
            : null;

    const upperBoundPercentage =
        !isNaN(maxPriceNum) && currentPrice > 0
            ? ((maxPriceNum - currentPrice) / currentPrice) * 100
            : null;

    return (
        <>
            {/* Lower Bound */}
            <div className="rounded-lg border border-gray-800 bg-gray-900/20 p-2">
                <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-medium text-gray-400">Lower Bound</label>
                    {lowerBoundPercentage !== null && (
                        <span className="text-xs text-gray-500">
                            {lowerBoundPercentage > 0 ? '+' : ''}
                            {lowerBoundPercentage.toFixed(2)}%
                        </span>
                    )}
                </div>
                <Input
                    type="number"
                    value={minPrice}
                    onChange={e => onMinPriceChange(e.target.value)}
                    className="h-9 text-center font-mono text-sm"
                    step="0.0005"
                    placeholder="Min price"
                />
            </div>

            {/* Upper Bound */}
            <div className="rounded-lg border border-gray-800 bg-gray-900/20 p-2">
                <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-medium text-gray-400">Upper Bound</label>
                    {upperBoundPercentage !== null && (
                        <span className="text-xs text-gray-500">
                            {upperBoundPercentage > 0 ? '+' : ''}
                            {upperBoundPercentage.toFixed(2)}%
                        </span>
                    )}
                </div>
                <Input
                    type="number"
                    value={maxPrice}
                    onChange={e => onMaxPriceChange(e.target.value)}
                    className="h-9 text-center font-mono text-sm"
                    step="0.0005"
                    placeholder="Max price"
                />
            </div>
        </>
    );
}
