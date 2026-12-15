'use client';

import type React from 'react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { utf8ByteLength } from '@/lib/subnet-identity/identity-fields';
import { cn } from '@/lib/utils';

interface IdentityFieldProps {
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    /** Chain byte limit; shows a live `bytes / limit` counter. */
    limit?: number;
    /** Character limit from the payload schema; shows `chars / limit`. */
    maxChars?: number;
    multiline?: boolean;
    rows?: number;
    placeholder?: string;
    hint?: React.ReactNode;
    error?: string;
    disabled?: boolean;
    className?: string;
}

/**
 * Labelled input with a live size counter. The chain counts UTF-8 bytes, so
 * the byte counter is what decides whether a field is accepted; the
 * character counter is for payload-schema limits.
 */
export function IdentityField({
    id,
    label,
    value,
    onChange,
    limit,
    maxChars,
    multiline = false,
    rows = 3,
    placeholder,
    hint,
    error,
    disabled,
    className,
}: IdentityFieldProps) {
    const bytes = limit !== undefined ? utf8ByteLength(value) : null;
    const overBytes = bytes !== null && limit !== undefined && bytes > limit;
    const overChars = maxChars !== undefined && value.length > maxChars;
    const over = overBytes || overChars;
    const showError =
        error ?? (overBytes ? `Over the chain limit by ${bytes! - limit!} bytes` : undefined);

    const counter =
        bytes !== null
            ? `${bytes.toLocaleString()} / ${limit!.toLocaleString()} bytes`
            : maxChars !== undefined
              ? `${value.length} / ${maxChars}`
              : null;

    const common = {
        id,
        value,
        placeholder,
        disabled,
        'aria-invalid': over || Boolean(error) ? true : undefined,
        className: cn(over || error ? 'border-red-500 focus-visible:ring-red-500' : undefined),
    };

    return (
        <div className={cn('space-y-1.5', className)}>
            <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor={id} className="text-xs font-medium">
                    {label}
                </Label>
                {counter && (
                    <span
                        className={cn(
                            'font-mono text-xs tabular-nums',
                            over ? 'text-destructive' : 'text-muted-foreground'
                        )}
                    >
                        {counter}
                    </span>
                )}
            </div>
            {multiline ? (
                <Textarea {...common} rows={rows} onChange={e => onChange(e.target.value)} />
            ) : (
                <Input {...common} onChange={e => onChange(e.target.value)} />
            )}
            {showError ? (
                <p className="text-destructive text-xs">{showError}</p>
            ) : hint ? (
                <div className="text-muted-foreground text-xs">{hint}</div>
            ) : null}
        </div>
    );
}
