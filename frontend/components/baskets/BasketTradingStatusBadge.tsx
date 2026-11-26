'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useChainNetworkId } from '@/hooks/use-is-mainnet';
import { getBasketTradingStatus } from '@/lib/subtensor-utils';
import { formatTao } from '@/lib/basket-format';

const RAO_PER_TAO = 1_000_000_000;

interface BasketTradingStatusBadgeProps {
    hotkey: string;
}

/**
 * Whether the validator can rebalance this basket with `swap_basket` (spec
 * 464+): the network-wide gate, a per-fund governance freeze, and the
 * turnover budget left this block. Read live from the chain; renders nothing
 * until the node answers, and nothing at all on nodes without the runtime API.
 */
export function BasketTradingStatusBadge({ hotkey }: BasketTradingStatusBadgeProps) {
    const { api, isConnected } = useSubtensorApi();
    const network = useChainNetworkId();
    const { data: status } = useQuery({
        queryKey: ['basket-trading-status', network ?? 'unknown', hotkey],
        queryFn: () => (api ? getBasketTradingStatus(api, hotkey) : null),
        enabled: !!api && isConnected && !!hotkey,
        staleTime: 60_000,
        refetchInterval: 120_000,
    });

    // The network-wide gate is the same for every basket, so it carries no
    // per-basket information; only a governance freeze of this fund is worth
    // a badge.
    if (!status || !status.frozen) return null;

    const availableTao = Number(status.taoAvailableRao) / RAO_PER_TAO;
    const budgetTao = Number(status.budgetRao) / RAO_PER_TAO;

    let label: string;
    let tone: string;
    let title: string;
    if (status.frozen) {
        label = 'trading frozen';
        tone = 'border-red-500/40 text-red-400';
        title = "Governance froze this basket's trading; the validator cannot rebalance it.";
    } else if (!status.enabled) {
        label = 'trading off';
        tone = 'border-gray-600/60 text-gray-400';
        title =
            'Validator-directed rebalancing (swap_basket) is not enabled on this network yet; ' +
            'composition only changes through deposits and redemptions.';
    } else {
        label = 'trading on';
        tone = 'border-emerald-500/40 text-emerald-400';
        title =
            `The validator can rebalance this basket. Turnover budget: ${formatTao(availableTao)} ` +
            `of ${formatTao(budgetTao)} τ available now; an empty budget refills over ` +
            `${status.refillBlocks.toLocaleString()} blocks.`;
    }

    return (
        <span
            className={cn('rounded border px-1.5 py-0.5 text-[10px]', tone)}
            title={title}
            data-testid="basket-trading-status"
        >
            {label}
        </span>
    );
}
