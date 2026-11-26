import React from 'react';
import { TooltipProps } from 'recharts';
import { dateTimeFormatter, decimalFormatter } from './chart-utils';

export interface CustomTooltipProps extends TooltipProps<number, string> {
    dataKey: string;
    title: string;
    valueFormatter?: 'decimal' | 'percentage' | 'currency' | ((value: number) => string);
    precision?: number;
}

export const CustomTooltip = ({
    active,
    payload,
    label,
    dataKey,
    title,
    valueFormatter = 'decimal',
    precision,
}: CustomTooltipProps) => {
    if (!active || !payload || !payload.length) return null;

    const value = payload[0]?.payload[dataKey];

    // Don't render tooltip if value is 0 or NaN
    if (value === 0 || isNaN(value)) return null;

    // Format the value based on the valueFormatter type
    const formatValue = (val: number): string => {
        if (typeof valueFormatter === 'function') {
            return valueFormatter(val);
        }

        switch (valueFormatter) {
            case 'percentage':
                return `${val.toFixed(precision ?? 2)}%`;
            case 'currency':
                return decimalFormatter(val, precision);
            case 'decimal':
            default:
                return decimalFormatter(val, precision);
        }
    };

    return (
        <div
            style={{
                backgroundColor: '#1a1b26',
                borderColor: '#2a2b36',
                borderRadius: '0.375rem',
                color: '#ffffff',
                padding: '4px 8px',
                fontSize: '0.75rem',
                boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
                border: '1px solid #2a2b36',
            }}
        >
            <p style={{ margin: 0, marginBottom: '2px' }}>{dateTimeFormatter(label)}</p>
            <p style={{ margin: 0 }}>
                <span>{title}: </span>
                <span>{formatValue(value)}</span>
            </p>
        </div>
    );
};
