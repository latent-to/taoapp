'use client';

import { useRef, useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { gammaDepositQuery, type GammaReadAt } from '@/lib/gamma-client';
import { newGammaSpendReference } from '@/lib/gamma-operations';
import type { GammaControls } from './GammaWorkspace';
import {
    GammaAddress,
    GammaDepositBalances,
    GammaFact,
    GammaInput,
    GammaReadError,
    gammaInputAddress,
    gammaInputNetuid,
    gammaPositiveAmount,
} from './gamma-ui';

export function GammaSpendForm({ at, controls }: { at: GammaReadAt; controls: GammaControls }) {
    const [netuid, setNetuid] = useState('');
    const [hotkey, setHotkey] = useState('');
    const [amount, setAmount] = useState('');
    const [lookup, setLookup] = useState<{ netuid: number; hotkey: string } | null>(null);
    const [lookupError, setLookupError] = useState('');
    const intentRef = useRef<{ key: string; reference: string } | null>(null);
    const slot = useQuery(
        lookup
            ? gammaDepositQuery(at, lookup.netuid, lookup.hotkey)
            : { queryKey: ['gamma', 'spend-slot-disabled'], queryFn: skipToken }
    );
    const deposit = slot.data?.deposit;
    const canSpend = deposit && deposit.spender === controls.account;
    const pending =
        deposit &&
        controls.isPending({ kind: 'spend', netuid: deposit.netuid, hotkey: deposit.hotkey });
    const latestSpend = controls.receipts.find(
        receipt =>
            receipt.intent.kind === 'spend' &&
            receipt.intent.reference === intentRef.current?.reference
    );

    function editTarget() {
        setLookup(null);
        setLookupError('');
        intentRef.current = null;
    }

    return (
        <Card className="grid gap-4 p-4">
            <form
                className="grid gap-4"
                onSubmit={event => {
                    event.preventDefault();
                    const id = gammaInputNetuid(netuid);
                    const address = gammaInputAddress(hotkey);
                    if (id === null || address === null) {
                        setLookupError('Enter a valid NetUID and public deposit hotkey.');
                        return;
                    }
                    setLookupError('');
                    if (lookup) void slot.refetch();
                    else setLookup({ netuid: id, hotkey: address });
                }}
            >
                <fieldset disabled={controls.busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
                    <GammaInput
                        label="NetUID"
                        value={netuid}
                        inputMode="numeric"
                        required
                        onChange={event => {
                            setNetuid(event.target.value);
                            editTarget();
                        }}
                    />
                    <GammaInput
                        label="Deposit hotkey"
                        value={hotkey}
                        required
                        onChange={event => {
                            setHotkey(event.target.value);
                            editTarget();
                        }}
                        hint="Use the public address of the Gamma deposit."
                    />
                </fieldset>
                {lookupError && (
                    <p role="alert" className="text-destructive text-sm">
                        {lookupError}
                    </p>
                )}
                <div>
                    <Button
                        type="submit"
                        variant="outline"
                        disabled={controls.busy || slot.isFetching}
                    >
                        Look up deposit
                    </Button>
                </div>
            </form>
            {lookup && slot.isPending && (
                <p role="status" className="text-sm">
                    Looking up the deposit…
                </p>
            )}
            {slot.isError && (
                <GammaReadError
                    error={slot.error}
                    label="Deposit lookup"
                    retry={() => void slot.refetch()}
                />
            )}
            {lookup && slot.isSuccess && !deposit && (
                <p role="status" className="text-sm">
                    No deposit exists at this subnet and hotkey.
                </p>
            )}
            {deposit && slot.isSuccess && (
                <section className="grid gap-4 border-t pt-4">
                    <GammaDepositBalances deposit={deposit} />
                    <dl className="grid gap-3 sm:grid-cols-2">
                        <GammaFact label="Deposit owner (coldkey)">
                            <GammaAddress address={deposit.coldkey} />
                        </GammaFact>
                        <GammaFact label="Named spender">
                            <GammaAddress address={deposit.spender} />
                        </GammaFact>
                    </dl>
                    {!canSpend ? (
                        <p role="status" className="text-muted-foreground text-sm">
                            Connect the named spender account to deduct Gamma from this deposit.
                        </p>
                    ) : (
                        <form
                            className="grid gap-3"
                            onSubmit={event => {
                                event.preventDefault();
                                controls.review(() => {
                                    const value = gammaPositiveAmount(amount);
                                    if (value > BigInt(deposit.spendable))
                                        throw new Error(
                                            'Enter an amount at or below the spendable balance.'
                                        );
                                    const key = `${deposit.netuid}:${deposit.hotkey}:${controls.account}:${value}`;
                                    if (!intentRef.current || intentRef.current.key !== key)
                                        intentRef.current = {
                                            key,
                                            reference: newGammaSpendReference(),
                                        };
                                    return {
                                        kind: 'spend',
                                        netuid: deposit.netuid,
                                        hotkey: deposit.hotkey,
                                        amount: value,
                                        reference: intentRef.current.reference,
                                    };
                                });
                            }}
                        >
                            <GammaInput
                                label="Amount to spend (Gamma)"
                                inputMode="decimal"
                                value={amount}
                                required
                                disabled={controls.busy}
                                onChange={event => {
                                    setAmount(event.target.value);
                                    intentRef.current = null;
                                }}
                            />
                            <p className="text-muted-foreground text-sm">
                                One reference marks this spend in Activity. The reference does not
                                prevent a repeat spend.
                            </p>
                            <div>
                                <Button
                                    type="submit"
                                    disabled={
                                        controls.busy ||
                                        pending ||
                                        !controls.canReview ||
                                        BigInt(deposit.spendable) === BigInt(0) ||
                                        latestSpend != null
                                    }
                                >
                                    Review Spend
                                </Button>
                            </div>
                            {pending && (
                                <p className="text-muted-foreground text-sm">
                                    Check the pending Spend in Saved transactions.
                                </p>
                            )}
                            {!pending && latestSpend && (
                                <p className="text-muted-foreground text-sm">
                                    Check the result in Saved transactions. Enter an amount for a
                                    new spend.
                                </p>
                            )}
                        </form>
                    )}
                </section>
            )}
        </Card>
    );
}
