import React from 'react';
import { FiTrendingUp, FiTrendingDown } from 'react-icons/fi';

import { MetricCardProps } from '@/types';

export function MetricCard({ title, value, change, icon, isPositive }: MetricCardProps) {
    return (
        <div className="bg-muted/30 border-border/50 rounded-lg border p-2.5">
            <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                    <div className="bg-background rounded-md p-1.5">{icon}</div>
                    <p className="text-muted-foreground text-xs">{title}</p>
                </div>
                {change && (
                    <span
                        className={`text-xs font-medium ${isPositive ? 'text-green-500' : 'text-red-500'}`}
                    >
                        {isPositive ? (
                            <FiTrendingUp className="mr-0.5 inline" size={10} />
                        ) : (
                            <FiTrendingDown className="mr-0.5 inline" size={10} />
                        )}
                        {change}
                    </span>
                )}
            </div>
            <p className="mt-1 text-2xl font-bold">{value}</p>
        </div>
    );
}
