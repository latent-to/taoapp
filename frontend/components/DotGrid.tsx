'use client';

import type { CSSProperties } from 'react';
import './DotGrid.css';

export interface DotGridProps {
    dotSize?: number;
    gap?: number;
    baseColor?: string;
    className?: string;
    style?: CSSProperties;
}

/** A decorative repeating dot pattern rendered entirely by the browser's CSS. */
export default function DotGrid({
    dotSize = 4,
    gap = 16,
    baseColor = '#271E37',
    className = '',
    style,
}: DotGridProps) {
    const diameter = Math.max(1, dotSize);
    const patternStyle: CSSProperties & {
        '--tao-dot-diameter': string;
        '--tao-dot-spacing': string;
        '--tao-dot-color': string;
    } = {
        '--tao-dot-diameter': `${diameter}px`,
        '--tao-dot-spacing': `${diameter + Math.max(0, gap)}px`,
        '--tao-dot-color': baseColor,
        ...style,
    };

    return (
        <div aria-hidden="true" className={`tao-dot-backdrop ${className}`} style={patternStyle} />
    );
}
