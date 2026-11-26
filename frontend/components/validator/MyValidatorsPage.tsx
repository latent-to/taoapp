'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import Identicon from '@polkadot/react-identicon';
import { FiExternalLink, FiPlusCircle, FiShare2, FiUsers } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { CopyButton } from '@/components/CopyButton';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { useWallet } from '@/context/wallet-context';
import { useSubnetContext } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import {
    getCurrentBlockNumber,
    getNeuronsForHotkeysStrict,
    getOwnedHotkeys,
    getTotalHotkeyAlphaMapping,
} from '@/lib/subtensor-utils';
import { formatAddress } from '@/lib/wallet-utils';
import { cn } from '@/lib/utils';
import { RegisterHotkeyDialog } from '@/components/validator/RegisterHotkeyDialog';
import { SetChildkeysDialog } from '@/components/validator/SetChildkeysDialog';

interface RegistrationRow {
    netuid: number;
    uid: number;
    stake: number | null;
    vtrust: number;
    /** Alpha accrued per epoch (raw emission / 1e9). */
    emission: number;
    lastUpdate: number;
    validatorPermit: boolean;
}

interface HotkeyDetails {
    rowsByHotkey: Map<string, RegistrationRow[]>;
    /** null when the header read failed — the block only drives display. */
    currentBlock: number | null;
}

type DialogState = { type: 'register' | 'childkeys'; hotkey: string } | null;

