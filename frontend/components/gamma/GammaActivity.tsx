'use client';

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FINNEY_GENESIS_HASH } from '@/lib/constants';
import { ExtrinsicLink } from '@/components/ui/extrinsic-link';
import {
    GAMMA_QUERY_KEY,
    gammaHistoryQuery,
    type GammaHistoryEvent,
    type GammaReadAt,
} from '@/lib/gamma-client';
import type { GammaIntent } from '@/lib/gamma-operations';
import type { GammaControls } from './GammaWorkspace';
import {
    GammaReceiptView,
    indexedGammaReceipt,
    gammaReceiptNeedsRecovery,
} from './gamma-receipt-view';
import { GammaAddress, GammaReadError, gammaCapLabel, gammaQuantity } from './gamma-ui';

const EVENT_LABELS: Record<GammaHistoryEvent['event_name'], string> = {
    GammaMinted: 'Minted Gamma',
    GammaMoved: 'Moved Gamma',
    GammaDepositClosed: 'Closed deposit',
    GammaDepositSpenderSet: 'Changed spender',
    GammaDepositDailySpendCapSet: 'Changed spending cap',
    GammaSpent: 'Spent Gamma',
    GammaEmissionMinted: 'Gamma emission credit',
};

const SUBNET_ADMIN_KINDS = new Set<GammaIntent['kind']>([
    'setEnabled',
    'publishService',
    'updateService',
    'removeService',
]);

/**
 * Owner history has no Subnet Admin events, so these receipts never match an
 * indexed row. Once nothing is left to recover (succeeded, skipped, failed or
 * expired), /gamma leaves them to the Subnet Admin page; unresolved ones stay
 * visible so they can still be checked.
 */
export function finishedSubnetAdminReceipt(receipt: GammaControls['receipts'][number]) {
    return SUBNET_ADMIN_KINDS.has(receipt.intent.kind) && !gammaReceiptNeedsRecovery(receipt);
}

export function GammaSavedTransactions({
    controls,
    exclude,
}: {
    controls: GammaControls;
    exclude?: (receipt: GammaControls['receipts'][number]) => boolean;
}) {
    const receipts = controls.receipts.filter(
        receipt => receipt.operationId !== controls.activeReceiptId && !exclude?.(receipt)
    );
    if (receipts.length === 0) return null;
    return (
        <Card className="grid gap-3 p-4">
            <h3 className="font-semibold">Saved transactions</h3>
            <ul className="grid divide-y">
                {receipts.map(receipt => (
                    <li key={receipt.operationId} className="py-3 first:pt-0 last:pb-0">
                        <GammaReceiptView
                            receipt={receipt}
                            retry={() => controls.checkStatus(receipt)}
                            checking={controls.checking === receipt.operationId}
                            disabled={controls.busy || controls.checking !== null}
                        />
                    </li>
                ))}
            </ul>
        </Card>
    );
}

type HistoryPage = { cursor: string; blockHash: string } | null;

