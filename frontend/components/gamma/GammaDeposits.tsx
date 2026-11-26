'use client';

import { useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { gammaDepositsQuery, type GammaDeposit, type GammaReadAt } from '@/lib/gamma-client';
import type { GammaIntent } from '@/lib/gamma-operations';
import type { GammaControls } from './GammaWorkspace';
import {
    GAMMA_ACTION_LABELS,
    GammaAddress,
    GammaCapFields,
    GammaDepositBalances,
    GammaFact,
    GammaInput,
    GammaReadError,
    gammaPositiveAmount,
    parseGammaCap,
} from './gamma-ui';

type DepositAction = Extract<
    GammaIntent,
    { kind: 'setCap' | 'setSpender' | 'move' | 'close' }
>['kind'];

export function GammaDeposits({
    at,
    controls,
    onMint,
    canMint,
}: {
    at: GammaReadAt;
    controls: GammaControls;
    onMint: (deposit: GammaDeposit) => void;
    canMint: (netuid: number) => boolean;
}) {
    const deposits = useQuery(
        controls.account
            ? gammaDepositsQuery(at, controls.account)
            : { queryKey: ['gamma', 'deposits-disabled'], queryFn: skipToken }
    );
    if (!controls.account)
        return (
            <p className="text-muted-foreground text-sm">
                Connect the coldkey that owns your deposits.
            </p>
        );
    if (deposits.isError)
        return (
            <GammaReadError
                error={deposits.error}
                label="Gamma deposits"
                retry={() => void deposits.refetch()}
            />
        );
    if (deposits.isPending)
        return (
            <p role="status" className="text-muted-foreground text-sm">
                Loading Gamma deposits…
            </p>
        );
    if (!deposits.data.deposits.length)
        return (
            <p className="text-muted-foreground text-sm">
                This coldkey has no Gamma deposits. Start with Mint in Services.
            </p>
        );
    return (
        <div className="grid gap-3">
            <p className="text-muted-foreground text-sm">
                Your coldkey owns each deposit. The hotkey identifies it on its subnet. Only its
                spender can deduct Gamma.
            </p>
            {deposits.data.deposits.map(deposit => (
                <GammaDepositCard
                    key={`${deposit.netuid}:${deposit.hotkey}`}
                    deposit={deposit}
                    controls={controls}
                    canMint={canMint(deposit.netuid)}
                    onMint={() => onMint(deposit)}
                />
            ))}
        </div>
    );
}

function GammaDepositCard({
    deposit,
    controls,
    onMint,
    canMint,
}: {
    deposit: GammaDeposit;
    controls: GammaControls;
    onMint: () => void;
    canMint: boolean;
}) {
    const [action, setAction] = useState<DepositAction | null>(null);
    const empty = BigInt(deposit.balance) === BigInt(0);
    const actions: DepositAction[] = ['setCap', 'setSpender', empty ? 'close' : 'move'];
    return (
        <Card className="grid gap-4 p-4">
            <h3 className="font-semibold">SN{deposit.netuid} deposit</h3>
            <GammaDepositBalances deposit={deposit} />
            <dl className="grid grid-cols-2 gap-3">
                <GammaFact label="Deposit hotkey">
                    <GammaAddress address={deposit.hotkey} />
                </GammaFact>
                <GammaFact label="Spender">
                    <GammaAddress address={deposit.spender} />
                </GammaFact>
            </dl>
            <div className="flex flex-wrap gap-2">
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={controls.busy || !canMint}
                    onClick={onMint}
                >
                    Top up
                </Button>
                {actions.map(key => (
                    <Button
                        type="button"
                        key={key}
                        size="sm"
                        variant="outline"
                        disabled={controls.busy}
                        aria-expanded={action === key}
                        onClick={() => setAction(action === key ? null : key)}
                    >
                        {GAMMA_ACTION_LABELS[key]}
                    </Button>
                ))}
            </div>
            {action && (
                <GammaDepositAction
                    key={action}
                    action={action}
                    deposit={deposit}
                    controls={controls}
                />
            )}
        </Card>
    );
}

function GammaDepositAction({
    action,
    deposit,
    controls,
}: {
    action: DepositAction;
    deposit: GammaDeposit;
    controls: GammaControls;
}) {
    const [address, setAddress] = useState('');
    const [amount, setAmount] = useState('');
    const [cap, setCap] = useState('');

    const pending = controls.isPending({
        kind: action,
        netuid: deposit.netuid,
        hotkey: deposit.hotkey,
    });

    function buildIntent(): GammaIntent {
        const slot = { hotkey: deposit.hotkey, netuid: deposit.netuid };
        switch (action) {
            case 'setCap':
                return { ...slot, kind: action, cap: parseGammaCap(cap, amount) };
            case 'setSpender':
                return { ...slot, kind: action, spender: address };
            case 'move':
                return {
                    ...slot,
                    kind: action,
                    destinationHotkey: address,
                    amount: gammaPositiveAmount(amount),
                };
            case 'close':
                return { ...slot, kind: action };
        }
    }

    return (
        <form
            className="grid gap-3 border-t pt-4"
            onSubmit={event => {
                event.preventDefault();
                controls.review(buildIntent);
            }}
        >
            <h4 className="text-sm font-medium">{GAMMA_ACTION_LABELS[action]}</h4>
            <fieldset className="grid min-w-0 gap-4" disabled={controls.busy}>
                {action === 'close' && (
                    <p className="text-muted-foreground text-sm">
                        Close an empty deposit to free its hotkey slot. Closing returns no TAO or
                        alpha.
                    </p>
                )}
                {action === 'setCap' && (
                    <GammaCapFields
                        choice={cap}
                        onChoice={setCap}
                        amount={amount}
                        onAmount={setAmount}
                        disabled={controls.busy}
                    />
                )}
                {action === 'setSpender' && (
                    <GammaInput
                        label="New spender"
                        value={address}
                        onChange={event => setAddress(event.target.value)}
                        required
                        hint="This account will be able to deduct Gamma once the change is finalized."
                    />
                )}
                {action === 'move' && (
                    <>
                        <GammaInput
                            label="Destination hotkey"
                            value={address}
                            onChange={event => setAddress(event.target.value)}
                            required
                            hint="Use another hotkey for the same coldkey on this subnet."
                        />
                        <GammaInput
                            label="Move up to (Gamma)"
                            value={amount}
                            onChange={event => setAmount(event.target.value)}
                            inputMode="decimal"
                            required
                        />
                    </>
                )}
            </fieldset>
            <div>
                <Button
                    type="submit"
                    disabled={
                        controls.busy ||
                        pending ||
                        !controls.canReview ||
                        (action === 'setCap' && !cap) ||
                        (action === 'close' && BigInt(deposit.balance) !== BigInt(0))
                    }
                >
                    Review{' '}
                    {action === 'setCap'
                        ? 'cap'
                        : action === 'setSpender'
                          ? 'spender'
                          : action === 'move'
                            ? 'Move'
                            : 'Close'}
                </Button>
                {pending && (
                    <p className="text-muted-foreground mt-2 text-sm">
                        Check the pending action in Saved transactions.
                    </p>
                )}
            </div>
        </form>
    );
}
