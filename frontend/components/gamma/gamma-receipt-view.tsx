'use client';

import Link from 'next/link';
import type { DispatchError } from '@polkadot/types/interfaces';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ExtrinsicLink } from '@/components/ui/extrinsic-link';
import { FINNEY_GENESIS_HASH } from '@/lib/constants';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { gammaU64Schema, normalizeGammaAddress } from '@/lib/gamma-amounts';
import type { GammaHistoryEvent } from '@/lib/gamma-client';
import type { GammaReceipt } from '@/lib/gamma-receipts';
import { GAMMA_ACTION_LABELS, gammaQuantity } from './gamma-ui';

const STATUS_LABELS: Record<GammaReceipt['status'], string> = {
    prepared: 'Awaiting signature',
    pending: 'Pending finalization',
    unknown: 'Outcome unknown',
    announced: 'Proxy announcement finalized',
    succeeded: 'Finalized',
    skipped: 'Spend skipped',
    failed: 'Failed on-chain',
    expired: 'Expired without inclusion',
};

const SKIPPED_REASONS: Readonly<Record<string, string>> = {
    GammaDepositDoesNotExist: 'The deposit no longer exists.',
    NotGammaDepositSpender: 'This account was no longer the named spender.',
    AmountTooLow: 'The spend amount was below the chain minimum.',
    InsufficientGammaBalance: 'The deposit balance was below the spend amount.',
    GammaDepositDailySpendCapExceeded: 'The spending allowance was below the spend amount.',
};

const EVENT_NAMES = {
    mint: 'GammaMinted',
    move: 'GammaMoved',
    close: 'GammaDepositClosed',
    setSpender: 'GammaDepositSpenderSet',
    setCap: 'GammaDepositDailySpendCapSet',
    spend: 'GammaSpent',
    setEnabled: 'SubnetGammaEnabledSet',
    publishService: 'ServiceSet',
    updateService: 'ServiceSet',
    removeService: 'ServiceRemoved',
} satisfies Record<GammaReceipt['intent']['kind'], string>;

export function gammaReceiptNeedsRecovery(receipt: GammaReceipt) {
    return (
        receipt.stages.length > 0 && ['pending', 'unknown', 'announced'].includes(receipt.status)
    );
}

function eventAmount(value: string | null | undefined, unit?: string) {
    return gammaU64Schema.safeParse(value).success && value != null
        ? gammaQuantity(value, unit)
        : null;
}

function receiptLocation(receipt: GammaReceipt) {
    return (
        receipt.stages.find(row => row.stage === 'execution') ??
        receipt.stages.find(row => row.stage === 'mevInner') ??
        receipt.stages.find(row => row.stage === 'transaction') ??
        receipt.stages.find(row => row.stage === 'announcement')
    );
}

function gammaResultText(receipt: GammaReceipt) {
    if (receipt.status !== 'succeeded') return null;
    const fields = receipt.events.find(
        event => event.method === EVENT_NAMES[receipt.intent.kind]
    )?.fields;
    if (!fields) return null;
    switch (receipt.intent.kind) {
        case 'mint': {
            const gamma = eventAmount(fields.gamma);
            const debit =
                receipt.intent.source === 'tao'
                    ? eventAmount(fields.tao, 'TAO')
                    : eventAmount(fields.alpha, 'alpha');
            return gamma && debit ? `${gamma} minted. ${debit} used.` : null;
        }
        case 'move': {
            const amount = eventAmount(fields.amount);
            const closed = receipt.events.some(
                event =>
                    event.method === 'GammaDepositClosed' &&
                    event.fields.netuid === String(receipt.intent.netuid) &&
                    eventAddressMatches(event.fields.hotkey, fields.originhotkey)
            );
            return amount ? `${amount} moved.${closed ? ' The source deposit closed.' : ''}` : null;
        }
        case 'spend': {
            const amount = eventAmount(fields.amount);
            return amount ? `${amount} spent.` : null;
        }
        case 'close':
            return 'Empty deposit closed.';
        case 'setCap':
            return 'Spending cap updated.';
        case 'setSpender':
            return 'Spender updated.';
        case 'setEnabled':
            return fields.enabled === 'true'
                ? 'Gamma enabled on the subnet.'
                : 'Gamma disabled on the subnet.';
        case 'removeService':
            return 'Service removed.';
        case 'updateService':
            return 'Service updated.';
        case 'publishService':
            return 'Service published.';
    }
}

function eventAddressMatches(a: string | null | undefined, b: string | null | undefined) {
    if (!a || !b) return false;
    try {
        return normalizeGammaAddress(a) === normalizeGammaAddress(b);
    } catch {
        return false;
    }
}

