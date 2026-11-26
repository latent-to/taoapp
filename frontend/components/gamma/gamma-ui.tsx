'use client';

import { useEffect, useId, type ReactNode } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { AddressDisplay } from '@/components/ui/address-display';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, type InputProps } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { useChainNetworkId } from '@/hooks/use-is-mainnet';
import { FINNEY_GENESIS_HASH } from '@/lib/constants';
import { dataErrorMessage, logDataError } from '@/lib/data-error';
import {
    formatGammaUnits,
    gammaNetuidSchema,
    normalizeGammaAddress,
    parseGammaUnits,
    requireGammaU64,
} from '@/lib/gamma-amounts';
import { gammaServicesQuery, type GammaDeposit, type GammaReadAt } from '@/lib/gamma-client';
import type { GammaCapChoice, GammaIntent } from '@/lib/gamma-operations';

export const GAMMA_ACTION_LABELS = {
    mint: 'Mint Gamma',
    setCap: 'Set spending cap',
    setSpender: 'Change spender',
    move: 'Move Gamma',
    close: 'Close deposit',
    spend: 'Spend Gamma',
    setEnabled: 'Change subnet Gamma setting',
    publishService: 'Publish service',
    updateService: 'Update service',
    removeService: 'Remove service',
} satisfies Record<GammaIntent['kind'], string>;

const BITTENSOR_TESTNET_GENESIS =
    '0x8f9cf856bf558a14440e75569c9e58594757048d7b3a84b5d25f6bd978263105';

export function useGammaNetwork() {
    const genesisHash = useChainNetworkId()?.toLowerCase() ?? null;
    const services = useQuery(
        genesisHash
            ? gammaServicesQuery({ genesisHash })
            : {
                  queryKey: ['gamma', 'disconnected'],
                  queryFn: skipToken,
              }
    );
    const network =
        genesisHash === FINNEY_GENESIS_HASH
            ? 'Bittensor mainnet'
            : genesisHash === BITTENSOR_TESTNET_GENESIS
              ? 'Bittensor testnet'
              : genesisHash
                ? `${services.data?.snapshot.network ?? 'Connected network'} (non-mainnet)`
                : null;
    return { at: genesisHash ? { genesisHash } : null, network, services };
}

export function GammaNetworkBadge({ at, network }: { at: GammaReadAt; network: string }) {
    return (
        <Badge variant="outline" title={at.genesisHash}>
            {network}
        </Badge>
    );
}

export function GammaReadError({
    error,
    label,
    retry,
}: {
    error: Error;
    label: string;
    retry: () => void;
}) {
    useEffect(() => logDataError(error, label), [error, label]);
    return (
        <div
            role="alert"
            className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm"
        >
            <p>
                {label} unavailable. {dataErrorMessage(error, label)}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={retry}>
                Refresh
            </Button>
        </div>
    );
}

export function GammaInput({
    label,
    hint,
    ...props
}: InputProps & { label: string; hint?: string }) {
    const id = useId();
    return (
        <div className="grid min-w-0 gap-2">
            <Label htmlFor={id}>{label}</Label>
            <Input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
            {hint && (
                <p id={`${id}-hint`} className="text-muted-foreground text-xs">
                    {hint}
                </p>
            )}
        </div>
    );
}

export function GammaChoice({
    label,
    value,
    onChange,
    items,
    disabled,
    placeholder = 'Choose an option',
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    items: readonly { value: string; label: string }[];
    disabled?: boolean;
    placeholder?: string;
}) {
    const id = useId();
    return (
        <div className="grid min-w-0 gap-2">
            <Label htmlFor={id}>{label}</Label>
            <Select value={value} onValueChange={onChange} disabled={disabled}>
                <SelectTrigger id={id} className="w-full">
                    <SelectValue placeholder={placeholder} />
                </SelectTrigger>
                <SelectContent>
                    {items.map(item => (
                        <SelectItem key={item.value} value={item.value}>
                            {item.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}

export function GammaFact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-muted-foreground text-xs">{label}</dt>
            <dd className="text-sm break-all">{children}</dd>
        </div>
    );
}

export function GammaAddress({ address, full = false }: { address: string; full?: boolean }) {
    return (
        <AddressDisplay
            address={address}
            tag="none"
            href={null}
            avatar={false}
            copy
            head={full ? 64 : 8}
            textClassName="min-w-0 break-all"
        />
    );
}

export function gammaQuantity(value: bigint | string, unit = 'Gamma') {
    return `${formatGammaUnits(BigInt(value))} ${unit}`;
}

export function gammaCapLabel(cap: string | bigint | null) {
    if (cap === null) return 'Uncapped';
    if (BigInt(cap) === BigInt(0)) return 'Paused (0 Gamma)';
    return gammaQuantity(cap);
}

export function GammaDepositTermsView({
    spender,
    cap,
    full = false,
}: {
    spender: string;
    cap: string | bigint | null;
    full?: boolean;
}) {
    return (
        <>
            <GammaFact label="Spender">
                <GammaAddress address={spender} full={full} />
            </GammaFact>
            <GammaFact label="Spending cap">{gammaCapLabel(cap)}</GammaFact>
        </>
    );
}

export function GammaDepositBalances({ deposit }: { deposit: GammaDeposit }) {
    return (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <GammaFact label="Deposit balance">{gammaQuantity(deposit.balance)}</GammaFact>
            <GammaFact label="Spendable now">{gammaQuantity(deposit.spendable)}</GammaFact>
            <GammaFact label="Spending cap">{gammaCapLabel(deposit.daily_spend_cap)}</GammaFact>
        </dl>
    );
}

export function gammaInputAddress(value: string): string | null {
    try {
        return normalizeGammaAddress(value);
    } catch {
        return null;
    }
}

export function gammaInputNetuid(value: string): number | null {
    if (!/^\d{1,5}$/.test(value.trim())) return null;
    const netuid = gammaNetuidSchema.safeParse(Number(value));
    return netuid.success ? netuid.data : null;
}

export function gammaPositiveAmount(value: string) {
    return requireGammaU64(parseGammaUnits(value), BigInt(1));
}

export function parseGammaCap(choice: string, amount: string): GammaCapChoice {
    if (choice === 'finite') return { kind: choice, amount: gammaPositiveAmount(amount) };
    if (choice === 'uncapped' || choice === 'paused') return { kind: choice };
    throw new Error('Choose a spending cap.');
}

const CAP_OPTIONS = [
    { value: 'finite', label: 'Finite cap' },
    { value: 'uncapped', label: 'Uncapped' },
    { value: 'paused', label: 'Paused' },
];

export function GammaCapFields({
    choice,
    onChoice,
    amount,
    onAmount,
    disabled,
}: {
    choice: string;
    onChoice: (value: string) => void;
    amount: string;
    onAmount: (value: string) => void;
    disabled?: boolean;
}) {
    return (
        <div className="grid gap-3">
            <GammaChoice
                label="Spending cap"
                value={choice}
                onChange={onChoice}
                items={CAP_OPTIONS}
                disabled={disabled}
            />
            {choice === 'finite' && (
                <GammaInput
                    label="Cap in Gamma"
                    inputMode="decimal"
                    value={amount}
                    onChange={event => onAmount(event.target.value)}
                    disabled={disabled}
                    required
                />
            )}
            <p className="text-muted-foreground text-xs">
                {choice === 'uncapped'
                    ? 'The spender can use the full deposit balance.'
                    : choice === 'paused'
                      ? 'The spender cannot spend Gamma while the cap is zero.'
                      : 'A finite cap refills gradually over 7,200 blocks. It does not reset at midnight.'}
            </p>
        </div>
    );
}
