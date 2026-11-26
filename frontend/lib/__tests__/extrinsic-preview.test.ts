import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheLife } from 'next/cache';
import {
    fetchAddressLabelsServer,
    fetchEventsForBlock,
    fetchExtrinsicByHash,
    fetchExtrinsicForBlock,
    fetchValidatorIdentities,
    fetchSubtensorErrors,
    fetchRuntimeErrors,
    fetchHistoricalTaoPrice,
    fetchSubnetOhlc,
} from '@/lib/tao-api-service';
import { getExtrinsicMetadata, getExtrinsicPreview } from '../extrinsic-preview';
import type { AddressLabel } from '@/lib/address-labels';
import type { Extrinsic } from '@/types';

vi.mock('next/cache', () => ({ cacheLife: vi.fn() }));
vi.mock('@/lib/tao-api-service', () => ({
    fetchAddressLabelsServer: vi.fn(),
    fetchEventsForBlock: vi.fn(),
    fetchExtrinsicByHash: vi.fn(),
    fetchExtrinsicForBlock: vi.fn(),
    fetchValidatorIdentities: vi.fn(),
    fetchSubtensorErrors: vi.fn(),
    fetchRuntimeErrors: vi.fn(),
    fetchHistoricalTaoPrice: vi.fn(),
    fetchSubnetOhlc: vi.fn(),
}));

const label = (
    address: string,
    name: string,
    kind: AddressLabel['kind'] = 'identity',
    source = 'coldkey_identity'
): AddressLabel => ({
    address,
    label: name,
    kind,
    slug: '',
    image: '',
    url: '',
    source,
    netuid: -1,
});

const extrinsic: Extrinsic = {
    timestamp: '2026-10-10T12:00:00',
    block_number: 6451399,
    extrinsic_index: 34,
    call_module: 'Balances',
    call_function: 'transfer_keep_alive',
    address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY',
    extrinsic_hash: `0x${'ab'.repeat(32)}`,
    raw_signature: '',
    extrinsic_length: 100,
    call_args: [],
};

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
    vi.mocked(fetchHistoricalTaoPrice).mockResolvedValue([]);
    vi.mocked(fetchSubnetOhlc).mockResolvedValue({ data: [] });
    vi.mocked(fetchExtrinsicForBlock).mockResolvedValue(extrinsic);
    vi.mocked(fetchExtrinsicByHash).mockResolvedValue(extrinsic);
    vi.mocked(fetchEventsForBlock).mockResolvedValue([{ event_name: 'ExtrinsicSuccess' }]);
    vi.mocked(fetchValidatorIdentities).mockResolvedValue([]);
    vi.mocked(fetchAddressLabelsServer).mockResolvedValue([]);
});

