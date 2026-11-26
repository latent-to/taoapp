import type { BasketDetailResponse, BasketFund, BasketListItem, BasketTopHolding } from '@/types';

/**
 * Chain-only rows (non-mainnet) in the API's shapes. The API indexes mainnet
 * only, so off mainnet the list and detail pages read the connected node
 * instead; everything the API derives over time (pricing, performance,
 * activity, holders) is null / absent there.
 */
export function chainFundToListItem(fund: BasketFund): BasketListItem {
    return {
        ...fund,
        logo_url: '',
        num_subnets: fund.chain_holdings
            ? fund.chain_holdings.filter(h => h.netuid !== 0).length
            : fund.num_holdings,
        realizable_nav_tao: fund.realizable_nav_tao ?? null,
        top_holdings: topHoldings(fund),
        holding_netuids: (fund.chain_holdings ?? [])
            .map(h => h.netuid)
            .filter(n => n !== 0)
            .sort((a, b) => a - b),
        num_holders: null,
        top10_pct: null,
        display_price: null,
        spot_price: null,
        stake_price: null,
        display_shares: null,
        provisional: null,
        perf_24h: null,
        perf_7d: null,
        perf_30d: null,
        root_apy: null,
        root_stake: null,
        fund_apy: null,
        cash_pct: cashPct(fund),
    };
}

/** The API's `top_holdings` shape (three largest by value, share of NAV) from the chain holdings. */
function topHoldings(fund: BasketFund): BasketTopHolding[] {
    const holdings = fund.chain_holdings ?? [];
    const nav = fund.nav_tao;
    return [...holdings]
        .sort((a, b) => b.tao_value - a.tao_value)
        .slice(0, 3)
        .map(h => ({ netuid: h.netuid, pct_of_nav: nav > 0 ? (h.tao_value / nav) * 100 : 0 }));
}

function cashPct(fund: BasketFund): number | null {
    const holdings = fund.chain_holdings;
    if (!holdings || fund.nav_tao <= 0) return null;
    const cash = holdings.find(h => h.netuid === 0)?.tao_value ?? 0;
    return (cash / fund.nav_tao) * 100;
}

export function chainFundToDetail(fund: BasketFund): BasketDetailResponse {
    const nav = fund.nav_tao;
    return {
        fund: chainFundToListItem(fund),
        pricing: null,
        holdings: (fund.chain_holdings ?? []).map(h => ({
            netuid: h.netuid,
            alpha: h.alpha,
            tao_value: h.tao_value,
            realizable_tao: h.realizable_tao,
            pct_of_nav: nav > 0 ? (h.tao_value / nav) * 100 : 0,
            alpha_apy: null,
        })),
        alpha_yield_weighted: null,
        index: null,
    };
}