export function GammaActivity({ at, controls }: { at: GammaReadAt; controls: GammaControls }) {
    const client = useQueryClient();
    const { account: owner } = controls;
    const history = useInfiniteQuery({
        queryKey: [GAMMA_QUERY_KEY, at.genesisHash, 'activity', owner],
        enabled: owner !== null,
        initialPageParam: null as HistoryPage,
        queryFn: ({ pageParam }) => {
            if (!owner) throw new Error('Connect the coldkey that owns your deposits.');
            return client.fetchQuery({
                ...gammaHistoryQuery(
                    { ...at, blockHash: pageParam?.blockHash },
                    { owner, cursor: pageParam?.cursor }
                ),
                // The infinite query applies the shared retry policy.
                retry: false,
                staleTime: 0,
            });
        },
        // A continuation is read at the snapshot of the page before it. A refetch
        // (Refresh, error retry, window focus) does not reuse the saved params:
        // it reloads the first page at the current head and derives each later
        // page from the page just fetched, so the list never mixes snapshots.
        getNextPageParam: last =>
            last.next_cursor
                ? { cursor: last.next_cursor, blockHash: last.snapshot.block_hash }
                : undefined,
    });
    if (!owner)
        return (
            <p className="text-muted-foreground text-sm">Connect a wallet to see Gamma activity.</p>
        );
    const pages = history.data?.pages;
    const first = pages?.[0];
    const events = pages?.flatMap(page => page.events) ?? [];
    const observed = first?.coverage.observed_through;
    const hasCoverage = observed !== null && observed !== undefined;
    // observed_through is the index high-water mark, not proof that every
    // earlier block was indexed. It only says whether the newest blocks may be
    // missing, so the empty state claims no indexed activity, nothing more.
    const caughtUp = hasCoverage && first && observed >= first.snapshot.block_number;
    return (
        <div className="grid gap-4">
            <GammaSavedTransactions
                controls={controls}
                exclude={receipt =>
                    finishedSubnetAdminReceipt(receipt) ||
                    indexedGammaReceipt(receipt, at.genesisHash, events)
                }
            />
            <Card className="grid gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">Indexed activity</h3>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={history.isFetching}
                        onClick={() => void history.refetch()}
                    >
                        Refresh activity
                    </Button>
                </div>
                {history.isPending && (
                    <p role="status" className="text-sm">
                        Loading indexed activity…
                    </p>
                )}
                {history.isError && (
                    <GammaReadError
                        error={history.error}
                        label="Indexed activity"
                        retry={() => void history.refetch()}
                    />
                )}
                {first && (
                    <p className="text-muted-foreground text-sm">
                        {hasCoverage
                            ? `Index observed through block ${observed}. Finalized block ${first.snapshot.block_number}.`
                            : 'The index has no confirmed coverage yet.'}
                        {!caughtUp && ' Recent activity may still be missing.'}
                    </p>
                )}
                {!history.isError && caughtUp && events.length === 0 && (
                    <p className="text-muted-foreground text-sm">
                        No indexed Gamma activity for this coldkey.
                    </p>
                )}
                {events.length > 0 && (
                    <ul className="divide-y">
                        {events.map(event => (
                            <li
                                key={`${at.genesisHash}:${event.block}:${event.event_idx}`}
                                className="grid min-w-0 gap-1 py-2 text-sm"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-1">
                                    <span className="font-medium">
                                        {EVENT_LABELS[event.event_name]} · SN{event.netuid}
                                    </span>
                                    {'gamma_amount' in event && (
                                        <span className="font-mono">
                                            {gammaQuantity(event.gamma_amount)}
                                        </span>
                                    )}
                                </div>
                                <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
                                    <span>Deposit</span>
                                    <GammaAddress address={event.hotkey} />
                                    {at.genesisHash === FINNEY_GENESIS_HASH ? (
                                        <ExtrinsicLink
                                            block={event.block}
                                            extrinsicIdx={event.extrinsic_idx}
                                            className="text-primary underline"
                                        />
                                    ) : (
                                        <span className="font-mono">
                                            {event.block}-
                                            {String(event.extrinsic_idx).padStart(4, '0')}
                                        </span>
                                    )}
                                    <time dateTime={event.timestamp}>
                                        {new Date(event.timestamp).toLocaleString()}
                                    </time>
                                </div>
                                {event.event_name === 'GammaMoved' && (
                                    <div className="flex flex-wrap items-center gap-1 text-xs">
                                        Destination{' '}
                                        <GammaAddress address={event.destination_hotkey} />
                                    </div>
                                )}
                                {event.event_name === 'GammaDepositSpenderSet' && (
                                    <div className="flex flex-wrap items-center gap-1 text-xs">
                                        New spender <GammaAddress address={event.spender} />
                                    </div>
                                )}
                                {event.event_name === 'GammaDepositDailySpendCapSet' && (
                                    <p className="text-xs">
                                        New cap {gammaCapLabel(event.daily_spend_cap)}
                                    </p>
                                )}
                                {event.event_name === 'GammaEmissionMinted' && (
                                    <p className="text-xs">Emission from SN{event.source_netuid}</p>
                                )}
                                {event.event_name === 'GammaSpent' && (
                                    <p className="text-xs break-all">
                                        Reference{' '}
                                        <span className="font-mono">{event.reference}</span>
                                    </p>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
                {history.hasNextPage && (
                    <div>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={history.isFetching}
                            onClick={() => void history.fetchNextPage()}
                        >
                            {history.isFetchingNextPage
                                ? 'Loading activity…'
                                : 'Load more activity'}
                        </Button>
                    </div>
                )}
            </Card>
        </div>
    );
}

export function GammaUnresolvedTransactions({ controls }: { controls: GammaControls }) {
    return (
        <GammaSavedTransactions
            controls={controls}
            exclude={receipt =>
                !gammaReceiptNeedsRecovery(receipt) && receipt.status !== 'announced'
            }
        />
    );
}
