// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { renderExtrinsicImage } from '../extrinsic-og-image';
import type { ExtrinsicPreview } from '../extrinsic-preview';

vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, readFile: vi.fn(actual.readFile) };
});

const nativeFetch = globalThis.fetch;

// Counts the pixels of one exact colour in the 8-bit RGBA, non-interlaced PNG the renderer
// produces; a dependency-free decode of the IHDR/IDAT chunks and the per-line PNG filters.
function countPixels(png: Buffer, [red, green, blue]: [number, number, number]): number {
    const idat: Buffer[] = [];
    let width = 0;
    let height = 0;
    for (let offset = 8; offset < png.length; ) {
        const length = png.readUInt32BE(offset);
        const type = png.toString('ascii', offset + 4, offset + 8);
        const data = png.subarray(offset + 8, offset + 8 + length);
        if (type === 'IHDR') {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            expect([data[8], data[9], data[12]], 'bit depth, colour type, interlace').toEqual([
                8, 6, 0,
            ]);
        }
        if (type === 'IDAT') idat.push(data);
        offset += 12 + length;
    }
    const stride = width * 4;
    const raw = inflateSync(Buffer.concat(idat));
    const pixels = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        const out = pixels.subarray(y * stride, (y + 1) * stride);
        const above = y ? pixels.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
        for (let i = 0; i < stride; i++) {
            const a = i >= 4 ? out[i - 4] : 0;
            const b = above[i];
            const c = i >= 4 ? above[i - 4] : 0;
            const p = a + b - c;
            const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
            const predicted = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][
                filter
            ];
            out[i] = (line[i] + predicted) & 255;
        }
    }
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] === red && pixels[i + 1] === green && pixels[i + 2] === blue) count++;
    return count;
}

// Every identicon sits on a #eee disc, the only neutral light grey in the image (text is
// #eef3ff), so those pixels prove the circles reached the PNG.
const IDENTICON_DISC: [number, number, number] = [238, 238, 238];

