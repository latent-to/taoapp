// @vitest-environment node
// Synthetic fixtures. Set EXTRINSIC_PREVIEW_OUTPUT_DIR to export the PR examples.
import { beforeEach, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Extrinsic } from '@/types';
import {
    fetchAddressLabelsServer,
    fetchExtrinsicForBlock,
    fetchEventsForBlock,
    fetchValidatorIdentities,
    fetchSubtensorErrors,
    fetchRuntimeErrors,
    fetchHistoricalTaoPrice,
    fetchSubnetOhlc,
} from '../tao-api-service';
import { getExtrinsicPreview } from '../extrinsic-preview';
import { renderExtrinsicImage } from '../extrinsic-og-image';

vi.mock('next/cache', () => ({ cacheLife: vi.fn() }));
vi.mock('../tao-api-service', () => ({
    fetchAddressLabelsServer: vi.fn(),
    fetchExtrinsicForBlock: vi.fn(),
    fetchExtrinsicByHash: vi.fn(),
    fetchEventsForBlock: vi.fn(),
    fetchValidatorIdentities: vi.fn(),
    fetchSubtensorErrors: vi.fn(),
    fetchRuntimeErrors: vi.fn(),
    fetchHistoricalTaoPrice: vi.fn(),
    fetchSubnetOhlc: vi.fn(),
}));
const owner = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const validator = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
const recipient = '5FLSigC9HGRKVhB9FiEo4Y3koPs6E2nN4tHk3KoqYdZW4R6D';
const timestamp = '2026-10-10T12:00:00';
const args = (values: Record<string, string>): Extrinsic['call_args'] =>
    Object.entries(values).map(([name, value]) => ({ name, value, type_: 'fixture' }));
