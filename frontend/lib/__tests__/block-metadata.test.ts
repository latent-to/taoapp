import { describe, expect, it } from 'vitest';
import { blockMetadata } from '@/lib/block-metadata';

const HASH = `0x${'ab'.repeat(32)}`;

describe('blockMetadata', () => {
    it('titles a block by number and makes /blocks/{n} its canonical URL', () => {
        const metadata = blockMetadata('6451399');
        expect(metadata.title).toBe('Block 6451399');
        expect(metadata.alternates).toEqual({ canonical: '/blocks/6451399' });
        expect(metadata.description).toMatch(/^Block 6451399 on Bittensor/);
        expect(metadata.robots).toBeUndefined();
    });

    it('points the Extrinsics tab, the default tab, at the block URL', () => {
        const metadata = blockMetadata('6451399', 'extrinsics');
        expect(metadata.title).toBe('Block 6451399 Extrinsics');
        expect(metadata.alternates).toEqual({ canonical: '/blocks/6451399' });
    });

    it('gives the Events tab its own canonical URL and copy', () => {
        const metadata = blockMetadata('6451399', 'events');
        expect(metadata.title).toBe('Block 6451399 Events');
        expect(metadata.alternates).toEqual({ canonical: '/blocks/6451399/events' });
        expect(metadata.description).toMatch(/System events/);
    });

    it('accepts a block hash and shortens it in the title', () => {
        const metadata = blockMetadata(HASH.toUpperCase().replace('0X', '0x'));
        expect(metadata.title).toBe('Block 0xabababab...');
        expect(metadata.alternates).toEqual({ canonical: `/blocks/${HASH}` });
    });

    it('hides a block that cannot exist from crawlers', () => {
        for (const param of ['abc', '-1', '0x1234', '1e5']) {
            const metadata = blockMetadata(param);
            expect(metadata.title).toBe('Block Not Found');
            expect(metadata.robots).toEqual({ index: false, follow: false });
            expect(metadata.alternates).toBeUndefined();
        }
    });
});