export function indexedGammaReceipt(
    receipt: GammaReceipt,
    genesisHash: string,
    events: readonly GammaHistoryEvent[]
) {
    if (receipt.status !== 'succeeded' || receipt.execution.genesisHash !== genesisHash)
        return false;
    const location = receiptLocation(receipt);
    const intent = receipt.intent;
    if (!location?.blockNumber || location.extrinsicIndex === undefined || !('hotkey' in intent))
        return false;
    return events.some(
        event =>
            String(event.block) === location.blockNumber &&
            event.extrinsic_idx === location.extrinsicIndex &&
            event.event_name === EVENT_NAMES[intent.kind] &&
            event.netuid === intent.netuid &&
            event.hotkey === intent.hotkey &&
            event.coldkey === receipt.expectedOwner &&
            (intent.kind !== 'move' ||
                (event.event_name === 'GammaMoved' &&
                    event.destination_hotkey === intent.destinationHotkey)) &&
            (intent.kind !== 'spend' ||
                (event.event_name === 'GammaSpent' && event.reference === intent.reference))
    );
}

export function GammaReceiptView({
    receipt,
    retry,
    checking,
    disabled,
}: {
    receipt: GammaReceipt;
    retry: () => void;
    checking?: boolean;
    disabled?: boolean;
}) {
    const location = receiptLocation(receipt);
    const detail = gammaResultText(receipt);
    const { api } = useSubtensorApi();
    const reason = receipt.events.find(event => event.method === 'GammaSpendSkipped')?.fields
        .reason;
    let skippedReason: string | null = null;
    if (
        receipt.status === 'skipped' &&
        reason &&
        api?.runtimeVersion?.specVersion.toNumber() === receipt.runtime.specVersion
    ) {
        try {
            const decoded = api.createType<DispatchError>('DispatchError', JSON.parse(reason));
            if (decoded.isModule) {
                const meta = api.registry.findMetaError(decoded.asModule);
                skippedReason = SKIPPED_REASONS[meta.name] ?? meta.docs.join(' ');
            }
        } catch {
            // The persisted chain reason may come from a different runtime.
        }
    }
    return (
        <div className="grid min-w-0 gap-2 text-sm">
            <div role="status" className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{GAMMA_ACTION_LABELS[receipt.intent.kind]}</span>
                <Badge variant="outline">{STATUS_LABELS[receipt.status]}</Badge>
            </div>
            {detail && <p>{detail}</p>}
            {receipt.status === 'skipped' && (
                <>
                    <p>No Gamma was spent.</p>
                    {skippedReason ? (
                        <p>{skippedReason}</p>
                    ) : (
                        <p className="text-muted-foreground">
                            The chain rejected this spend. Check the deposit and its available
                            allowance.
                        </p>
                    )}
                </>
            )}
            {receipt.status === 'unknown' && receipt.announcementState === 'missing' && (
                <p className="text-muted-foreground">
                    The original announcement is no longer present on the finalized chain. It may
                    have been removed, rejected or executed elsewhere; its outcome is unknown. This
                    action remains blocked to avoid a duplicate transaction. Check status again for
                    updated evidence.
                </p>
            )}
            {receipt.status === 'announced' && (
                <p className="text-muted-foreground">
                    Open{' '}
                    <Link href="/wallet" className="text-primary underline">
                        Wallet → Proxies
                    </Link>{' '}
                    and execute the announcement after the delay.
                </p>
            )}
            {receipt.intent.kind === 'spend' && (
                <p className="text-muted-foreground text-xs break-all">
                    Reference <span className="font-mono">{receipt.intent.reference}</span>
                </p>
            )}
            {location?.blockNumber && (
                <p className="text-muted-foreground text-xs">
                    Block{' '}
                    {receipt.execution.genesisHash === FINNEY_GENESIS_HASH ? (
                        <ExtrinsicLink
                            block={location.blockNumber}
                            extrinsicIdx={location.extrinsicIndex}
                            className="text-primary underline"
                        />
                    ) : (
                        <span className="font-mono">
                            {location.blockNumber}-
                            {String(location.extrinsicIndex).padStart(4, '0')}
                        </span>
                    )}
                </p>
            )}
            {gammaReceiptNeedsRecovery(receipt) && (
                <div>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={retry}
                        disabled={checking || disabled}
                    >
                        {checking ? 'Checking status…' : 'Check status'}
                    </Button>
                </div>
            )}
        </div>
    );
}
