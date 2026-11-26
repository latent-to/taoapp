'use client';

import { useEffect, useState } from 'react';
import { FiSearch, FiX } from 'react-icons/fi';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface TransactionSearchInputProps {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    debounceMs?: number;
    className?: string;
}

export function TransactionSearchInput({
    value,
    onChange,
    placeholder,
    debounceMs = 300,
    className,
}: TransactionSearchInputProps) {
    const [localValue, setLocalValue] = useState(value);

    useEffect(() => {
        setLocalValue(value);
    }, [value]);

    useEffect(() => {
        const handle = window.setTimeout(() => {
            const next = localValue.trim();
            if (next !== value) {
                onChange(next);
            }
        }, debounceMs);
        return () => window.clearTimeout(handle);
    }, [localValue, debounceMs, onChange, value]);

    const clear = () => {
        setLocalValue('');
        if (value) {
            onChange('');
        }
    };

    return (
        <div className={cn('relative w-full sm:w-80', className)}>
            <FiSearch className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2" />
            <Input
                type="text"
                value={localValue}
                onChange={event => setLocalValue(event.target.value)}
                placeholder={placeholder}
                title={placeholder}
                aria-label={placeholder}
                className={cn(
                    'h-8 border-zinc-700 bg-zinc-800/50 pl-8 text-xs',
                    localValue ? 'pr-8' : 'pr-3'
                )}
            />
            {localValue && (
                <button
                    type="button"
                    onClick={clear}
                    className="text-muted-foreground hover:text-primary absolute top-1/2 right-2 -translate-y-1/2"
                    aria-label="Clear search"
                >
                    <FiX className="h-3.5 w-3.5" />
                </button>
            )}
        </div>
    );
}
