'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ValidatorLogo } from '@/components/ui/validator-logo';
import { AddressDisplay } from '@/components/ui/address-display';
import { FiChevronDown, FiChevronUp, FiLoader, FiPackage } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { ClaimRootDialog } from '@/components/portfolio/ClaimRootDialog';
import { StakeIntoBasketDialog } from '@/components/portfolio/StakeIntoBasketDialog';
import { usePortfolioSelection } from '@/context/portfolio-context';
import { useWallet } from '@/context/wallet-context';
import { useBetaPortfolio } from '@/hooks/use-beta-portfolio';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { fetchBaskets } from '@/lib/tao-api-service';
import { getChainValidatorBaskets } from '@/lib/subtensor-utils';
import { chainFundToListItem } from '@/lib/basket-chain';
import { DataError } from '@/lib/data-error';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useChainNetworkId, useIsMainnet } from '@/hooks/use-is-mainnet';
import { BASKET_BUY_ENABLED } from '@/lib/constants';
import {
    formatCompact,
    formatPrice,
    formatTao,
    shortHotkey,
    formatBeta,
} from '@/lib/basket-format';
import { cn } from '@/lib/utils';
import type { BasketListItem } from '@/types';

const RAO_PER_TAO = 1_000_000_000;
const HIDDEN_VALUE = '*****';

/**
 * Basket shares (β) the viewed coldkey holds across validator baskets, with
 * their redemption value — the basket counterpart of the subnet positions
 * table. Buy / Sell act only when the viewed coldkey is the connected wallet.
 */