describe('transaction previews', () => {
    it.each([
        ['2026-10-10T12:00:00', '2026-10-10 12:00:00 UTC'],
        ['2026-10-10 12:00:00', '2026-10-10 12:00:00 UTC'],
        ['2026-10-10T12:00:00.123Z', '2026-10-10 12:00:00 UTC'],
        ['2026-10-10T09:00:00-03:00', '2026-10-10 12:00:00 UTC'],
        ['2026-10-10T14:00:00+0200', '2026-10-10 12:00:00 UTC'],
        ['', undefined],
        ['invalid', undefined],
    ])('formats the transaction timestamp %s in UTC', async (timestamp, expected) => {
        vi.mocked(fetchExtrinsicForBlock).mockResolvedValue({ ...extrinsic, timestamp });
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.timestamp).toBe(expected);
        if (expected) expect(preview.description).toContain(expected);
        expect(preview.call).toBe('Balances.transfer_keep_alive');
    });

    it.each([
        [{ Module: { index: 7, error: '0x54000000' } }, 'SlippageTooHigh'],
        [{ Module: { index: 7, error: [84, 0, 0, 0] } }, 'SlippageTooHigh'],
        [{ Module: { index: 7, error: 84 } }, 'SlippageTooHigh'],
        [{ Module: { index: 5, error: '0x02010000' } }, 'Pallet 5 error 258'],
        [{ Module: { index: 7, error: '0xffff0000' } }, 'Pallet 7 error 65535'],
        [{ Token: 'FundsUnavailable' }, 'Token.FundsUnavailable'],
        ['BadOrigin', 'BadOrigin'],
    ])('includes dispatch error %j in previews and metadata', async (dispatch, name) => {
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            { event_name: 'ExtrinsicFailed', item: JSON.stringify({ dispatch_error: dispatch }) },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview).toMatchObject({
            status: 'Failed',
            error: { name, source: 'ExtrinsicFailed' },
        });
        const metadata = await getExtrinsicMetadata('extrinsics', '6451399-34');
        // Pallet-qualified once the pallet is known
        const label = preview.error?.pallet ? `${preview.error.pallet}.${name}` : name;
        expect(metadata.description).toContain(`Error: ${label}`);
        if (name === 'SlippageTooHigh') {
            expect(preview.error?.pallet).toBe('SubtensorModule');
            expect(preview.error?.description).toBe('Slippage is too high for the transaction.');
            expect(metadata.description).toContain(preview.error!.description);
        } else {
            expect(preview.error?.pallet).toBeUndefined();
        }
        expect(metadata.openGraph).toMatchObject({ description: metadata.description });
        expect(metadata.twitter).toMatchObject({ description: metadata.description });
    });

    it('names any pallet from the runtime that executed the block', async () => {
        vi.mocked(fetchRuntimeErrors).mockResolvedValue({
            spec_version: 391,
            errors: [
                {
                    pallet_index: 28,
                    pallet: 'Swap',
                    error_index: 3,
                    error: 'PriceLimitExceeded',
                    description: 'The operation would exceed the price limit.',
                },
                {
                    pallet_index: 7,
                    pallet: 'SubtensorModule',
                    error_index: 84,
                    error: 'SlippageTooHigh',
                    description: 'Slippage too high (on-chain docs).',
                },
            ],
        });
        const failed = (dispatch: unknown) => [
            { event_name: 'ExtrinsicFailed', item: JSON.stringify({ dispatch_error: dispatch }) },
        ];
        vi.mocked(fetchEventsForBlock).mockResolvedValue(
            failed({ Module: { index: 28, error: '0x03000000' } })
        );
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.error).toEqual({
            name: 'PriceLimitExceeded',
            pallet: 'Swap',
            description: 'The operation would exceed the price limit.',
            source: 'ExtrinsicFailed',
        });
        expect(preview.description).toContain(
            'Error: Swap.PriceLimitExceeded - The operation would exceed the price limit.'
        );
        expect(fetchRuntimeErrors).toHaveBeenCalledWith(6451399);

        // The curated SubtensorModule text still replaces the on-chain docs
        vi.mocked(fetchEventsForBlock).mockResolvedValue(
            failed({ Module: { index: 7, error: '0x54000000' } })
        );
        expect((await getExtrinsicPreview('extrinsics', '6451399-34')).error).toMatchObject({
            name: 'SlippageTooHigh',
            description: 'Slippage is too high for the transaction.',
        });
    });

    it.each(['BatchInterrupted', 'ItemFailed'])(
        'shows %s even if the outer extrinsic succeeds',
        async source => {
            vi.mocked(fetchEventsForBlock).mockResolvedValue([
                {
                    event_name: source,
                    [source === 'BatchInterrupted' ? 'data' : 'item']: JSON.stringify({
                        error: { Module: { index: 7, error: '0x54000000' } },
                    }),
                },
                { event_name: 'ExtrinsicSuccess' },
            ]);
            const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
            expect(preview.status).toBe('Success');
            expect(preview.error).toMatchObject({ name: 'SlippageTooHigh', source });
            expect(preview.description).toContain('Batch error: SubtensorModule.SlippageTooHigh');
        }
    );

    it.each([undefined, 'not JSON', '{}'])(
        'preserves failed status with malformed or missing details: %s',
        async item => {
            vi.mocked(fetchEventsForBlock).mockResolvedValue([
                { event_name: 'ExtrinsicFailed', item: item ?? null },
            ]);
            expect(await getExtrinsicPreview('extrinsics', '6451399-34')).toMatchObject({
                status: 'Failed',
                error: { name: 'Error details unavailable' },
            });
        }
    );

    it('prioritizes the outer failure over an inner batch failure', async () => {
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            { event_name: 'ItemFailed', item: JSON.stringify({ error: 'BadOrigin' }) },
            {
                event_name: 'ExtrinsicFailed',
                item: JSON.stringify({
                    dispatch_error: { Module: { index: 7, error: '0x54000000' } },
                }),
            },
        ]);
        expect((await getExtrinsicPreview('extrinsics', '6451399-34')).error?.name).toBe(
            'SlippageTooHigh'
        );
    });

    it('names the signer and destination from their account labels', async () => {
        const destination = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([
            label(extrinsic.address, 'Sender Name'),
            label(destination, 'Binance', 'exchange', 'curated'),
        ]);
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'Transfer',
                from_: extrinsic.address,
                to_: destination,
                amount: 12_500_000_000,
            },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.signerName).toBe('Sender Name');
        expect(preview.movements?.[0].destinationName).toBe('Binance');
        expect(preview.description).toContain('Signer Sender Name (5Grwva...GKutQY)');
        expect(preview.description).toContain('Destination: Binance (5FHneW...M694ty)');
        expect(fetchAddressLabelsServer).toHaveBeenCalledTimes(1);
        expect(fetchAddressLabelsServer).toHaveBeenCalledWith([extrinsic.address, destination]);
    });

    it('prefers the account label over the validator identity for hotkeys', async () => {
        const hotkey = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
        vi.mocked(fetchValidatorIdentities).mockResolvedValue([{ hotkey, name: 'Old Name' }]);
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([
            label(hotkey, 'Labelled Validator', 'validator', 'validator_identity'),
        ]);
        vi.mocked(fetchExtrinsicForBlock).mockResolvedValue({
            ...extrinsic,
            call_module: 'SubtensorModule',
            call_function: 'add_stake_limit',
            call_args: [
                { name: 'hotkey', type_: 'AccountId', value: hotkey },
                { name: 'netuid', type_: 'u16', value: '1' },
            ],
        });
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'ExtrinsicFailed',
                item: JSON.stringify({ dispatch_error: 'BadOrigin' }),
            },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.parameters?.find(p => p.label === 'hotkey')?.value).toBe(
            'Labelled Validator (5FHneW...M694ty)'
        );
        expect(fetchAddressLabelsServer).toHaveBeenCalledWith([extrinsic.address, hotkey]);
    });

    it('deduplicates label lookups and preserves details when lookup fails', async () => {
        vi.mocked(fetchAddressLabelsServer).mockRejectedValue(new Error('Unavailable'));
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'StakeRemoved',
                coldkey: extrinsic.address,
                hotkey: 'validator',
                netuid: 1,
                amount: 2_400_000_000,
                alpha: 125_000_000_000,
            },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(fetchAddressLabelsServer).toHaveBeenCalledTimes(1);
        expect(fetchAddressLabelsServer).toHaveBeenCalledWith([extrinsic.address]);
        expect(preview.signerName).toBeUndefined();
        expect(preview.description).toContain('Signer 5Grwva...GKutQY');
        expect(preview.movements?.[0].executionPrice).toBe('0.0192 TAO/SN1');
    });

    it('includes executed amounts and destinations in Open Graph and Twitter descriptions', async () => {
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'Transfer',
                from_: extrinsic.address,
                to_: 'recipient',
                amount: 12_500_000_000,
            },
            { event_name: 'ExtrinsicSuccess' },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.movements).toMatchObject([{ amount: '12.5 TAO', destination: 'recipient' }]);
        const metadata = await getExtrinsicMetadata('extrinsics', '6451399-34');
        expect(metadata.description).toContain('Transfer: 12.5 TAO');
        expect(metadata.description).toContain('Destination: recipient');
        expect(metadata.openGraph).toMatchObject({ description: metadata.description });
        expect(metadata.twitter).toMatchObject({ description: metadata.description });
        expect(fetchValidatorIdentities).not.toHaveBeenCalled();
    });

    it('uses the named identity and a middle-shortened hotkey on a single-hotkey staking call', async () => {
        const hotkey = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
        vi.mocked(fetchValidatorIdentities).mockResolvedValue([
            { hotkey, name: 'Example Validator' },
        ]);
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'StakeAdded',
                coldkey: extrinsic.address,
                hotkey,
                netuid: 1,
                tao: 2_500_000_000,
                alpha: 125_000_000_000,
            },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.movements?.[0].hotkeys).toEqual([
            { address: hotkey, label: 'Hotkey', name: 'Example Validator' },
        ]);
        expect(preview.description).toContain('Hotkey: Example Validator (5FHneW...M694ty)');
        expect(preview.description).not.toContain('Destination hotkey');
    });

    it('keeps unstake details and its hotkey when identity lookup fails', async () => {
        const hotkey = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
        vi.mocked(fetchValidatorIdentities).mockRejectedValue(new Error('Unavailable'));
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'StakeRemoved',
                coldkey: extrinsic.address,
                hotkey,
                netuid: 1,
                amount: 2_400_000_000,
                alpha: 125_000_000_000,
            },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.movements?.[0]).toMatchObject({
            destination: extrinsic.address,
            hotkeys: [{ address: hotkey, label: 'Hotkey' }],
        });
        expect(preview.description).toContain('Hotkey: 5FHneW...M694ty');
        expect(preview.movements?.[0].executionPrice).toBe('0.0192 TAO/SN1');
    });

    it('uses recorded stake outputs instead of the requested call amount', async () => {
        vi.mocked(fetchExtrinsicForBlock).mockResolvedValue({
            ...extrinsic,
            call_module: 'SubtensorModule',
            call_function: 'add_stake_limit',
            call_args: [
                { name: 'amount_staked', type_: 'u64', value: '100000000000' },
                { name: 'netuid', type_: 'u16', value: '1' },
                { name: 'limit_price', type_: 'u64', value: '22000000' },
            ],
        });
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'StakeAdded',
                coldkey: extrinsic.address,
                hotkey: 'validator',
                netuid: 1,
                tao: 2_500_000_000,
                alpha: 125_000_000_000,
                fee: 1_000_000,
            },
            { event_name: 'ExtrinsicSuccess' },
        ]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.movements).toMatchObject([{ from: '2.5 TAO', to: '125 SN1' }]);
        expect(preview.description).toContain('2.5 TAO → 125 SN1');
        expect(preview.description).not.toContain('100 TAO');
        expect(preview.priceLimit).toBe('0.0220 TAO/SN1');
        expect(preview.movements?.[0].executionPrice).toBe('0.0200 TAO/SN1');
        const metadata = await getExtrinsicMetadata('extrinsics', '6451399-34');
        expect(metadata.description).toContain('Price limit: 0.0220 TAO/SN1');
        expect(metadata.description).toContain('Execution price: 0.0200 TAO/SN1');
        expect(metadata.openGraph).toMatchObject({ description: metadata.description });
        expect(metadata.twitter).toMatchObject({ description: metadata.description });
    });

    it('retains a set limit on failed transactions without inventing an execution price', async () => {
        vi.mocked(fetchExtrinsicForBlock).mockResolvedValue({
            ...extrinsic,
            call_module: 'SubtensorModule',
            call_function: 'remove_stake_limit',
            call_args: [
                { name: 'netuid', type_: 'u16', value: '1' },
                { name: 'limit_price', type_: 'u64', value: '20000000' },
            ],
        });
        vi.mocked(fetchEventsForBlock).mockResolvedValue([{ event_name: 'ExtrinsicFailed' }]);
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.priceLimit).toBe('0.0200 TAO/SN1');
        expect(preview.movements).toEqual([]);
        expect(preview.description).not.toContain('Execution price');
    });

    it('replaces inherited site metadata with transaction details and a dynamic image', async () => {
        const metadata = await getExtrinsicMetadata('extrinsics', '6451399-0034');
        expect(fetchExtrinsicForBlock).toHaveBeenCalledWith(6451399, 34);
        expect(fetchEventsForBlock).toHaveBeenCalledWith(6451399, 34);
        expect(metadata.title).toBe('Balances.transfer_keep_alive | Extrinsic 6451399-34');
        expect(metadata.description).toContain('Success');
        expect(metadata.description).toContain('5Grwva...GKutQY');
        // Relative URLs: the root layout's metadataBase resolves them, and the route's
        // opengraph-image.tsx supplies the og:image / twitter:image tags.
        expect(metadata.openGraph).toMatchObject({
            title: metadata.title,
            description: metadata.description,
            url: '/blocks/6451399/extrinsics/34',
        });
        expect(metadata.openGraph).not.toHaveProperty('images');
        expect(metadata.twitter).toMatchObject({
            card: 'summary_large_image',
            title: metadata.title,
            description: metadata.description,
        });
        expect(metadata.alternates?.canonical).toBe('/blocks/6451399/extrinsics/34');
    });

    it('looks up hash links and uses the returned block/index for status', async () => {
        const hash = extrinsic.extrinsic_hash.slice(2);
        const preview = await getExtrinsicPreview('tx', hash);
        expect(fetchExtrinsicByHash).toHaveBeenCalledWith(extrinsic.extrinsic_hash);
        expect(fetchEventsForBlock).toHaveBeenCalledWith(6451399, 34);
        expect(preview).toMatchObject({
            call: 'Balances.transfer_keep_alive',
            block: '6451399-34',
            status: 'Success',
        });
        const metadata = await getExtrinsicMetadata('tx', hash);
        expect(metadata.alternates?.canonical).toBe(`/tx/${hash}`);
    });

    it('shows a failed transaction instead of implying success', async () => {
        vi.mocked(fetchEventsForBlock).mockResolvedValue([{ event_name: 'ExtrinsicFailed' }]);
        expect(await getExtrinsicPreview('extrinsics', '6451399-34')).toMatchObject({
            status: 'Failed',
        });
    });

    it('handles unsigned extrinsics at index zero', async () => {
        vi.mocked(fetchExtrinsicForBlock).mockResolvedValue({
            ...extrinsic,
            extrinsic_index: 0,
            address: '',
        });
        const preview = await getExtrinsicPreview('extrinsics', '6451399-0');
        expect(fetchExtrinsicForBlock).toHaveBeenCalledWith(6451399, 0);
        expect(preview.signer).toBe('Unsigned');
        expect(preview.description).toContain('Unsigned transaction');
    });

    it('retains details without inventing status when events are unavailable', async () => {
        vi.mocked(fetchEventsForBlock).mockRejectedValue(new Error('Unavailable'));
        const preview = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(preview.call).toBe('Balances.transfer_keep_alive');
        expect(preview.status).toBeUndefined();
    });

    it('does not assume success when no outcome event is present', async () => {
        vi.mocked(fetchEventsForBlock).mockResolvedValue([]);
        expect((await getExtrinsicPreview('extrinsics', '6451399-34')).status).toBeUndefined();
    });

    it('falls back gracefully when a transaction is missing or the API fails', async () => {
        vi.mocked(fetchExtrinsicForBlock).mockRejectedValue(new Error('Not found'));
        const metadata = await getExtrinsicMetadata('extrinsics', '6451399-34');
        expect(metadata.title).toBe('Extrinsic 6451399-34');
        expect(metadata.description).toContain('Bittensor');
        expect(metadata.openGraph).toMatchObject({ title: metadata.title });
        expect(fetchEventsForBlock).not.toHaveBeenCalled();
    });

    it.each(['invalid', '-1-34', '6451399--1', '9007199254740992-0'])(
        'rejects invalid block/index identifiers without an API call: %s',
        async identifier => {
            expect((await getExtrinsicPreview('extrinsics', identifier)).title).toBe(
                'Transaction Not Found'
            );
            expect(fetchExtrinsicForBlock).not.toHaveBeenCalled();
        }
    );

    it('keeps finished previews for a day but incomplete ones only briefly', async () => {
        await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(cacheLife).toHaveBeenCalledWith({ revalidate: 3600, expire: 86400 });
        expect(cacheLife).not.toHaveBeenCalledWith({ revalidate: 15, expire: 60 });

        vi.mocked(cacheLife).mockClear();
        vi.mocked(fetchEventsForBlock).mockRejectedValue(new Error('Unavailable'));
        await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(cacheLife).toHaveBeenCalledWith({ revalidate: 15, expire: 60 });

        vi.mocked(cacheLife).mockClear();
        vi.mocked(fetchExtrinsicByHash).mockResolvedValue(null as unknown as Extrinsic);
        await getExtrinsicPreview('tx', extrinsic.extrinsic_hash);
        expect(cacheLife).toHaveBeenCalledWith({ revalidate: 15, expire: 60 });
    });

    it('leads the description with the outcome and amounts and caps call parameters', async () => {
        vi.mocked(fetchExtrinsicForBlock).mockResolvedValue({
            ...extrinsic,
            call_module: 'SubtensorModule',
            call_function: 'add_stake_limit',
            call_args: [
                { name: 'hotkey', type_: 'AccountId', value: extrinsic.address },
                { name: 'netuid', type_: 'u16', value: '1' },
                { name: 'amount_staked', type_: 'u64', value: '2500000000' },
                { name: 'limit_price', type_: 'u64', value: '22000000' },
                { name: 'allow_partial', type_: 'bool', value: 'false' },
            ],
        });
        vi.mocked(fetchEventsForBlock).mockResolvedValue([
            {
                event_name: 'ExtrinsicFailed',
                item: JSON.stringify({
                    dispatch_error: { Module: { index: 7, error: '0x54000000' } },
                }),
            },
        ]);
        const { description, parameters } = await getExtrinsicPreview('extrinsics', '6451399-34');
        expect(parameters).toHaveLength(5);
        const described = description.match(/Call parameters: ([^·]*)/)?.[1] ?? '';
        expect(described.split(', ').filter(part => part.includes(': '))).toHaveLength(3);
        expect(described.trimEnd()).toMatch(/, \.\.\.$/);
        expect(description.indexOf('Error: SlippageTooHigh')).toBeLessThan(
            description.indexOf('Call parameters')
        );
        expect(description.indexOf('Call parameters')).toBeLessThan(
            description.indexOf('2026-10-10 12:00:00 UTC')
        );
    });

    it('rejects invalid hashes without an API call', async () => {
        expect((await getExtrinsicPreview('tx', '../invalid')).title).toBe('Transaction Not Found');
        expect(fetchExtrinsicByHash).not.toHaveBeenCalled();
    });
});
