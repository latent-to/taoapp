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
                        <span className="rounded bg-emerald-400/10 px-1.5 py-0.5 font-mono font-semibold text-emerald-400">
                            GET
                        </span>
                        <span className="text-zinc-400">
                            {label} · {subject ?? `SN${netuid}`}
                        </span>
                    </div>
                    <span className="text-xs text-zinc-500">JSON</span>
                </div>
                <pre className="m-0 overflow-x-auto bg-transparent p-4 font-mono text-xs leading-6 break-all whitespace-pre-wrap text-zinc-200">
                    <code>{request}</code>
                </pre>
                <div className="flex items-center justify-between gap-3 border-t border-white/5 px-4 py-2.5">
                    <span className="text-xs text-zinc-500">{snapshotLabel}</span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={copyRequest}
                        className="h-7 gap-1.5 px-2 text-xs text-zinc-300 hover:bg-white/5 hover:text-white"
                    >
                        {copiedRequest === request ? (
                            <FiCheck aria-hidden="true" className="text-emerald-400" />
                        ) : (
                            <FiCopy aria-hidden="true" />
                        )}
                        {copiedRequest === request ? 'Copied' : 'Copy cURL'}
                    </Button>
                </div>
            </div>
            <div className="space-y-2 text-xs leading-5 text-zinc-400">
                <p className="m-0">
                    Use your key as <code className="text-zinc-300">TAO_API_KEY</code>.{' '}
                    {description}
                </p>
                <p className="m-0">{note}</p>
                {copyError && (
                    <p role="alert" className="text-amber-400">
                        Could not copy. Select and copy the request above.
                    </p>
                )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4 text-xs">
                <Link
                    href="/developer"
                    className="inline-flex items-center gap-1.5 text-zinc-200 transition-colors hover:text-white"
                >
                    Get an API key <FiArrowUpRight aria-hidden="true" />
                </Link>
                <div className="flex items-center gap-4 text-zinc-400">
                    {!expanded && (
                        <Link href={guideHref} className="transition-colors hover:text-white">
                            Usage guide
                        </Link>
                    )}
                    <a
                        href={PUBLIC_API_DOCS_URL}
                        className="inline-flex items-center gap-1.5 transition-colors hover:text-white"
                    >
                        API reference <FiArrowUpRight aria-hidden="true" />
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
                className="h-8 gap-1.5 border-gray-700 bg-transparent text-xs text-zinc-400 hover:border-zinc-500 hover:bg-white/5 hover:text-white"
                aria-label="Get this data via API"
                aria-haspopup="dialog"
                onClick={() => dialogRef.current?.showModal()}
            >
                <FiCode aria-hidden="true" /> API
            </Button>

            <dialog
                ref={dialogRef}
                aria-labelledby={titleId}
                aria-describedby={descriptionId}
                className="fixed top-1/2 left-1/2 m-0 hidden max-h-[85dvh] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 gap-5 overflow-y-auto rounded-2xl border border-white/10 bg-[#18181b] p-5 text-zinc-100 shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm open:grid sm:p-6"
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
                    className="absolute top-4 right-4 rounded p-1 text-zinc-400 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                    <FiX aria-hidden="true" />
                </button>
                <div className="space-y-2 pr-6">
                    <div className="mb-3 inline-flex items-center gap-2 text-xs text-zinc-500">
                        <FiCode aria-hidden="true" /> TAO.app API
                    </div>
                    <h2
                        id={titleId}
                        className="m-0 border-0 p-0 text-xl font-semibold tracking-tight text-zinc-100"
                    >
                        Get this data via API
                    </h2>
                    <p id={descriptionId} className="text-sm leading-6 text-zinc-400">
                        Query {subject ?? `subnet ${netuid}`} from your scripts, apps, or agents.
                    </p>
                </div>
                {panel}
            </dialog>
        </>
    );
}
