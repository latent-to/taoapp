'use client';

import { useState } from 'react';
import { FiCheck, FiCopy, FiDownload } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { downloadTextFile } from '@/lib/subnet-identity/export';

interface ExtrinsicExportProps {
    /** Ready-to-paste btcli command for the same call. */
    btcliCommand: string;
    /** `tx.method.toHex()` when the chain API is available, else null. */
    callDataHex: string | null;
    /** Builds the JSON document for the download button. */
    buildExportDoc: () => unknown;
    filename: string;
    disabled?: boolean;
}

/**
 * Everything an owner needs to submit the same extrinsic without this site:
 * a btcli command, a JSON file of the call arguments, and the SCALE call data
 * for Polkadot.js Apps (Developer → Extrinsics → Decode).
 */
export function ExtrinsicExport({
    btcliCommand,
    callDataHex,
    buildExportDoc,
    filename,
    disabled,
}: ExtrinsicExportProps) {
    function handleDownload() {
        downloadTextFile(filename, JSON.stringify(buildExportDoc(), null, 2) + '\n');
    }

    return (
        <div className="space-y-4">
            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">btcli</span>
                    <CopyTextButton value={btcliCommand} disabled={disabled} label="Copy command" />
                </div>
                <pre className="bg-surface max-h-48 overflow-auto rounded-md border p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
                    {btcliCommand}
                </pre>
                <p className="text-muted-foreground text-xs">
                    Add your <code>--wallet-name</code> and <code>--network</code> flags. btcli asks
                    for confirmation before signing.
                </p>
            </div>

            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">Call data (Polkadot.js Apps)</span>
                    <CopyTextButton
                        value={callDataHex ?? ''}
                        disabled={disabled || !callDataHex}
                        label="Copy hex"
                    />
                </div>
                {callDataHex ? (
                    <pre className="bg-surface max-h-24 overflow-auto rounded-md border p-3 font-mono text-xs break-all whitespace-pre-wrap">
                        {callDataHex}
                    </pre>
                ) : (
                    <p className="text-muted-foreground text-xs italic">
                        Available once the chain connection is up and every field is within its
                        limit.
                    </p>
                )}
            </div>

            <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleDownload}
                disabled={disabled}
                className="w-full"
            >
                <FiDownload className="size-icon-md mr-1.5" />
                Download call arguments (JSON)
            </Button>
        </div>
    );
}

function CopyTextButton({
    value,
    label,
    disabled,
}: {
    value: string;
    label: string;
    disabled?: boolean;
}) {
    const [copied, setCopied] = useState(false);

    async function handleCopy() {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch (error) {
            console.error('Clipboard write failed:', error);
        }
    }

    return (
        <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleCopy}
            disabled={disabled}
            className="h-7 px-2 text-xs"
        >
            {copied ? (
                <FiCheck className="size-icon-md text-up mr-1" />
            ) : (
                <FiCopy className="size-icon-md mr-1" />
            )}
            {copied ? 'Copied' : label}
        </Button>
    );
}
