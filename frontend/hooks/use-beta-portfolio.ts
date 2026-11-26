'use client';

import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useChainNetworkId, useIsMainnet } from '@/hooks/use-is-mainnet';
import { getBetaPortfolio } from '@/lib/subtensor-utils';
import { fetchBasketPositions } from '@/lib/tao-api-service';

const RAO_PER_TAO = 1_000_000_000;

export const betaPortfolioQueryKey = (coldkey: string | undefined | null, network: string | null) =>
    ['beta-portfolio', network ?? 'unknown', coldkey ?? ''] as const;
export const basketPositionsQueryKey = (coldkey: string | undefined | null) =>
    ['basket-positions', coldkey ?? ''] as const;

/** One basket position as the UI shows it, from either source. */
export interface BasketPositionView {
    hotkey: string;
    /** Owed shares in raw storage units. */
    beta: bigint;
    /**
     * Shares in β (chain display units / 1e9, so β × displayPrice is TAO);
     * null when the snapshot has no pricing yet.
     */
    displayBeta: number | null;
    /** Index-spliced display price, τ per β; null when unknown. */
    displayPrice: number | null;
    /** Realizable TAO a claim would pay, in rao. */
    valueRao: bigint;
    /** Spot-marked value in rao (equals valueRao for snapshot rows). */
    spotValueRao: bigint;
    provisional: boolean;
}

export type BetaPortfolioSource = 'live' | 'snapshot';

/**
 * A coldkey's beta-basket positions, shared by the portfolio page (section and
 * Total Value tile) and the basket detail sidebar.
 *
 * Primary source is the chain (`BetaBasketRuntimeApi_get_beta_portfolio`). When
 * the node cannot answer (not connected, older runtime, RPC failure) the hourly
 * `serving.basket_positions` snapshot from the API is used instead, so every
 * consumer sees the same numbers — Total Value never silently drops the basket
 * value that the section shows.
 *
 * `positions` is `undefined` while either source is still loading, `null` when
 * both are unavailable, otherwise the (possibly empty) list.
 */
export function useBetaPortfolio(coldkey: string | undefined | null) {
    const { api, isConnected } = useSubtensorApi();
    const liveEnabled = !!api && isConnected && !!coldkey;
    // Keyed by the connected network: after an RPC switch the previous chain's
    // positions must not be served from cache until staleTime expires.
    const network = useChainNetworkId();

    const live = useQuery({
        queryKey: betaPortfolioQueryKey(coldkey, network),
        queryFn: () => getBetaPortfolio(api!, coldkey!),
        enabled: liveEnabled,
        refetchInterval: 60_000,
        staleTime: 30_000,
    });
    // `null` = the node answered that it cannot serve the call; disabled = no
    // node; an error = the call threw (RPC failure), which must also fall back
    // rather than leave every consumer loading forever.
    const liveUnavailable = !liveEnabled || live.data === null || live.isError;

    // The hourly snapshot is mainnet data (the API indexes mainnet only). Once
    // the connected node is known to be another network it must never stand
    // in — a hotkey that exists on both chains would show mainnet β here.
    // Unknown (no node yet) keeps the fallback: that is the mainnet case.
    const isMainnet = useIsMainnet();
    const snapshotAllowed = isMainnet !== false;

    const snapshot = useQuery({
        queryKey: basketPositionsQueryKey(coldkey),
        queryFn: () => fetchBasketPositions(coldkey!),
        enabled: !!coldkey && liveUnavailable && snapshotAllowed,
        staleTime: 300_000,
    });

    const result = useMemo(() => {
        let positions: BasketPositionView[] | null | undefined;
        let source: BetaPortfolioSource | null = null;
        let asOf: string | null = null;
        if (live.data) {
            positions = live.data;
            source = 'live';
        } else if (snapshotAllowed && snapshot.data) {
            // Keep showing the snapshot while the live call is still pending
            // (e.g. the node just connected): the snapshot query is disabled
            // then but its cached rows stay valid, and dropping them would
            // bounce every consumer back to a skeleton until the node answers.
            positions = snapshot.data.map(p => ({
                hotkey: p.hotkey,
                beta: BigInt(p.shares),
                // API display units are rao-scaled like the chain's; β = 1e9 units.
                displayBeta: p.display_beta === null ? null : p.display_beta / RAO_PER_TAO,
                displayPrice: p.display_price,
                valueRao: BigInt(Math.round(p.value_tao * RAO_PER_TAO)),
                spotValueRao: BigInt(Math.round(p.value_tao * RAO_PER_TAO)),
                provisional: false,
            }));
            source = 'snapshot';
            asOf = snapshot.data[0]?.timestamp ?? null;
        } else if (
            liveUnavailable &&
            (!snapshotAllowed || snapshot.isError || (!coldkey && !snapshot.isLoading))
        ) {
            positions = null;
        } else {
            positions = undefined;
        }

        let valueRao = BigInt(0);
        let spotRao = BigInt(0);
        for (const p of positions ?? []) {
            valueRao += p.valueRao;
            spotRao += p.spotValueRao;
        }
        return {
            positions,
            source,
            asOf,
            totalValueTao: Number(valueRao) / RAO_PER_TAO,
            totalSpotValueTao: Number(spotRao) / RAO_PER_TAO,
        };
    }, [
        live.data,
        liveUnavailable,
        snapshotAllowed,
        snapshot.data,
        snapshot.isError,
        snapshot.isLoading,
        coldkey,
    ]);

    const refetch = useCallback(() => {
        if (liveEnabled) void live.refetch();
        if (liveUnavailable && snapshotAllowed) void snapshot.refetch();
    }, [liveEnabled, liveUnavailable, snapshotAllowed, live, snapshot]);

    return {
        ...result,
        isLoading: !!coldkey && result.positions === undefined,
        isUnavailable: result.positions === null,
        refetch,
    };
}