export function MyValidatorsPage() {
    const { selectedAccount, openModal } = useWallet();
    const { api, isConnected } = useSubtensorApi();
    const { subnetScreenerItems } = useSubnetContext();
    const coldkey = selectedAccount?.address ?? null;

    const [dialog, setDialog] = useState<DialogState>(null);

    // A dialog targets a hotkey of the coldkey it was opened for. Close it on
    // a wallet switch: otherwise the dialogs reset their form to the new
    // account (formAccountRef) and re-enable submit for a hotkey the new
    // coldkey does not own. The dialogs are also keyed by coldkey below, so
    // the switch REMOUNTS them: a dialog mid-submission skips its reset, and
    // without the remount a later open would reuse that in-flight state.
    useEffect(() => {
        setDialog(null);
    }, [coldkey]);

    const hotkeysQuery = useQuery({
        queryKey: ['owned-hotkeys', coldkey],
        queryFn: () => getOwnedHotkeys(api!, coldkey!),
        enabled: !!api && isConnected && !!coldkey,
        staleTime: 60_000,
    });
    const hotkeys = hotkeysQuery.data;

    const detailsQuery = useQuery({
        queryKey: ['my-validators-details', coldkey, hotkeys],
        queryFn: async (): Promise<HotkeyDetails> => {
            // Strict fetch: a failed subnet read fails the whole query (and
            // keeps the action buttons disabled) instead of rendering a real
            // registration as "not registered".
            const [neurons, currentBlock, stakeMappings] = await Promise.all([
                getNeuronsForHotkeysStrict(api!, hotkeys!),
                // Best-effort: the block only colors "last update". A header
                // failure must not fail the query (and disable the actions)
                // when the registration reads succeeded.
                getCurrentBlockNumber(api!).catch((): null => null),
                Promise.all(
                    hotkeys!.map(async hotkey => {
                        try {
                            return [hotkey, await getTotalHotkeyAlphaMapping(api!, hotkey)] as [
                                string,
                                [number, number][],
                            ];
                        } catch {
                            // Stake is a nice-to-have column; a failed read
                            // renders as "-" rather than failing the page.
                            return [hotkey, null] as [string, null];
                        }
                    })
                ),
            ]);

            const stakeByRowKey = new Map<string, number>();
            for (const [hotkey, mapping] of stakeMappings) {
                for (const [netuid, alpha] of mapping ?? []) {
                    stakeByRowKey.set(`${netuid}:${hotkey}`, alpha);
                }
            }

            const rowsByHotkey = new Map<string, RegistrationRow[]>(
                hotkeys!.map(hotkey => [hotkey, []])
            );
            for (const neuron of neurons) {
                const netuid = Number(neuron.netuid);
                const row: RegistrationRow = {
                    netuid,
                    uid: Number(neuron.uid),
                    stake: stakeByRowKey.get(`${netuid}:${neuron.hotkey}`) ?? null,
                    vtrust: Number(neuron.validatorTrust) / 65535,
                    emission: Number(neuron.emission) / 1e9,
                    lastUpdate: Number(neuron.lastUpdate),
                    validatorPermit: !!neuron.validatorPermit,
                };
                rowsByHotkey.get(neuron.hotkey)?.push(row);
            }
            for (const rows of rowsByHotkey.values()) {
                rows.sort((a, b) => a.netuid - b.netuid);
            }
            return { rowsByHotkey, currentBlock };
        },
        enabled: !!api && isConnected && !!coldkey && !!hotkeys && hotkeys.length > 0,
        staleTime: 60_000,
    });

    const registeredNetuidsByHotkey = useMemo(() => {
        const map = new Map<string, number[]>();
        if (detailsQuery.data) {
            for (const [hotkey, rows] of detailsQuery.data.rowsByHotkey) {
                map.set(
                    hotkey,
                    rows.map(row => row.netuid)
                );
            }
        }
        return map;
    }, [detailsQuery.data]);

    const getSubnetName = (netuid: number) =>
        subnetScreenerItems.find(s => s.netuid === netuid)?.subnet_name || `Subnet ${netuid}`;

    if (!selectedAccount) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4 py-16">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6 text-center">
                    <FiUsers className="text-muted-foreground mx-auto h-12 w-12" />
                    <h3 className="mt-2 text-sm font-semibold">Connect your wallet</h3>
                    <p className="text-muted-foreground mt-1 text-sm">
                        Connect a wallet to see the hotkeys owned by your coldkey, their status on
                        each subnet, and to register or set child hotkeys.
                    </p>
                    <Button className="mt-4" onClick={openModal}>
                        Connect Wallet
                    </Button>
                </div>
            </div>
        );
    }

    if (hotkeysQuery.isLoading || (!isConnected && !hotkeysQuery.data)) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading your hotkeys..." size="lg" />
            </div>
        );
    }

    // Full-page error only when there is nothing to show. A failed
    // background refetch (e.g. refetchOnWindowFocus after a wallet popup)
    // with cached hotkeys renders an inline banner instead — replacing the
    // view would unmount an open write dialog mid-flow.
    if (hotkeysQuery.isError && !hotkeys) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4 py-16">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6 text-center">
                    <h3 className="text-sm font-semibold">Could not load your hotkeys</h3>
                    <p className="text-muted-foreground mt-1 text-sm">
                        {(hotkeysQuery.error as Error)?.message || 'Chain read failed.'}
                    </p>
                    <Button
                        className="mt-4"
                        variant="outline"
                        onClick={() => hotkeysQuery.refetch()}
                    >
                        Retry
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-xl font-semibold">My Validators</h1>
                    <p className="text-muted-foreground text-sm">
                        Hotkeys owned by{' '}
                        <span className="font-mono">{formatAddress(selectedAccount.address)}</span>{' '}
                        and their status on each subnet.
                    </p>
                </div>
            </div>

            {hotkeysQuery.isError && hotkeys && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-yellow-500/20 bg-yellow-500/10 px-3 py-2 text-xs text-yellow-500 sm:text-sm">
                    <span>Could not refresh your hotkeys — showing the last loaded list.</span>
                    <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => hotkeysQuery.refetch()}
                    >
                        Retry
                    </button>
                </div>
            )}

            {hotkeys && hotkeys.length === 0 && (
                <div className="bg-background/50 rounded-lg border border-gray-800 p-6 text-center">
                    <h3 className="text-sm font-semibold">No hotkeys found</h3>
                    <p className="text-muted-foreground mt-1 text-sm">
                        This coldkey does not own any hotkeys on chain. Hotkeys are created in your
                        wallet and become visible here once they are associated with your coldkey
                        (e.g. after a first registration or delegation action).
                    </p>
                </div>
            )}

            {hotkeys?.map(hotkey => {
                const rows = detailsQuery.data?.rowsByHotkey.get(hotkey);
                const currentBlock = detailsQuery.data?.currentBlock;
                return (
                    <section
                        key={hotkey}
                        className="bg-background/50 rounded-lg border border-gray-800"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 px-4 py-3">
                            <div className="flex min-w-0 items-center gap-2">
                                <Identicon value={hotkey} size={24} theme="polkadot" />
                                <span className="truncate font-mono text-sm">{hotkey}</span>
                                <CopyButton value={hotkey} />
                                <Link
                                    href={`/validator/${hotkey}`}
                                    className="text-primary inline-flex items-center gap-1 text-xs hover:underline"
                                >
                                    Details <FiExternalLink size={12} />
                                </Link>
                            </div>
                            <div className="flex items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setDialog({ type: 'register', hotkey })}
                                    // The dialog excludes already-registered
                                    // subnets, so it needs the loaded rows —
                                    // without them a user could burn TAO on a
                                    // registration doomed to fail.
                                    disabled={!rows}
                                >
                                    <FiPlusCircle className="mr-1.5" size={14} />
                                    Register on subnet
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setDialog({ type: 'childkeys', hotkey })}
                                    // The dialog offers only subnets the hotkey is
                                    // registered on, so it needs the loaded rows.
                                    disabled={!rows}
                                >
                                    <FiShare2 className="mr-1.5" size={14} />
                                    Set childkeys
                                </Button>
                            </div>
                        </div>

                        {detailsQuery.isLoading && (
                            <div className="text-muted-foreground px-4 py-6 text-sm">
                                Loading registrations…
                            </div>
                        )}
                        {detailsQuery.isError && (
                            <div className="px-4 py-6 text-sm">
                                <span className="text-destructive">
                                    Could not load registrations.
                                </span>{' '}
                                <button
                                    type="button"
                                    className="text-primary hover:underline"
                                    onClick={() => detailsQuery.refetch()}
                                >
                                    Retry
                                </button>
                            </div>
                        )}
                        {rows && rows.length === 0 && (
                            <div className="text-muted-foreground px-4 py-6 text-sm">
                                Not registered on any subnet.
                            </div>
                        )}
                        {rows && rows.length > 0 && (
                            <div className="overflow-x-auto">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Subnet</TableHead>
                                            <TableHead className="text-right">UID</TableHead>
                                            <TableHead className="text-right">Stake (α)</TableHead>
                                            <TableHead className="text-right">vTrust</TableHead>
                                            <TableHead className="text-right">
                                                Emission (α/epoch)
                                            </TableHead>
                                            <TableHead className="text-right">
                                                Last update
                                            </TableHead>
                                            <TableHead className="text-right">Permit</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {rows.map(row => {
                                            // Clamped: currentBlock and neurons are
                                            // fetched in parallel, so a block produced
                                            // mid-fetch can make lastUpdate newer.
                                            const blocksAgo =
                                                currentBlock != null
                                                    ? Math.max(0, currentBlock - row.lastUpdate)
                                                    : null;
                                            return (
                                                <TableRow key={`${row.netuid}:${hotkey}`}>
                                                    <TableCell>
                                                        <Link
                                                            href={`/subnets/${row.netuid}`}
                                                            className="flex items-center gap-2 hover:underline"
                                                        >
                                                            <SubnetLogo netuid={row.netuid} />
                                                            <span>
                                                                {row.netuid}{' '}
                                                                {getSubnetName(row.netuid)}
                                                            </span>
                                                        </Link>
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        {row.uid}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        {row.stake !== null
                                                            ? decimalFormatter(row.stake, 2)
                                                            : '-'}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        {decimalFormatter(row.vtrust, 4)}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        {decimalFormatter(row.emission, 4)}
                                                    </TableCell>
                                                    <TableCell
                                                        className={cn(
                                                            'text-right',
                                                            blocksAgo !== null && blocksAgo > 1000
                                                                ? 'text-red-500'
                                                                : blocksAgo !== null &&
                                                                    blocksAgo > 500
                                                                  ? 'text-yellow-500'
                                                                  : undefined
                                                        )}
                                                    >
                                                        {blocksAgo !== null
                                                            ? `${blocksAgo} blocks ago`
                                                            : '-'}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        {row.validatorPermit ? (
                                                            <span className="text-emerald-500">
                                                                Yes
                                                            </span>
                                                        ) : (
                                                            <span className="text-muted-foreground">
                                                                No
                                                            </span>
                                                        )}
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                    </section>
                );
            })}

            <RegisterHotkeyDialog
                key={`register:${coldkey ?? 'none'}`}
                isOpen={dialog?.type === 'register'}
                onClose={() => setDialog(null)}
                hotkey={dialog?.type === 'register' ? dialog.hotkey : ''}
                registeredNetuids={
                    dialog ? (registeredNetuidsByHotkey.get(dialog.hotkey) ?? []) : []
                }
            />
            <SetChildkeysDialog
                key={`childkeys:${coldkey ?? 'none'}`}
                isOpen={dialog?.type === 'childkeys'}
                onClose={() => setDialog(null)}
                hotkey={dialog?.type === 'childkeys' ? dialog.hotkey : ''}
                registeredNetuids={
                    dialog ? (registeredNetuidsByHotkey.get(dialog.hotkey) ?? []) : []
                }
            />
        </div>
    );
}
