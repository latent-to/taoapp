import { describe, expect, it } from 'vitest';
import {
    describeMovement,
    getExtrinsicMovements,
    getExtrinsicPriceLimit,
} from '../extrinsic-movements';

const coldkey = 'sender';
const hotkey = 'validator';
const destination = 'recipient';
const added = {
    event_name: 'StakeAdded',
    coldkey,
    hotkey,
    netuid: 1,
    tao: 2_500_000_000,
    alpha: 125_000_000_000,
    fee: 1_000_000,
};
const removed = {
    event_name: 'StakeRemoved',
    coldkey,
    hotkey,
    netuid: 1,
    amount: 2_400_000_000,
    alpha: 125_000_000_000,
    fee: 1_000_000,
};
const transfer = {
    event_name: 'StakeTransferred',
    coldkey,
    destination_coldkey: destination,
    hotkey,
    origin_netuid: 1,
    destination_netuid: 2,
    tao_moved: 2_400_000_000,
};

function transferEvents(): Array<Record<string, unknown>> {
    return [
        removed,
        { ...added, coldkey: destination, netuid: 2, tao: 2_400_000_000, alpha: 80_000_000_000 },
        transfer,
    ];
}

describe('executed transaction movements', () => {
    it('calculates add and remove execution prices in TAO per subnet token to four decimals', () => {
        const movements = getExtrinsicMovements([added, removed]);
        expect(movements.map(m => m.executionPrice)).toEqual(['0.0200 TAO/SN1', '0.0192 TAO/SN1']);
        expect(describeMovement(movements[0])).toContain('Execution price: 0.0200 TAO/SN1');
    });

    it('uses destination/source prices for swaps between subnets', () => {
        expect(getExtrinsicMovements(transferEvents())[0].executionPrice).toBe('0.6400 SN2/SN1');
    });

    it('rounds execution prices, retaining trailing zeroes and precision for u64 strings', () => {
        expect(
            getExtrinsicMovements([
                { ...added, tao: '2469135780246913578', alpha: '10000000000000000000' },
            ])[0].executionPrice
        ).toBe('0.2469 TAO/SN1');
        expect(
            getExtrinsicMovements([{ ...added, tao: '1234550000', alpha: '1000000000' }])[0]
                .executionPrice
        ).toBe('1.2346 TAO/SN1');
    });

    it('uses the net input after refunds to calculate execution price', () => {
        const events = [
            { event_name: 'Transfer', from_: coldkey, to_: 'pool', amount: 2_500_000_000 },
            { event_name: 'Transfer', from_: 'pool', to_: coldkey, amount: 500_000_000 },
            added,
        ];
        expect(getExtrinsicMovements(events)[0].executionPrice).toBe('0.0160 TAO/SN1');
    });

    it.each([0, null, undefined, 'invalid'])(
        'omits execution prices for missing or zero alpha (%s)',
        alpha => {
            expect(getExtrinsicMovements([{ ...added, alpha }])[0].executionPrice).toBeUndefined();
        }
    );

    it('shows TAO transfer amount and destination', () => {
        const [movement] = getExtrinsicMovements([
            { event_name: 'Transfer', from_: coldkey, to_: destination, amount: 12_345_678_901 },
        ]);
        expect(movement).toMatchObject({ amount: '12.345678901 TAO', destination });
        expect(describeMovement(movement)).toContain('Destination: recipient');
    });

    it('preserves all nine decimals, including one rao and string-encoded u64s', () => {
        const movements = getExtrinsicMovements(
            ['0', '1', '18446744073709551615'].map(amount => ({ event_name: 'Transfer', amount }))
        );
        expect(movements.map(m => m.amount)).toEqual([
            '0 TAO',
            '0.000000001 TAO',
            '18,446,744,073.709551615 TAO',
        ]);
    });

    it('marks already imprecise JSON numbers as approximate', () => {
        expect(getExtrinsicMovements([{ event_name: 'Transfer', amount: 1e18 }])[0].amount).toBe(
            '≈ 1,000,000,000 TAO'
        );
    });

    it.each([null, undefined, true, -1, NaN, Infinity, 'invalid', '1.5'])(
        'ignores invalid amounts (%s)',
        value => {
            expect(getExtrinsicMovements([{ event_name: 'Transfer', amount: value }])).toEqual([]);
        }
    );

    it('shows executed TAO to alpha and alpha to TAO without subtracting fees twice', () => {
        expect(getExtrinsicMovements([added, removed])).toMatchObject([
            {
                label: 'Add stake',
                from: '2.5 TAO',
                to: '125 SN1',
                destination: coldkey,
                destinationLabel: 'Coldkey',
                hotkeys: [{ address: hotkey, label: 'Hotkey' }],
            },
            {
                label: 'Remove stake',
                from: '125 SN1',
                to: '2.4 TAO',
                destination: coldkey,
                destinationLabel: 'Coldkey',
            },
        ]);
    });

    it('nets a partial-fill refund and excludes pool funding and fee transfers', () => {
        const events = [
            { event_name: 'Transfer', from_: coldkey, to_: 'pool', amount: 2_500_000_000 },
            { event_name: 'Transfer', from_: 'pool', to_: 'author', amount: 1_000_000 },
            { event_name: 'Transfer', from_: 'pool', to_: coldkey, amount: 500_000_000 },
            added,
        ];
        expect(getExtrinsicMovements(events)).toMatchObject([
            { label: 'Add stake', from: '2 TAO', to: '125 SN1' },
        ]);
    });

    it('excludes an unstake payout transfer without losing its net TAO output', () => {
        const events = [
            { event_name: 'Transfer', from_: 'pool', to_: coldkey, amount: 2_400_000_000 },
            removed,
        ];
        expect(getExtrinsicMovements(events)).toMatchObject([
            { label: 'Remove stake', to: '2.4 TAO' },
        ]);
    });

    it('does not consume an unrelated transfer from a previous batch item', () => {
        const events = [
            { event_name: 'Transfer', from_: coldkey, to_: destination, amount: 2_500_000_000 },
            { event_name: 'ItemCompleted' },
            added,
        ];
        expect(getExtrinsicMovements(events)).toHaveLength(2);
    });

    it('combines a cross-subnet stake transfer into its actual from/to amounts and recipient', () => {
        expect(getExtrinsicMovements(transferEvents())).toEqual([
            expect.objectContaining({
                label: 'Transfer stake',
                from: '125 SN1',
                to: '80 SN2',
                destination,
                route: 'SN1 → SN2',
            }),
        ]);
    });

    it('shows same-subnet transfers in alpha rather than mislabeling their TAO equivalent', () => {
        expect(
            getExtrinsicMovements([
                removed,
                { ...added, coldkey: destination },
                { ...transfer, destination_netuid: 1 },
            ])
        ).toMatchObject([{ from: '125 SN1', to: '125 SN1', destination, route: 'SN1 → SN1' }]);
    });

    it('collapses intermediate TAO credited straight to a stake-transfer recipient', () => {
        const events = transferEvents();
        events.splice(0, 0, {
            event_name: 'Transfer',
            from_: 'origin-pool',
            to_: destination,
            amount: 2_400_000_000,
        });
        events.splice(2, 0, {
            event_name: 'Transfer',
            from_: destination,
            to_: 'destination-pool',
            amount: 2_400_000_000,
        });
        expect(getExtrinsicMovements(events)).toMatchObject([
            {
                label: 'Transfer stake',
                from: '125 SN1',
                to: '80 SN2',
                destination,
            },
        ]);
    });

    it('does not borrow a missing stake leg from a previous batch item', () => {
        const movements = getExtrinsicMovements([
            removed,
            { event_name: 'ItemCompleted' },
            transfer,
        ]);
        expect(movements).toHaveLength(2);
        expect(movements[1].from).toBeUndefined();
        expect(movements[1].amount).toBe('2.4 TAO equivalent');
    });

    it('matches stake moves by destination hotkey', () => {
        expect(
            getExtrinsicMovements([
                removed,
                { ...added, hotkey: 'new-validator' },
                {
                    event_name: 'StakeMoved',
                    coldkey,
                    origin_hotkey: hotkey,
                    destination_hotkey: 'new-validator',
                    origin_netuid: 1,
                    destination_netuid: 1,
                    tao_moved: 2_400_000_000,
                },
            ])
        ).toMatchObject([
            {
                label: 'Move stake',
                hotkeys: [
                    { address: hotkey, label: 'Origin hotkey' },
                    { address: 'new-validator', label: 'Destination hotkey' },
                ],
                from: '125 SN1',
                to: '125 SN1',
            },
        ]);
    });

    it('does not reuse legs across batch transfers or consume unrelated stake events', () => {
        const events = [
            { ...added, coldkey: 'someone-else' },
            ...transferEvents(),
            { ...transfer, destination_coldkey: 'another-recipient' },
        ];
        const movements = getExtrinsicMovements(events);
        expect(movements).toHaveLength(3);
        expect(movements[0].label).toBe('Add stake');
        expect(movements[1].to).toBe('80 SN2');
        expect(movements[2]).toMatchObject({
            amount: '2.4 TAO equivalent',
            destination: 'another-recipient',
        });
        expect(movements[2].to).toBeUndefined();
    });

    it('supports historical root stake and leaves missing dynamic alpha amounts unknown', () => {
        expect(getExtrinsicMovements([{ ...added, netuid: 0, alpha: null }])[0]).toMatchObject({
            from: '2.5 TAO',
            to: '2.5 TAO (Root)',
        });
        expect(getExtrinsicMovements([{ ...added, alpha: null }])[0].to).toBeUndefined();
    });

    it('does not invent completed transfers for failed extrinsics', () => {
        expect(getExtrinsicMovements([{ event_name: 'ExtrinsicFailed' }])).toEqual([]);
    });
});