describe('transaction Open Graph image', () => {
    beforeEach(() => {
        vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
            if (String(input).startsWith('data:')) return nativeFetch(input, init);
            return Promise.reject(new Error('Images must render without remote fonts'));
        });
    });
    afterEach(() => vi.restoreAllMocks());

    it('still renders when the wordmark asset is missing', async () => {
        vi.mocked(readFile).mockRejectedValueOnce(new Error('ENOENT'));
        const response = await renderExtrinsicImage({
            title: 'Extrinsic 6451399-34',
            description: '',
            call: 'Balances.transfer_keep_alive',
            status: 'Success',
        });
        expect(response.headers.get('content-type')).toBe('image/png');
        const png = Buffer.from(await response.arrayBuffer());
        expect(png.readUInt32BE(16)).toBe(1200);
        expect(png.readUInt32BE(20)).toBe(630);
    });

    it('draws an identicon next to each address', async () => {
        const response = await renderExtrinsicImage({
            title: 'Transfer stake',
            description: '',
            call: 'SubtensorModule.transfer_stake',
            block: '6451399-34',
            signer: '5FLSigC9HGRKVhB9FiEo4Y3koPsNmBmLJbpXg2mp1hXcS59Y',
            hash: `0x${'ab'.repeat(32)}`,
            status: 'Success',
            movements: [
                {
                    label: 'Transfer stake',
                    from: '125 SN1',
                    to: '80 SN2',
                    destination: '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty',
                    destinationLabel: 'Destination',
                    hotkeys: [
                        {
                            address: '5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy',
                            label: 'Hotkey',
                        },
                    ],
                },
            ],
        });
        const png = Buffer.from(await response.arrayBuffer());
        // Three 22-24 px discs (~175 pixels), each mostly covered by its coloured circles.
        expect(countPixels(png, IDENTICON_DISC)).toBeGreaterThan(100);
    });

    it('draws no identicon for an unsigned transaction', async () => {
        const response = await renderExtrinsicImage({
            title: 'Timestamp.set',
            description: '',
            call: 'Timestamp.set',
            block: '6451399-0',
            signer: 'Unsigned',
            hash: `0x${'ab'.repeat(32)}`,
            status: 'Success',
        });
        const png = Buffer.from(await response.arrayBuffer());
        expect(countPixels(png, IDENTICON_DISC)).toBe(0);
    });

    it.each([
        { title: 'Extrinsic 6451399-34', description: 'Transaction details unavailable' },
        {
            title: 'Failed stake',
            description: '',
            status: 'Failed',
            priceLimit: '0.0200 TAO/SN1',
            error: {
                name: 'SlippageTooHigh',
                description: 'Slippage is too high for the transaction.',
                source: 'ExtrinsicFailed',
            },
        },
        {
            title: 'Interrupted batch',
            timestamp: '2026-10-10 12:00:00 UTC',
            call: 'Utility.batch',
            description: '',
            status: 'Success',
            block: '6451399-34',
            signer: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY',
            signerName: 'Example Owner',
            hash: `0x${'ab'.repeat(32)}`,
            error: {
                name: 'BalanceWithdrawalError',
                description:
                    'The caller is trying to add stake, but for some reason the requested amount could not be withdrawn from the coldkey account.',
                source: 'BatchInterrupted',
            },
            movements: [
                {
                    label: 'Remove stake',
                    from: '125 SN1',
                    to: '2.4 TAO',
                    executionPrice: '0.0192 TAO/SN1',
                    destination: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY',
                    destinationName: 'Example Owner',
                    hotkeys: [
                        {
                            address: '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty',
                            label: 'Hotkey',
                            name: 'Example Validator',
                        },
                    ],
                },
                { label: 'Transfer', amount: '1 TAO' },
            ],
        },
        {
            title: 'Balances.transfer_keep_alive',
            timestamp: '2026-10-10 12:00:00 UTC',
            description: 'A successful transaction',
            call: 'Balances.transfer_keep_alive',
            block: '6451399-34',
            signer: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY',
            signerName: 'Example Sender',
            hash: `0x${'ab'.repeat(32)}`,
            status: 'Success' as const,
        },
        ...[
            { label: 'Transfer', amount: '12.5 TAO' },
            { label: 'Transfer', amount: '≈ 1,000,000,000 TAO' },
            {
                label: 'Add stake',
                from: '2.5 TAO',
                to: '125 SN1',
                executionPrice: '0.0200 TAO/SN1',
            },
            {
                label: 'Remove stake',
                from: '125 SN1',
                to: '2.4 TAO',
                executionPrice: '0.0192 TAO/SN1',
            },
            {
                label: 'Transfer stake',
                from: '125 SN1',
                to: '80 SN2',
                route: 'SN1 → SN2',
                executionPrice: '0.6400 SN2/SN1',
            },
            { label: 'Transfer stake', amount: '2.4 TAO equivalent' },
            { label: 'Add stake', from: '2.5 TAO' },
            {
                label: 'Transfer stake',
                from: '18,446,744,073.709551615 SN65535',
                to: '18,446,744,073.709551615 SN65534',
                executionPrice: '1.0000 SN65534/SN65535',
            },
        ].map(movement => ({
            title: movement.label,
            description: '',
            call: 'SubtensorModule.transfer_stake',
            block: '6451399-34',
            signer: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY',
            hash: `0x${'ab'.repeat(32)}`,
            status: 'Success' as const,
            priceLimit: movement.executionPrice ? '0.0220 TAO/SN1' : undefined,
            movements: [
                {
                    ...movement,
                    destination: '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty',
                    destinationLabel: 'Destination',
                    destinationName: 'Example Recipient',
                    hotkeys: movement.label.includes('stake')
                        ? [
                              {
                                  address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY',
                                  label: 'Hotkey',
                                  name: 'Example Validator',
                              },
                          ]
                        : undefined,
                },
                movement,
            ],
        })),
    ] satisfies ExtrinsicPreview[])('renders a 1200 x 630 PNG for $title', async preview => {
        const response = await renderExtrinsicImage(preview);
        expect(response.headers.get('content-type')).toBe('image/png');
        const png = Buffer.from(await response.arrayBuffer());
        expect(png.subarray(1, 4).toString()).toBe('PNG');
        expect(png.readUInt32BE(16)).toBe(1200);
        expect(png.readUInt32BE(20)).toBe(630);
        expect(
            vi
                .mocked(globalThis.fetch)
                .mock.calls.every(([input]) => String(input).startsWith('data:'))
        ).toBe(true);
    });
});
