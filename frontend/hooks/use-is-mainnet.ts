import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { FINNEY_GENESIS_HASH } from '@/lib/constants';

/**
 * Whether the connected node is Bittensor mainnet, by genesis hash.
 *
 * `null` until a node is connected. Callers that choose between the API
 * (mainnet-only data) and the chain should treat `null` as mainnet: the API
 * is the default and SSR source, and a configured RPC endpoint alone says
 * nothing about which network it points at.
 */
export function useIsMainnet(): boolean | null {
    const network = useChainNetworkId();
    return network === null ? null : network === FINNEY_GENESIS_HASH;
}

/**
 * The connected node's genesis hash, or `null` until a node is connected.
 * Use it in query keys for anything read from the chain so that cached data
 * from one network is never served after an RPC switch to another.
 */
export function useChainNetworkId(): string | null {
    const { api, isConnected } = useSubtensorApi();
    if (!api || !isConnected) return null;
    try {
        return api.genesisHash.toHex();
    } catch {
        return null;
    }
}