describe('set price limits', () => {
    const call = (call_function: string, args: Record<string, string>) => ({
        call_module: 'SubtensorModule',
        call_function,
        call_args: Object.entries(args).map(([name, value]) => ({ name, value, type_: 'u64' })),
    });

    it.each(['add_stake_limit', 'remove_stake_limit', 'remove_stake_full_limit'])(
        'formats %s limits in TAO per subnet token',
        name => {
            expect(
                getExtrinsicPriceLimit(call(name, { netuid: '1', limit_price: '22345678' }))
            ).toBe('0.0223 TAO/SN1');
        }
    );

    it.each(['swap_stake_limit', 'transfer_stake_limit', 'move_stake_limit'])(
        'formats %s relative limits in destination/source units',
        name => {
            expect(
                getExtrinsicPriceLimit(
                    call(name, {
                        origin_netuid: '1',
                        destination_netuid: '2',
                        limit_price: '600000000',
                    })
                )
            ).toBe('0.6000 SN2/SN1');
            expect(
                getExtrinsicPriceLimit(
                    call(name, {
                        origin_netuid: '1',
                        destination_netuid: '0',
                        limit_price: '20000000',
                    })
                )
            ).toBe('0.0200 TAO/SN1');
        }
    );

    it('preserves an explicitly set zero limit', () => {
        expect(
            getExtrinsicPriceLimit(call('remove_stake_limit', { netuid: '1', limit_price: '0' }))
        ).toBe('0.0000 TAO/SN1');
    });

    it('does not invent limits or apply nested batch limits to unrelated movements', () => {
        expect(getExtrinsicPriceLimit(call('add_stake', { netuid: '1' }))).toBeUndefined();
        expect(
            getExtrinsicPriceLimit(call('add_stake_limit', { netuid: '1', limit_price: 'invalid' }))
        ).toBeUndefined();
        expect(
            getExtrinsicPriceLimit(call('add_stake_limit', { limit_price: '22345678' }))
        ).toBeUndefined();
        expect(
            getExtrinsicPriceLimit({
                ...call('batch_all', { netuid: '1', limit_price: '22345678' }),
                call_module: 'Utility',
            })
        ).toBeUndefined();
    });
});
