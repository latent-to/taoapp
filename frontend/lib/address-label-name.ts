import { fetchAddressLabelsServer } from '@/lib/tao-api-service';

/**
 * The best label of one address (curated, subnet owner, or on-chain identity) for page
 * titles and descriptions. A failed lookup resolves to undefined (the lookup itself already
 * swallows errors), so the page falls back to the bare address.
 *
 * Not wrapped in 'use cache': that keeps one entry in the server's memory for every address a
 * page was ever rendered for, and the cache's size cap does not bound it (each entry is sized
 * by its few bytes of text but holds far more). The API already caches labels for five minutes.
 */
export async function getAddressLabelName(address: string): Promise<string | undefined> {
    const [label] = await fetchAddressLabelsServer([address]);
    return label?.label?.trim() || undefined;
}