const base: Extrinsic = {
    timestamp,
    address: owner,
    block_number: 6451399,
    extrinsic_index: 34,
    extrinsic_hash: `0x${'ab'.repeat(32)}`,
    raw_signature: '',
    extrinsic_length: 100,
    call_module: 'SubtensorModule',
    call_function: '',
    call_args: [],
};
const added = {
    event_name: 'StakeAdded',
    coldkey: owner,
    hotkey: validator,
    netuid: 1,
    tao: '2500000000',
    alpha: '125000000000',
};
const removed = {
    event_name: 'StakeRemoved',
    coldkey: owner,
    hotkey: validator,
    netuid: 1,
    amount: '2400000000',
    alpha: '125000000000',
};
const stakeArgs = args({
    hotkey: validator,
    netuid: '1',
    amount_staked: '2500000000',
    limit_price: '22000000',
    allow_partial: 'false',
});
const fixtures: {
    name: string;
    module?: string;
    call: string;
    args: Extrinsic['call_args'];
    failed?: boolean;
    /** The failure the preview should name; SubtensorModule.SlippageTooHigh unless set */
    error?: { pallet: string; name: string };
    /** The block runtime's errors, when the API knows them */
    runtime?: Awaited<ReturnType<typeof fetchRuntimeErrors>>;
    events: Awaited<ReturnType<typeof fetchEventsForBlock>>;
}[] = [
    {
        name: 'tao-transfer',
        module: 'Balances',
        call: 'transfer_keep_alive',
        args: args({ dest: recipient, value: '12500000000' }),
        events: [{ event_name: 'Transfer', from_: owner, to_: recipient, amount: '12500000000' }],
    },
    { name: 'add-stake', call: 'add_stake_limit', args: stakeArgs, events: [added] },
    {
        name: 'remove-stake',
        call: 'remove_stake_limit',
        args: args({
            hotkey: validator,
            netuid: '1',
            amount_unstaked: '125000000000',
            limit_price: '18000000',
            allow_partial: 'true',
        }),
        events: [removed],
    },
    {
        name: 'stake-transfer',
        call: 'transfer_stake_limit',
        args: args({
            destination_coldkey: recipient,
            hotkey: validator,
            origin_netuid: '1',
            destination_netuid: '2',
            alpha_amount: '125000000000',
            limit_price: '600000000',
            allow_partial: 'false',
        }),
        events: [
            removed,
            { ...added, coldkey: recipient, netuid: 2, tao: '2400000000', alpha: '80000000000' },
            {
                event_name: 'StakeTransferred',
                coldkey: owner,
                destination_coldkey: recipient,
                hotkey: validator,
                origin_netuid: 1,
                destination_netuid: 2,
                tao_moved: '2400000000',
            },
        ],
    },
    {
        name: 'move-stake',
        call: 'move_stake',
        args: args({
            origin_hotkey: validator,
            destination_hotkey: recipient,
            origin_netuid: '1',
            destination_netuid: '1',
            alpha_amount: '125000000000',
        }),
        events: [
            removed,
            { ...added, hotkey: recipient, tao: '2400000000' },
            {
                event_name: 'StakeMoved',
                coldkey: owner,
                origin_hotkey: validator,
                destination_hotkey: recipient,
                origin_netuid: 1,
                destination_netuid: 1,
                tao_moved: '2400000000',
            },
        ],
    },
    {
        name: 'failed-add-stake',
        call: 'add_stake_limit',
        args: stakeArgs,
        failed: true,
        events: [
            {
                event_name: 'ExtrinsicFailed',
                item: JSON.stringify({
                    dispatch_error: { Module: { index: 7, error: '0x54000000' } },
                }),
            },
        ],
    },
    {
        // A pallet outside the curated registry, named from the block's runtime
        name: 'failed-price-limit',
        call: 'add_stake_limit',
        args: stakeArgs,
        failed: true,
        error: { pallet: 'Swap', name: 'PriceLimitExceeded' },
        runtime: {
            spec_version: 391,
            errors: [
                {
                    pallet_index: 28,
                    pallet: 'Swap',
                    error_index: 3,
                    error: 'PriceLimitExceeded',
                    description: 'The operation would exceed the price limit.',
                },
            ],
        },
        events: [
            {
                event_name: 'ExtrinsicFailed',
                item: JSON.stringify({
                    dispatch_error: { Module: { index: 28, error: '0x03000000' } },
                }),
            },
        ],
    },
];
beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchSubtensorErrors).mockResolvedValue([
        {
            index: 84,
            error: 'SlippageTooHigh',
            description: 'Slippage is too high for the transaction.',
        },
    ]);
    // No runtime table for the block: errors fall back to the curated registry
    vi.mocked(fetchRuntimeErrors).mockRejectedValue(new Error('404'));
    vi.mocked(fetchValidatorIdentities).mockResolvedValue([
        { hotkey: validator, name: 'Example Validator' },
        { hotkey: recipient, name: 'Second Validator' },
    ]);
    // Coldkey labels only: hotkey names come from the validator identity fallback.
    vi.mocked(fetchAddressLabelsServer).mockImplementation(async addresses =>
        [
            { address: owner, label: 'Example Owner' },
            { address: recipient, label: 'Example Recipient' },
        ]
            .filter(item => addresses.includes(item.address))
            .map(item => ({
                ...item,
                kind: 'identity',
                slug: '',
                image: '',
                url: '',
                source: 'coldkey_identity',
                netuid: -1,
            }))
    );
    vi.mocked(fetchHistoricalTaoPrice).mockResolvedValue([
        { timestamp: '2026-10-10T11:55:00Z', price: 300 },
    ]);
    vi.mocked(fetchSubnetOhlc).mockImplementation(async ({ netuid }) => ({
        data: [
            {
                time_window_unix_ms: Date.parse('2026-10-10T11:55:00Z'),
                open: 0.02,
                high: 0.03,
                low: 0.01,
                close: netuid === 1 ? 0.02 : 0.03,
                volume: 1,
            },
        ],
    }));
});
it.each(fixtures)('renders the $name example through the preview pipeline', async fixture => {
    vi.mocked(fetchExtrinsicForBlock).mockResolvedValue({
        ...base,
        call_module: fixture.module || 'SubtensorModule',
        call_function: fixture.call,
        call_args: fixture.args,
    });
    vi.mocked(fetchEventsForBlock).mockResolvedValue([
        ...fixture.events,
        ...(!fixture.failed ? [{ event_name: 'ExtrinsicSuccess' }] : []),
    ]);
    if (fixture.runtime) vi.mocked(fetchRuntimeErrors).mockResolvedValue(fixture.runtime);
    const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
    expect(preview.timestamp).toBe('2026-10-10 12:00:00 UTC');
    expect(preview.status).toBe(fixture.failed ? 'Failed' : 'Success');
    if (fixture.failed) {
        const error = fixture.error ?? { pallet: 'SubtensorModule', name: 'SlippageTooHigh' };
        expect(preview.error).toMatchObject(error);
        expect(preview.description).toContain(`Error: ${error.pallet}.${error.name}`);
        expect(preview.parameters).toHaveLength(5);
        expect(preview.parameters?.find(p => p.label === 'amount staked')).toMatchObject({
            value: '2.5 TAO',
            usd: '~$750.00',
        });
        expect(preview.parameters?.find(p => p.label === 'hotkey')?.value).toContain(
            'Example Validator'
        );
        expect(preview.movements).toEqual([]);
    } else {
        expect(preview.movements).toHaveLength(1);
        expect(preview.movements?.[0].amountUsd || preview.movements?.[0].fromUsd).toBeTruthy();
    }
    const png = Buffer.from(await (await renderExtrinsicImage(preview)).arrayBuffer());
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
    if (process.env.EXTRINSIC_PREVIEW_OUTPUT_DIR) {
        await mkdir(process.env.EXTRINSIC_PREVIEW_OUTPUT_DIR, { recursive: true });
        await writeFile(join(process.env.EXTRINSIC_PREVIEW_OUTPUT_DIR, `${fixture.name}.png`), png);
    }
});
