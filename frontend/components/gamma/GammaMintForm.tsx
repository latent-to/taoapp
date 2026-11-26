'use client';

import { useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DEFAULT_GAMMA_SLIPPAGE_BPS } from '@/lib/gamma-amounts';
import { gammaDepositQuery, type GammaDeposit, type GammaReadAt } from '@/lib/gamma-client';
import type { GammaMintIntent } from '@/lib/gamma-operations';
import type { GammaControls } from './GammaWorkspace';
import {
    GammaAddress,
    GammaCapFields,
    GammaChoice,
    GammaDepositTermsView,
    GammaFact,
    GammaInput,
    GammaReadError,
    gammaInputAddress,
    gammaInputNetuid,
    gammaPositiveAmount,
    parseGammaCap,
} from './gamma-ui';

export type GammaMintSelection = {
    netuid?: number;
    suggestedSpender?: string;
    deposit?: GammaDeposit;
};

export function GammaMintForm({
    at,
    controls,
    selection,
    enabledSubnets,
    close,
    mintAvailable,
}: {
    at: GammaReadAt;
    controls: GammaControls;
    selection: GammaMintSelection;
    enabledSubnets: readonly { value: string; label: string }[];
    close: () => void;
    mintAvailable: boolean;
}) {
    const [netuid, setNetuid] = useState(selection.netuid?.toString() ?? '');
    const [addressChoice, setAddressChoice] = useState('self');
    const [address, setAddress] = useState('');
    const [source, setSource] = useState('tao');
    const [stakeHotkey, setStakeHotkey] = useState('');
    const [amount, setAmount] = useState('');
    const [slippage, setSlippage] = useState(String(DEFAULT_GAMMA_SLIPPAGE_BPS));
    const [spender, setSpender] = useState(selection.suggestedSpender ?? '');
    const [cap, setCap] = useState('');
    const [capAmount, setCapAmount] = useState('');
    const id = gammaInputNetuid(netuid);
    const hotkey =
        selection.deposit?.hotkey ??
        (addressChoice === 'self' ? controls.account : gammaInputAddress(address));
    const slot = useQuery(
        id !== null && hotkey && controls.account
            ? gammaDepositQuery(at, id, hotkey)
            : { queryKey: ['gamma', 'mint-slot-disabled'], queryFn: skipToken }
    );
    const deposit = slot.data?.deposit;
    const differentOwner = deposit != null && deposit.coldkey !== controls.account;
    const disabled = controls.busy;
    const isExisting = slot.isSuccess && deposit != null;
    const pending =
        id !== null && hotkey !== null && controls.isPending({ kind: 'mint', netuid: id, hotkey });

    function buildIntent(): GammaMintIntent {
        if (id === null || hotkey === null || !slot.isSuccess || differentOwner)
            throw new Error('Choose a subnet and a deposit you own.');
        const slippageBps = /^\d{1,4}$/.test(slippage) ? Number(slippage) : -1;
        if (slippageBps < 0 || slippageBps > 9999)
            throw new Error('Enter slippage from 0 to 9,999 basis points.');
        const terms = deposit
            ? {
                  kind: 'existing' as const,
                  spender: deposit.spender,
                  dailySpendCap:
                      deposit.daily_spend_cap === null ? null : BigInt(deposit.daily_spend_cap),
              }
            : {
                  kind: 'new' as const,
                  spender,
                  cap: parseGammaCap(cap, capAmount),
              };
        const base = {
            kind: 'mint' as const,
            netuid: id,
            hotkey,
            amount: gammaPositiveAmount(amount),
            slippageBps,
            terms,
        };
        return source === 'stake'
            ? { ...base, source, sourceStakeHotkey: stakeHotkey }
            : { ...base, source: 'tao' };
    }

    return (
        <Card className="grid gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold">
                    {selection.deposit ? 'Top up deposit' : 'Mint Gamma'}
                </h2>
                <Button type="button" variant="ghost" size="sm" onClick={close} disabled={disabled}>
                    Cancel
                </Button>
            </div>
            <form
                className="grid gap-4"
                onSubmit={event => {
                    event.preventDefault();
                    controls.review(buildIntent);
                }}
            >
                <fieldset disabled={disabled} className="grid min-w-0 gap-4">
                    {selection.netuid === undefined ? (
                        <GammaChoice
                            label="Subnet"
                            value={netuid}
                            onChange={value => {
                                setNetuid(value);
                                if (value === '0') setSource('tao');
                            }}
                            items={enabledSubnets}
                            disabled={disabled}
                            placeholder="Choose a Gamma-enabled subnet"
                        />
                    ) : (
                        <dl>
                            <GammaFact label="Subnet">SN{selection.netuid}</GammaFact>
                        </dl>
                    )}
                    {selection.deposit ? (
                        <dl>
                            <GammaFact label="Deposit hotkey">
                                <GammaAddress address={selection.deposit.hotkey} />
                            </GammaFact>
                        </dl>
                    ) : (
                        <>
                            <GammaChoice
                                label="Deposit address (hotkey)"
                                value={addressChoice}
                                onChange={setAddressChoice}
                                disabled={disabled}
                                items={[
                                    { value: 'self', label: 'Use my wallet address' },
                                    { value: 'other', label: 'Use another public hotkey' },
                                ]}
                            />
                            {addressChoice === 'self' ? (
                                <p className="text-muted-foreground text-sm">
                                    Your coldkey owns the deposit and doubles as its hotkey. You do
                                    not need another key.
                                </p>
                            ) : (
                                <GammaInput
                                    label="Public deposit hotkey"
                                    value={address}
                                    onChange={event => setAddress(event.target.value)}
                                    required
                                    hint="Use a separate public hotkey for an agent. Your coldkey still owns the deposit."
                                />
                            )}
                        </>
                    )}
                    {controls.account && (
                        <dl>
                            <GammaFact label="Deposit owner (coldkey)">
                                <GammaAddress address={controls.account} />
                            </GammaFact>
                        </dl>
                    )}
                    {addressChoice === 'other' && address && !hotkey && (
                        <p role="status" className="text-muted-foreground text-sm">
                            Enter a valid public account address.
                        </p>
                    )}
                    {id !== null && hotkey && controls.account && slot.isPending && (
                        <p role="status" className="text-sm">
                            Checking the deposit…
                        </p>
                    )}
                    {slot.isError && (
                        <GammaReadError
                            error={slot.error}
                            label="Deposit lookup"
                            retry={() => void slot.refetch()}
                        />
                    )}
                    {differentOwner && (
                        <p role="alert" className="text-destructive text-sm">
                            This deposit belongs to another coldkey. Choose a different hotkey.
                        </p>
                    )}
                    {slot.isSuccess && !differentOwner && (
                        <>
                            <div className="grid gap-4 sm:grid-cols-2">
                                <GammaChoice
                                    label="Funding source"
                                    value={source}
                                    onChange={setSource}
                                    disabled={disabled}
                                    items={[
                                        { value: 'tao', label: 'Wallet TAO' },
                                        { value: 'stake', label: 'Existing alpha stake' },
                                    ].filter(item => item.value !== 'stake' || id !== 0)}
                                />
                                <GammaInput
                                    label={
                                        source === 'stake'
                                            ? 'Maximum alpha to use'
                                            : 'Maximum TAO to use'
                                    }
                                    value={amount}
                                    onChange={event => setAmount(event.target.value)}
                                    inputMode="decimal"
                                    required
                                />
                            </div>
                            {source === 'stake' && (
                                <GammaInput
                                    label="Source stake hotkey"
                                    value={stakeHotkey}
                                    onChange={event => setStakeHotkey(event.target.value)}
                                    required
                                    hint="Enter the validator hotkey holding your alpha stake on this subnet."
                                />
                            )}
                            <GammaInput
                                label="Slippage (basis points)"
                                value={slippage}
                                onChange={event => setSlippage(event.target.value)}
                                inputMode="numeric"
                                required
                                hint="50 basis points is 0.5%. This sets the minimum Gamma you’ll accept."
                            />
                            {isExisting ? (
                                <>
                                    <dl className="grid gap-3 sm:grid-cols-2">
                                        <GammaDepositTermsView
                                            spender={deposit.spender}
                                            cap={deposit.daily_spend_cap}
                                        />
                                    </dl>
                                    <p className="text-muted-foreground text-sm">
                                        A top-up keeps your current spender and cap. It adds no
                                        spending allowance.
                                    </p>
                                </>
                            ) : (
                                <>
                                    <GammaInput
                                        label="Spender address"
                                        value={spender}
                                        onChange={event => setSpender(event.target.value)}
                                        required
                                        hint={
                                            selection.suggestedSpender
                                                ? 'The listing suggests this address. Confirm who can deduct Gamma from your deposit.'
                                                : 'Choose the account allowed to deduct Gamma from your deposit.'
                                        }
                                    />
                                    <GammaCapFields
                                        choice={cap}
                                        onChoice={setCap}
                                        amount={capAmount}
                                        onAmount={setCapAmount}
                                        disabled={disabled}
                                    />
                                </>
                            )}
                        </>
                    )}
                </fieldset>
                <div>
                    <Button
                        type="submit"
                        disabled={
                            disabled ||
                            pending ||
                            !controls.canReview ||
                            !slot.isSuccess ||
                            differentOwner ||
                            !mintAvailable ||
                            (selection.deposit != null && !isExisting) ||
                            (!isExisting && (!cap || !spender.trim()))
                        }
                    >
                        {isExisting ? 'Review top-up' : 'Review Mint'}
                    </Button>
                    {pending && (
                        <p className="text-muted-foreground mt-2 text-sm">
                            Check the pending Mint in Saved transactions.
                        </p>
                    )}
                    {!mintAvailable && (
                        <p className="text-muted-foreground mt-2 text-sm">
                            Minting is unavailable on this subnet right now.
                        </p>
                    )}
                    {selection.deposit && slot.isSuccess && !isExisting && (
                        <p role="alert" className="text-sm">
                            This deposit no longer exists.
                        </p>
                    )}
                </div>
            </form>
        </Card>
    );
}