export function BasketSharesSection() {
    const { coldkey, hideValues } = usePortfolioSelection();
    const { selectedAccount } = useWallet();
    const { data: taoMetrics } = useTaoMetricsQuery();
    const {
        positions,
        source,
        isLoading,
        isUnavailable,
        totalValueTao,
        totalSpotValueTao,
        refetch,
    } = useBetaPortfolio(coldkey);
    const [expanded, setExpanded] = useState(false);
    const [buyHotkey, setBuyHotkey] = useState<string | null>(null);
    const [redeemHotkey, setRedeemHotkey] = useState<string | null>(null);

    const canAct = !!selectedAccount && selectedAccount.address === coldkey;

    // Names and share supply: from the API list on mainnet (best effort; the
    // chain has no identities), from the connected node off mainnet — the same
    // source split as /baskets, so a hotkey that exists on both networks is
    // never sized against the other network's supply.
    const { api, isConnected } = useSubtensorApi();
    const isMainnet = useIsMainnet();
    const useChainBaskets = isMainnet === false;
    // Chain reads are keyed by the connected node's genesis hash: after an RPC
    // switch (testnet → local node) the previous network's funds must not be
    // served from cache — a Buy on such a hotkey burns the fee on
    // HotKeyAccountNotExists.
    const network = useChainNetworkId();
    const { data: baskets } = useQuery<BasketListItem[]>({
        queryKey: useChainBaskets ? ['baskets', 'chain', network ?? 'unknown'] : ['baskets', 'api'],
        queryFn: async () => {
            if (!useChainBaskets) return fetchBaskets();
            const chainBaskets = api && (await getChainValidatorBaskets(api));
            if (!chainBaskets) {
                throw new DataError('Chain basket read failed', { kind: 'rpc', source: 'baskets' });
            }
            return chainBaskets.map(chainFundToListItem);
        },
        staleTime: 300_000,
        enabled: !!positions?.length && (!useChainBaskets || (!!api && isConnected)),
    });
    const basketByHotkey = useMemo(
        () => new Map((baskets ?? []).map(b => [b.hotkey, b])),
        [baskets]
    );

    const price = taoMetrics?.price ?? 0;
    const fmtTao = (value: number, digits = 4) =>
        hideValues ? HIDDEN_VALUE : formatTao(value, digits);
    const fmtUsd = (value: number) =>
        hideValues || !price
            ? hideValues
                ? HIDDEN_VALUE
                : '—'
            : `$${(value * price).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

    // Nothing to show for coldkeys without any basket position (or no node).
    if (!coldkey || (!isLoading && (isUnavailable || !positions?.length))) {
        return null;
    }

    return (
        <div className="rounded-lg border">
            <div
                role="button"
                tabIndex={0}
                onClick={() => setExpanded(e => !e)}
                onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setExpanded(v => !v);
                    }
                }}
                className="flex cursor-pointer items-center justify-between p-3"
            >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="flex items-center gap-1.5 text-sm font-semibold">
                        <FiPackage className="h-4 w-4" />
                        Basket shares
                        <span onClick={e => e.stopPropagation()}>
                            <ClickableInfoTooltip
                                iconSize={12}
                                content={
                                    <div className="text-xs">
                                        Shares (β) of validator beta baskets: root dividends accrue
                                        here as shares, and direct buy-ins add more. Sell value is
                                        what claiming pays now, as TAO staked on root with that
                                        validator. Included in Total Value.
                                    </div>
                                }
                            />
                        </span>
                    </span>
                    {isLoading ? (
                        <FiLoader className="h-3.5 w-3.5 animate-spin text-zinc-500" />
                    ) : (
                        <>
                            <span className="text-xs text-zinc-400">
                                Sell value:{' '}
                                <span className="font-mono text-zinc-200">
                                    {fmtTao(totalValueTao)}
                                </span>{' '}
                                <span className="text-zinc-500">{fmtUsd(totalValueTao)}</span>
                            </span>
                            <span className="text-xs text-zinc-500">
                                {positions?.length} basket{positions?.length === 1 ? '' : 's'}
                                {source === 'snapshot' && ' · hourly snapshot'}
                            </span>
                        </>
                    )}
                </div>
                {expanded ? (
                    <FiChevronUp className="h-4 w-4 shrink-0 text-zinc-400" />
                ) : (
                    <FiChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
                )}
            </div>

            {expanded && positions && positions.length > 0 && (
                <div className="overflow-x-auto border-t">
                    <Table noScrollWrapper>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="py-1.5 font-bold">Basket</TableHead>
                                <TableHead className="py-1.5 text-right font-bold">
                                    Shares
                                </TableHead>
                                <TableHead className="py-1.5 text-right font-bold">Price</TableHead>
                                <TableHead className="py-1.5 text-right font-bold">
                                    Sell value
                                </TableHead>
                                <TableHead className="py-1.5 text-right font-bold">
                                    Spot value
                                </TableHead>
                                <TableHead className="py-1.5 text-right font-bold">
                                    Share of fund
                                </TableHead>
                                <TableHead className="py-1.5 text-right font-bold" />
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {positions.map(p => {
                                const basket = basketByHotkey.get(p.hotkey);
                                const valueTao = Number(p.valueRao) / RAO_PER_TAO;
                                const spotTao = Number(p.spotValueRao) / RAO_PER_TAO;
                                // Raw units on both sides: the position's owed
                                // shares over the fund's raw supply, available
                                // from the API and the chain alike (display
                                // units only exist with API pricing).
                                const shareOfFund =
                                    basket && basket.shares > 0
                                        ? (Number(p.beta) / basket.shares) * 100
                                        : null;
                                return (
                                    <TableRow key={p.hotkey}>
                                        <TableCell className="max-w-64">
                                            <Link
                                                href={`/baskets/${p.hotkey}`}
                                                className="flex items-center gap-2 hover:text-blue-400"
                                            >
                                                <ValidatorLogo
                                                    hotkey={p.hotkey}
                                                    logoUrl={basket?.logo_url}
                                                    size={16}
                                                />
                                                <span className="truncate font-medium">
                                                    {basket?.name || (
                                                        <AddressDisplay
                                                            address={p.hotkey}
                                                            href={null}
                                                            avatar={false}
                                                            head={8}
                                                            tail={6}
                                                        />
                                                    )}
                                                </span>
                                                {p.provisional && (
                                                    <span
                                                        className="rounded border border-amber-500/40 px-1 text-[10px] text-amber-400"
                                                        title="No frozen pricing baseline yet"
                                                    >
                                                        new
                                                    </span>
                                                )}
                                            </Link>
                                        </TableCell>
                                        <TableCell className="text-right font-mono">
                                            {hideValues
                                                ? HIDDEN_VALUE
                                                : p.displayBeta !== null
                                                  ? formatBeta(p.displayBeta)
                                                  : `${formatCompact(Number(p.beta), 2)} raw`}
                                        </TableCell>
                                        <TableCell className="text-right font-mono">
                                            {p.displayPrice !== null
                                                ? `${formatPrice(p.displayPrice)} τ`
                                                : '—'}
                                        </TableCell>
                                        <TableCell className="text-right font-mono">
                                            {fmtTao(valueTao)}
                                            <span className="ml-1 text-xs text-zinc-500">
                                                {fmtUsd(valueTao)}
                                            </span>
                                        </TableCell>
                                        <TableCell className="text-right font-mono text-zinc-400">
                                            {fmtTao(spotTao)}
                                        </TableCell>
                                        <TableCell className="text-right font-mono text-zinc-400">
                                            {hideValues
                                                ? HIDDEN_VALUE
                                                : shareOfFund === null
                                                  ? '—'
                                                  : `${shareOfFund.toFixed(shareOfFund < 0.01 ? 4 : 2)}%`}
                                        </TableCell>
                                        <TableCell className="text-right">
                                            <div className="flex justify-end gap-1.5">
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    className="h-6 px-2 text-[11px]"
                                                    disabled={!canAct || !BASKET_BUY_ENABLED}
                                                    title={
                                                        canAct
                                                            ? undefined
                                                            : 'Connect this wallet to act'
                                                    }
                                                    onClick={() => setBuyHotkey(p.hotkey)}
                                                >
                                                    Buy
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    className="h-6 px-2 text-[11px]"
                                                    disabled={!canAct}
                                                    title={
                                                        canAct
                                                            ? undefined
                                                            : 'Connect this wallet to act'
                                                    }
                                                    onClick={() => setRedeemHotkey(p.hotkey)}
                                                >
                                                    Sell
                                                </Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                            <TableRow className="font-bold">
                                <TableCell className="text-zinc-400">Total</TableCell>
                                <TableCell />
                                <TableCell />
                                <TableCell className="text-right font-mono">
                                    {fmtTao(totalValueTao)}
                                    <span className={cn('ml-1 text-xs font-normal text-zinc-500')}>
                                        {fmtUsd(totalValueTao)}
                                    </span>
                                </TableCell>
                                <TableCell className="text-right font-mono text-zinc-400">
                                    {fmtTao(totalSpotValueTao)}
                                </TableCell>
                                <TableCell />
                                <TableCell />
                            </TableRow>
                        </TableBody>
                    </Table>
                </div>
            )}

            <StakeIntoBasketDialog
                isOpen={buyHotkey !== null}
                onClose={() => {
                    setBuyHotkey(null);
                    refetch();
                }}
                initialHotkey={buyHotkey ?? undefined}
            />
            <ClaimRootDialog
                isOpen={redeemHotkey !== null}
                onClose={() => {
                    setRedeemHotkey(null);
                    refetch();
                }}
                hotkey={redeemHotkey ?? undefined}
                fallbackPosition={(() => {
                    const p = positions?.find(x => x.hotkey === redeemHotkey);
                    return p ? { shares: p.beta, payoutRao: p.valueRao } : undefined;
                })()}
            />
        </div>
    );
}
