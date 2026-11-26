/**
 * Which AMM leg a stake *move* actually charges.
 *
 * Same-subnet moves never go through the AMM (alpha is reassigned to another
 * validator), so there is no pool fee. Only a change of netuid swaps through
 * the pool, and the chain drops one of the two legs so that swap is fee'd once:
 * root → subnet charges the destination stake in TAO; any other origin charges
 * the source unstake in that subnet's alpha (including a move that lands on
 * root as TAO).
 *
 * `get_stake_fee` prices `destination.or(origin)` and treats the amount as TAO.
 * Passing both legs therefore quotes a move into root (netuid 0) at 0 — root has
 * no dynamic pool — and quotes other crosses at the destination's rate.
 */
export type CrossStakeFeeLeg =
    | { kind: 'none' }
    | { kind: 'tao'; netuid: number; amount: number }
    | { kind: 'alpha'; netuid: number; amount: number };

export function crossStakeFeeLeg(
    sourceNetuid: number | null,
    destinationNetuid: number | null,
    alphaAmount: number
): CrossStakeFeeLeg {
    if (
        sourceNetuid == null ||
        destinationNetuid == null ||
        sourceNetuid < 0 ||
        destinationNetuid < 0 ||
        !Number.isFinite(alphaAmount) ||
        alphaAmount <= 0
    ) {
        return { kind: 'none' };
    }
    if (sourceNetuid === destinationNetuid) return { kind: 'none' };
    // Root stake is 1:1 with TAO, so the alpha amount is the TAO staked on the destination.
    if (sourceNetuid === 0) {
        return { kind: 'tao', netuid: destinationNetuid, amount: alphaAmount };
    }
    return { kind: 'alpha', netuid: sourceNetuid, amount: alphaAmount };
}

/**
 * Row total for Bittensor fees. The tooltip stays the breakdown.
 * A TAO stake fee (buy, or root → subnet) sums with the network fee into one TAO figure.
 * An alpha stake fee (sell, or subnet → subnet/root) cannot be added to the TAO network
 * fee, so both amounts are shown.
 */
export function formatBittensorFeeTotal({
    stakeTao,
    stakeAlpha,
    networkTao,
    alphaSymbol,
}: {
    stakeTao: number;
    stakeAlpha: number;
    networkTao: number;
    alphaSymbol: string;
}): string {
    const symbol = alphaSymbol || 'α';
    const tao =
        (Number.isFinite(stakeTao) ? stakeTao : 0) + (Number.isFinite(networkTao) ? networkTao : 0);
    if (Number.isFinite(stakeAlpha) && stakeAlpha > 0) {
        // toFixed(6) rounds anything under 0.0000005 down to 0.
        const alphaText =
            stakeAlpha < 5e-7 ? `<0.000001 ${symbol}` : `${stakeAlpha.toFixed(6)} ${symbol}`;
        if (tao > 0) return `${alphaText} + ${tao.toFixed(6)} TAO`;
        return alphaText;
    }
    return `${tao.toFixed(6)} TAO`;
}
