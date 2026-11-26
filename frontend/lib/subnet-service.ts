'use server';

import { SubnetScreenerItem } from '@/types';
import { fetchSubnetScreener } from '@/lib/tao-api-service';

/**
 * Get all subnet screener items, cached by fetchSubnetScreener().
 * Server components only. Client refreshes use fetchSubnetScreenerClient.
 */
export async function getSubnetScreenerItems(): Promise<SubnetScreenerItem[]> {
    return await fetchSubnetScreener();
}

/**
 * Get subnet information by ID using cached subnet screener items
 */
export async function getSubnetById(netuid: number): Promise<SubnetScreenerItem | undefined> {
    const subnets = await getSubnetScreenerItems();
    return subnets.find(subnet => subnet.netuid === netuid);
}
