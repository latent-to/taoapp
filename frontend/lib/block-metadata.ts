import type { Metadata } from 'next';
import { parseIntegerParam } from '@/lib/extrinsic-params';
import { notFoundMetadata, pageMetadata } from '@/lib/site-metadata';

const BLOCK_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;

export type BlockTab = 'extrinsics' | 'events';

/**
 * Metadata for the block pages. `/blocks/{n}` is the canonical block URL: `/block/{n}` is
 * its legacy twin (next.config.ts explains why it cannot redirect) and the Extrinsics tab is
 * the default tab of `/blocks/{n}` itself, so both point their canonical there. The Events
 * tab shows different content and is canonical on its own.
 */
export function blockMetadata(param: string, tab?: BlockTab): Metadata {
    const number = parseIntegerParam(param);
    const hash = BLOCK_HASH_PATTERN.test(param) ? param.toLowerCase() : null;
    if (number === null && !hash) return notFoundMetadata('Block Not Found');

    const block = number ?? hash!;
    const label = number !== null ? `Block ${number}` : `Block ${hash!.slice(0, 10)}...`;
    const path = `/blocks/${block}`;

    if (tab === 'events') {
        return pageMetadata({
            title: `${label} Events`,
            description: `System events emitted in Bittensor ${label.toLowerCase()}: the chain's own events outside any extrinsic, with their parameters, on TAOApp.`,
            path: `${path}/events`,
        });
    }
    return pageMetadata({
        title: tab === 'extrinsics' ? `${label} Extrinsics` : label,
        description: `${label} on Bittensor: every extrinsic with its call, signer, status and events, plus the block's timestamp and author, on TAOApp.`,
        path,
    });
}
