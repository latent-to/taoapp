/**
 * Hook for managing price range state and validation
 * Handles min/max price inputs and validation logic
 */

import { useState, useMemo, useEffect } from 'react';
import type { PriceBounds } from '../liquidity-dialog-types';

interface UsePriceRangeProps {
    initialMin?: number;
    initialMax?: number;
    chartPriceBounds: PriceBounds;
}

export function usePriceRange({ initialMin, initialMax, chartPriceBounds }: UsePriceRangeProps) {
    const [minPrice, setMinPrice] = useState<string>('');
    const [maxPrice, setMaxPrice] = useState<string>('');
    const [isDraggingMin, setIsDraggingMin] = useState(false);
    const [isDraggingMax, setIsDraggingMax] = useState(false);

    // Initialize from props
    useEffect(() => {
        if (initialMin !== undefined) {
            setMinPrice(initialMin.toFixed(8));
        }
        if (initialMax !== undefined) {
            setMaxPrice(initialMax.toFixed(8));
        }
    }, [initialMin, initialMax]);

    // Validate price range
    const priceRangeValid = useMemo(() => {
        const min = parseFloat(minPrice);
        const max = parseFloat(maxPrice);
        return !isNaN(min) && !isNaN(max) && min < max && min > 0;
    }, [minPrice, maxPrice]);

    // Handle drag events
    const handleMouseMove = (e: React.MouseEvent, chartHeight: number) => {
        if (!isDraggingMin && !isDraggingMax) return;

        const mouseY = e.nativeEvent.offsetY;
        const percentage = 1 - mouseY / chartHeight;
        const priceRange = chartPriceBounds.max - chartPriceBounds.min;
        const newPrice = chartPriceBounds.min + percentage * priceRange;

        if (isDraggingMin) {
            setMinPrice(Math.max(0, newPrice).toFixed(8));
        } else if (isDraggingMax) {
            setMaxPrice(newPrice.toFixed(8));
        }
    };

    const startDragging = (type: 'min' | 'max') => {
        if (type === 'min') {
            setIsDraggingMin(true);
        } else {
            setIsDraggingMax(true);
        }
    };

    const stopDragging = () => {
        setIsDraggingMin(false);
        setIsDraggingMax(false);
    };

    // Cleanup on unmount
    useEffect(() => {
        if (isDraggingMin || isDraggingMax) {
            window.addEventListener('mouseup', stopDragging);
            return () => {
                window.removeEventListener('mouseup', stopDragging);
            };
        }
    }, [isDraggingMin, isDraggingMax]);

    return {
        minPrice,
        maxPrice,
        setMinPrice,
        setMaxPrice,
        priceRangeValid,
        isDraggingMin,
        isDraggingMax,
        handleMouseMove,
        startDragging,
        stopDragging,
    };
}
