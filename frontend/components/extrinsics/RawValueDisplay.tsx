'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';

interface RawValueDisplayProps {
    value: string;
    className?: string;
    truncateChars?: number;
    disableUnderscoreFormatting?: boolean;
}

export default function RawValueDisplay({
    value,
    className = '',
    truncateChars = 220,
    disableUnderscoreFormatting = false,
}: RawValueDisplayProps) {
    const { prettyValue, isPrettyJson } = useMemo(() => {
        if (!value) return { prettyValue: '', isPrettyJson: false };

        function tryParseJson(input: string): any | null {
            try {
                return JSON.parse(input);
            } catch {
                return null;
            }
        }

        function normalizePythonLikeJson(input: string): string {
            // Heuristics: convert Python repr to JSON
            let s = input;
            // Replace Python booleans and None
            s = s
                .replace(/\bTrue\b/g, 'true')
                .replace(/\bFalse\b/g, 'false')
                .replace(/\bNone\b/g, 'null');
            // Replace single-quoted strings with double-quoted strings
            // This is a heuristic and assumes no escaped single quotes inside
            s = s.replace(/'([^']*)'/g, '"$1"');
            return s;
        }

        function formatDecimalNumbersWithUnderscores(input: string): string {
            // Format only decimal numbers (integers) with underscores, not floats
            return input.replace(/\b(\d+)(?![.\d])/g, match => {
                return match.replace(/\B(?=(\d{3})+(?!\d))/g, '_');
            });
        }

        const trimmed = value.trim();

        // First attempt: parse raw string if it looks like JSON
        const looksLikeJson =
            (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
            (trimmed.startsWith('[') && trimmed.endsWith(']'));

        if (looksLikeJson) {
            const parsed = tryParseJson(trimmed);
            if (parsed !== null) {
                const formatted = JSON.stringify(parsed, null, 2);
                const finalValue = disableUnderscoreFormatting
                    ? formatted
                    : formatDecimalNumbersWithUnderscores(formatted);
                return { prettyValue: finalValue, isPrettyJson: true };
            }
            // Attempt normalization for Python-like structures
            const normalized = normalizePythonLikeJson(trimmed);
            const parsedNormalized = tryParseJson(normalized);
            if (parsedNormalized !== null) {
                const formatted = JSON.stringify(parsedNormalized, null, 2);
                const finalValue = disableUnderscoreFormatting
                    ? formatted
                    : formatDecimalNumbersWithUnderscores(formatted);
                return { prettyValue: finalValue, isPrettyJson: true };
            }
        }

        // Second attempt: value might itself be a JSON-encoded string containing JSON
        // e.g. '"{\"a\":1}"' -> parse once to inner string, then parse again
        const onceParsed = tryParseJson(trimmed);
        if (typeof onceParsed === 'string') {
            const inner = onceParsed.trim();
            const innerLooksLikeJson =
                (inner.startsWith('{') && inner.endsWith('}')) ||
                (inner.startsWith('[') && inner.endsWith(']'));
            if (innerLooksLikeJson) {
                const twiceParsed = tryParseJson(inner);
                if (twiceParsed !== null) {
                    const formatted = JSON.stringify(twiceParsed, null, 2);
                    const finalValue = disableUnderscoreFormatting
                        ? formatted
                        : formatDecimalNumbersWithUnderscores(formatted);
                    return { prettyValue: finalValue, isPrettyJson: true };
                }
                // Try normalization on inner string
                const normalizedInner = normalizePythonLikeJson(inner);
                const parsedNormalizedInner = tryParseJson(normalizedInner);
                if (parsedNormalizedInner !== null) {
                    const formatted = JSON.stringify(parsedNormalizedInner, null, 2);
                    const finalValue = disableUnderscoreFormatting
                        ? formatted
                        : formatDecimalNumbersWithUnderscores(formatted);
                    return { prettyValue: finalValue, isPrettyJson: true };
                }
            }
        }

        const finalValue = disableUnderscoreFormatting
            ? value
            : formatDecimalNumbersWithUnderscores(value);
        return { prettyValue: finalValue, isPrettyJson: false };
    }, [value, disableUnderscoreFormatting]);

    const isTruncated = useMemo(
        () => prettyValue.length > truncateChars,
        [prettyValue, truncateChars]
    );
    const displayValue = useMemo(() => {
        if (!isTruncated) return prettyValue;
        return prettyValue.slice(0, truncateChars) + '\u2026'; // ellipsis
    }, [isTruncated, prettyValue, truncateChars]);

    const [open, setOpen] = useState(false);

    return (
        <div className={`relative w-full ${className}`}>
            {isPrettyJson ? (
                <pre className="bg-muted/60 m-0 block w-full rounded px-2 py-2 font-mono text-xs break-words whitespace-pre-wrap">
                    {displayValue}
                </pre>
            ) : (
                <code className="bg-muted/60 block w-full rounded px-2 py-2 font-mono text-xs break-words whitespace-pre-wrap">
                    {displayValue}
                </code>
            )}
            {isTruncated && (
                <div className="mt-1 flex justify-end">
                    <Dialog open={open} onOpenChange={setOpen}>
                        <DialogTrigger asChild>
                            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs">
                                View full
                            </Button>
                        </DialogTrigger>
                        <DialogContent className="max-w-3xl">
                            <DialogHeader>
                                <DialogTitle>Value</DialogTitle>
                                <DialogDescription className="sr-only">
                                    Raw extrinsic value details
                                </DialogDescription>
                            </DialogHeader>
                            <div className="bg-muted/60 max-h-[80vh] overflow-auto rounded p-3">
                                <pre className="m-0 font-mono text-xs break-words whitespace-pre-wrap">
                                    {prettyValue}
                                </pre>
                            </div>
                        </DialogContent>
                    </Dialog>
                </div>
            )}
        </div>
    );
}
