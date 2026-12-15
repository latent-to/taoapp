'use client';

import { PUBLIC_API_BASE_URL, PUBLIC_API_DOCS_URL } from '@/lib/public-api';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { FiCheck, FiCode, FiCopy, FiArrowUpRight, FiX } from 'react-icons/fi';
import { Button } from '@/components/ui/button';

export function DataApiAccess({
    netuid,
    subject,
    endpoint,
    label,
    description,
    note,
    snapshotLabel,
    guideHref,
    expanded = false,
}: {
    netuid?: number;
    subject?: string;
    endpoint: string;
    label: string;
    description: string;
    note: string;
    snapshotLabel: string;
    guideHref: string;
    expanded?: boolean;
}) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const descriptionId = useId();
    const [copiedRequest, setCopiedRequest] = useState('');
    const [copyError, setCopyError] = useState(false);
    const url = new URL(endpoint, PUBLIC_API_BASE_URL);
    const request = `curl --fail '${url.toString()}' \\\n  -H "X-API-Key: $TAO_API_KEY"`;

    async function copyRequest() {
        try {
            await navigator.clipboard.writeText(request);
            setCopiedRequest(request);
            setCopyError(false);
        } catch {
            setCopyError(true);
        }
    }

    const panel = (
        <div className="min-w-0 space-y-5">
            <div className="overflow-hidden rounded-xl border border-white/10 bg-black/20">
                <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5">
                    <div className="flex items-center gap-2 text-xs">
                        <span className="bg-up/10 text-up rounded px-1.5 py-0.5 font-mono font-semibold">
                            GET
                        </span>
                        <span className="text-zinc-400">
                            {label} · {subject ?? `SN${netuid}`}
                        </span>
                    </div>
                    <span className="text-muted-foreground text-xs">JSON</span>
                </div>
                <pre className="text-foreground m-0 overflow-x-auto bg-transparent p-4 font-mono text-xs leading-6 break-all whitespace-pre-wrap">
                    <code>{request}</code>
                </pre>
                <div className="flex items-center justify-between gap-3 border-t border-white/5 px-4 py-2.5">
                    <span className="text-muted-foreground text-xs">{snapshotLabel}</span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={copyRequest}
                        className="text-foreground hover:text-foreground h-7 gap-1.5 px-2 text-xs"
                    >
                        {copiedRequest === request ? (
                            <FiCheck aria-hidden="true" className="size-icon-md text-up" />
                        ) : (
                            <FiCopy aria-hidden="true" className="size-icon-md" />
                        )}
                        {copiedRequest === request ? 'Copied' : 'Copy cURL'}
                    </Button>
                </div>
            </div>
            <div className="text-muted-foreground space-y-2 text-xs leading-5">
                <p className="m-0">
                    Use your key as <code className="text-foreground">TAO_API_KEY</code>.{' '}
                    {description}
                </p>
                <p className="m-0">{note}</p>
                {copyError && (
                    <p role="alert" className="text-warning">
                        Could not copy. Select and copy the request above.
                    </p>
                )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-xs">
                <Link
                    href="/developer"
                    className="text-foreground inline-flex items-center gap-1.5"
                >
                    Get an API key <FiArrowUpRight aria-hidden="true" className="size-icon-md" />
                </Link>
                <div className="text-muted-foreground flex items-center gap-4">
                    {!expanded && (
                        <Link href={guideHref} className="hover:text-foreground transition-colors">
                            Usage guide
                        </Link>
                    )}
                    <a
                        href={PUBLIC_API_DOCS_URL}
                        className="hover:text-foreground inline-flex items-center gap-1.5 transition-colors"
                    >
                        API reference <FiArrowUpRight aria-hidden="true" className="size-icon-md" />
                    </a>
                </div>
            </div>
        </div>
    );

    if (expanded) return panel;

    return (
        <>
            <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-muted-foreground hover:text-foreground h-8 gap-1.5 bg-transparent text-xs"
                aria-label="Get this data via API"
                aria-haspopup="dialog"
                onClick={() => dialogRef.current?.showModal()}
            >
                <FiCode aria-hidden="true" className="size-icon-md" /> API
            </Button>

            <dialog
                ref={dialogRef}
                aria-labelledby={titleId}
                aria-describedby={descriptionId}
                className="backdrop:bg-overlay bg-popover text-foreground fixed top-1/2 left-1/2 m-0 hidden max-h-[85dvh] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 gap-5 overflow-y-auto rounded-2xl border p-5 open:grid sm:p-6"
                onClick={event => {
                    if (event.target !== event.currentTarget) return;
                    const bounds = event.currentTarget.getBoundingClientRect();
                    if (
                        event.clientX < bounds.left ||
                        event.clientX > bounds.right ||
                        event.clientY < bounds.top ||
                        event.clientY > bounds.bottom
                    ) {
                        dialogRef.current?.close();
                    }
                }}
            >
                <button
                    type="button"
                    onClick={() => dialogRef.current?.close()}
                    aria-label="Close API dialog"
                    className="text-muted-foreground hover:text-foreground absolute top-4 right-4 rounded p-1 focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                    <FiX aria-hidden="true" />
                </button>
                <div className="space-y-2 pr-6">
                    <div className="text-muted-foreground mb-3 inline-flex items-center gap-2 text-xs">
                        <FiCode aria-hidden="true" className="size-icon-sm" /> TAO.app API
                    </div>
                    <h2
                        id={titleId}
                        className="text-foreground m-0 border-0 p-0 text-xl font-semibold tracking-tight"
                    >
                        Get this data via API
                    </h2>
                    <p id={descriptionId} className="text-muted-foreground text-sm leading-6">
                        Query {subject ?? `subnet ${netuid}`} from your scripts, apps, or agents.
                    </p>
                </div>
                {panel}
            </dialog>
        </>
    );
}
