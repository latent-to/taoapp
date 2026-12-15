'use client';

import { useState } from 'react';
import { CallArg } from '@/types';
import { Button } from '@/components/ui/button';
import { FiCopy, FiCheck } from 'react-icons/fi';
import RawValueDisplay from './RawValueDisplay';

export default function CallArgsDisplay({ callArgs }: { callArgs: CallArg[] }) {
    const [copiedField, setCopiedField] = useState<string | null>(null);

    const copyToClipboard = async (text: string, field: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 2000);
        } catch (err) {
            console.error('Failed to copy text: ', err);
        }
    };

    if (!callArgs?.length) {
        return (
            <div className="text-muted-foreground py-6 text-center text-sm">No call args found</div>
        );
    }

    return (
        <div className="w-full">
            {callArgs.map((callArg, index) => (
                <div
                    key={callArg.name}
                    className={`border-border/40 flex min-h-[44px] ${index < callArgs.length - 1 ? 'border-b' : ''}`}
                >
                    <div className="flex w-[140px] shrink-0 flex-col justify-center px-4 py-3 md:w-[180px]">
                        <span className="text-sm font-medium">{callArg.name}</span>
                        <span className="text-muted-foreground font-mono text-xs">
                            {callArg.type_}
                        </span>
                    </div>
                    <div className="flex min-w-0 flex-1 items-start gap-2 px-4 py-3">
                        <div className="min-w-0 flex-1">
                            <RawValueDisplay value={callArg.value} className="w-auto flex-1" />
                        </div>
                        {callArg.value && (
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 shrink-0 self-start p-0"
                                onClick={() => copyToClipboard(callArg.value, callArg.name)}
                                aria-label={`Copy ${callArg.name} value`}
                            >
                                {copiedField === callArg.name ? (
                                    <FiCheck className="size-icon-md text-up" />
                                ) : (
                                    <FiCopy className="size-icon-md text-muted-foreground" />
                                )}
                            </Button>
                        )}
                    </div>
                </div>
            ))}
        </div>
    );
}
