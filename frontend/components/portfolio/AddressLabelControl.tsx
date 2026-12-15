'use client';

import { useState, type FormEvent } from 'react';
import { useWallet } from '@/context/wallet-context';
import { ensureWalletAuthenticated } from '@/lib/wallet-auth';
import {
    describeLabelKind,
    labelKindClassName,
    useAddressLabel,
} from '@/components/ui/address-name-tag';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';

export function AddressLabelControl({ address }: { address: string }) {
    const { data: label, isError } = useAddressLabel(address);
    const { selectedAccount, connect } = useWallet();
    const [open, setOpen] = useState(false);
    const [suggestion, setSuggestion] = useState('');
    const [source, setSource] = useState('');
    const [notes, setNotes] = useState('');
    const [pending, setPending] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const [error, setError] = useState('');

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!selectedAccount || pending) return;
        setPending(true);
        setError('');
        try {
            // Authenticate the actual signer when a proxy account is selected.
            await ensureWalletAuthenticated({
                ...selectedAccount,
                address: selectedAccount.signer.address,
            });
            const response = await fetch('/api/beta/address/labels/suggestions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    address,
                    label: suggestion.trim(),
                    source_url: source.trim(),
                    notes: notes.trim(),
                }),
            });
            if (!response.ok) {
                throw new Error(
                    response.status === 429
                        ? 'You can submit up to five suggestions per hour. Please try again later.'
                        : 'Could not submit your suggestion. Please try again.'
                );
            }
            setSubmitted(true);
        } catch (error) {
            setError(error instanceof Error ? error.message : 'Could not submit suggestion.');
        } finally {
            setPending(false);
        }
    }

    return (
        <div className="flex flex-wrap items-center gap-2 text-xs">
            {label && (
                <span
                    className={cn('rounded px-2 py-1', labelKindClassName(label))}
                    title={`${describeLabelKind(label)} · ${address}`}
                >
                    {label.label}
                </span>
            )}
            {isError && <span className="text-muted-foreground">Public labels unavailable</span>}
            <Dialog
                open={open}
                onOpenChange={value => {
                    if (!pending) setOpen(value);
                }}
            >
                <DialogTrigger asChild>
                    <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground underline underline-offset-4"
                        onClick={() => {
                            setSuggestion(label?.label ?? '');
                            setSource('');
                            setNotes('');
                            setSubmitted(false);
                            setError('');
                        }}
                    >
                        {label ? 'Suggest a label correction' : 'Suggest a public label'}
                    </button>
                </DialogTrigger>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Suggest a public address label</DialogTitle>
                        <DialogDescription>
                            Labels help everyone identify addresses. Suggestions are reviewed before
                            publication. A label is not an endorsement.
                        </DialogDescription>
                    </DialogHeader>
                    <p className="text-muted-foreground font-mono text-xs break-all">{address}</p>
                    {submitted ? (
                        <p role="status">Thanks! Your suggestion has been submitted for review.</p>
                    ) : (
                        <form onSubmit={submit} className="space-y-4">
                            <label className="block space-y-1 text-sm">
                                <span>Public label</span>
                                <Input
                                    value={suggestion}
                                    onChange={event => setSuggestion(event.target.value)}
                                    required
                                    minLength={2}
                                    maxLength={80}
                                    disabled={pending}
                                    placeholder="e.g. Organization: Treasury"
                                />
                            </label>
                            <label className="block space-y-1 text-sm">
                                <span>Source URL</span>
                                <Input
                                    type="url"
                                    pattern="https?://.*"
                                    value={source}
                                    onChange={event => setSource(event.target.value)}
                                    required
                                    maxLength={2048}
                                    disabled={pending}
                                    placeholder="https://example.com/address-proof"
                                />
                            </label>
                            <label className="block space-y-1 text-sm">
                                <span>Supporting details (optional)</span>
                                <Input
                                    value={notes}
                                    onChange={event => setNotes(event.target.value)}
                                    maxLength={1000}
                                    disabled={pending}
                                />
                            </label>
                            <p className="text-muted-foreground text-xs">
                                Your wallet signature identifies the submitter. It does not send a
                                transaction.
                            </p>
                            {error && (
                                <p role="alert" className="text-destructive text-sm">
                                    {error}
                                </p>
                            )}
                            {selectedAccount ? (
                                <Button
                                    type="submit"
                                    disabled={pending || suggestion.trim().length < 2}
                                >
                                    {pending ? 'Submitting…' : 'Submit for review'}
                                </Button>
                            ) : (
                                <Button
                                    type="button"
                                    onClick={() => {
                                        void connect().catch(() =>
                                            setError('Could not connect wallet. Please try again.')
                                        );
                                    }}
                                >
                                    Connect wallet to suggest
                                </Button>
                            )}
                        </form>
                    )}
                </DialogContent>
            </Dialog>
        </div>
    );
}
