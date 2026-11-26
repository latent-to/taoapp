import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ValidatorSelectorModal } from '../ValidatorSelectorModal';
import { fetchValidatorStakes } from '@/lib/tao-api-service';
const TAOAPP_HOTKEY = '5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj';

vi.mock('@/lib/tao-api-service', () => ({ fetchValidatorStakes: vi.fn() }));
vi.mock('@/lib/subtensor-utils', () => ({
    useTaoappValidatorAddress: () => ({
        data: '5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj',
    }),
}));
vi.mock('@/components/CopyButton', () => ({ CopyButton: () => null }));
const labels = vi.hoisted(() => new Map<string, { label: string }>());
// AddressNameTag reads the label through react-query; stand in for it here.
vi.mock('@/components/ui/address-name-tag', () => ({
    AddressNameTag: ({ address }: { address: string }) =>
        labels.has(address) ? <span>{labels.get(address)!.label}</span> : null,
}));

const validators = [
    { hotkey: 'high-apy', name: 'High APY', apy: 90 },
    { hotkey: 'high-total', name: 'High Total Stake', apy: 80 },
    { hotkey: 'largest-balance', name: '5Largest...balance', apy: 1 },
    { hotkey: 'small-balance', name: 'Small Balance', apy: 0 },
    { hotkey: 'other-taoapp', name: 'TAO.app Other', apy: 95 },
    { hotkey: TAOAPP_HOTKEY, name: 'TAO.app', apy: 0 },
];

const defaultProps = {
    validators,
    netuid: 1,
    selectedValidator: 'high-total',
    onValidatorChange: vi.fn(),
    isLoading: false,
    sortBy: 'myStake' as const,
    userStakes: new Map([
        ['largest-balance', 100],
        ['high-total', 20],
        ['small-balance', 0.001],
    ]),
};

const visibleNames = () =>
    within(screen.getByRole('dialog'))
        .getAllByRole('button')
        .filter(row => row.tagName === 'DIV')
        .map(
            row => within(row).getByText(text => validators.some(v => v.name === text)).textContent
        );

beforeEach(() => {
    vi.clearAllMocks();
    labels.clear();
    vi.mocked(fetchValidatorStakes).mockResolvedValue(
        validators.map(v => ({
            hotkey: v.hotkey,
            name: v.name,
            netuid: 1,
            stake: v.hotkey === 'high-total' ? 10000 : v.hotkey === 'small-balance' ? 0.001 : 100,
        }))
    );
});

afterEach(cleanup);

describe('ValidatorSelectorModal personal stake sorting', () => {
    it('switches between APY, total stake, and personal stake sorting in both directions without changing selection', async () => {
        render(<ValidatorSelectorModal {...defaultProps} />);
        fireEvent.click(screen.getByRole('button'));
        await waitFor(() => expect(visibleNames()).toHaveLength(6));

        fireEvent.click(screen.getByRole('button', { name: 'Sort by APY descending' }));
        expect(visibleNames()).toEqual([
            'TAO.app Other',
            'High APY',
            'High Total Stake',
            '5Largest...balance',
            'Small Balance',
            'TAO.app',
        ]);

        fireEvent.click(screen.getByRole('button', { name: 'Sort by APY ascending' }));
        expect(visibleNames()).toEqual([
            'Small Balance',
            'TAO.app',
            '5Largest...balance',
            'High Total Stake',
            'High APY',
            'TAO.app Other',
        ]);

        fireEvent.click(screen.getByRole('button', { name: 'Sort by Stake descending' }));
        expect(visibleNames()).toEqual([
            'High Total Stake',
            '5Largest...balance',
            'TAO.app',
            'TAO.app Other',
            'High APY',
            'Small Balance',
        ]);

        fireEvent.click(screen.getByRole('button', { name: 'Sort by Stake ascending' }));
        expect(visibleNames()).toEqual([
            'Small Balance',
            '5Largest...balance',
            'TAO.app',
            'TAO.app Other',
            'High APY',
            'High Total Stake',
        ]);

        fireEvent.click(screen.getByRole('button', { name: 'Sort by My Stake descending' }));
        expect(visibleNames()).toEqual([
            '5Largest...balance',
            'High Total Stake',
            'Small Balance',
            'TAO.app',
            'TAO.app Other',
            'High APY',
        ]);

        fireEvent.click(screen.getByRole('button', { name: 'Sort by My Stake ascending' }));
        expect(visibleNames()).toEqual([
            'TAO.app',
            'TAO.app Other',
            'High APY',
            'Small Balance',
            'High Total Stake',
            '5Largest...balance',
        ]);
        expect(defaultProps.onValidatorChange).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { pressed: true })).toHaveTextContent('High Total Stake');

        fireEvent.change(screen.getByPlaceholderText('Search by name or hotkey...'), {
            target: { value: 'balance' },
        });
        expect(visibleNames()).toEqual(['Small Balance', '5Largest...balance']);
    });

    it('sorts by subnet alpha balance, keeping dust above zero and 5CoZ first among zero balances', async () => {
        render(<ValidatorSelectorModal {...defaultProps} />);
        fireEvent.click(screen.getByRole('button'));

        await waitFor(() =>
            expect(visibleNames()).toEqual([
                '5Largest...balance',
                'High Total Stake',
                'Small Balance',
                'TAO.app',
                'TAO.app Other',
                'High APY',
            ])
        );

        const selectedRow = within(screen.getByRole('dialog')).getByRole('button', {
            pressed: true,
        });
        expect(within(selectedRow).getByText('High Total Stake')).toBeInTheDocument();
        expect(within(selectedRow).getByText('Selected')).toBeInTheDocument();

        fireEvent.change(screen.getByPlaceholderText('Search by name or hotkey...'), {
            target: { value: 'balance' },
        });
        expect(visibleNames()).toEqual(['5Largest...balance', 'Small Balance']);
    });

    it('ranks 5CoZ normally when it has stake and updates when the subnet balances change', async () => {
        const { rerender } = render(<ValidatorSelectorModal {...defaultProps} />);
        fireEvent.click(screen.getByRole('button'));
        await waitFor(() => expect(visibleNames()).toHaveLength(6));

        rerender(
            <ValidatorSelectorModal
                {...defaultProps}
                netuid={2}
                userStakes={
                    new Map([
                        ['high-apy', 50],
                        [TAOAPP_HOTKEY, 10],
                        ['largest-balance', 5],
                    ])
                }
            />
        );

        await waitFor(() =>
            expect(visibleNames()).toEqual([
                'High APY',
                'TAO.app',
                '5Largest...balance',
                'TAO.app Other',
                'High Total Stake',
            ])
        );
        expect(fetchValidatorStakes).toHaveBeenLastCalledWith(2);
    });

    it('tags unnamed validators with their account label and leaves named ones alone', async () => {
        labels.set('largest-balance', { label: 'Big Exchange' });
        labels.set('high-total', { label: 'Should not show' });
        render(<ValidatorSelectorModal {...defaultProps} selectedValidator="largest-balance" />);
        // The trigger shows the label beside the truncated hotkey
        expect(screen.getByText('Big Exchange')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button'));
        await waitFor(() => expect(visibleNames()).toHaveLength(6));

        const dialog = within(screen.getByRole('dialog'));
        const unnamedRow = dialog
            .getByText('5Largest...balance')
            .closest<HTMLElement>('[role="button"]')!;
        expect(within(unnamedRow).getByText('Big Exchange')).toBeInTheDocument();
        expect(dialog.queryByText('Should not show')).toBeNull();
    });

    it('keeps 5CoZ first and visible with no personal stake or total-stake data', async () => {
        vi.mocked(fetchValidatorStakes).mockResolvedValue([]);
        render(<ValidatorSelectorModal {...defaultProps} userStakes={new Map()} />);
        fireEvent.click(screen.getByRole('button'));

        await waitFor(() => expect(visibleNames()).toEqual(['TAO.app', 'High Total Stake']));
    });

    it('includes owned hotkeys missing from both validator feeds and can select them', async () => {
        const ownedHotkey = '5MissingFromValidatorFeeds123456';
        const props = {
            ...defaultProps,
            userStakes: new Map([...defaultProps.userStakes, [ownedHotkey, 500]]),
        };
        const { rerender } = render(<ValidatorSelectorModal {...props} />);
        fireEvent.click(screen.getByRole('button'));

        const ownedRow = await screen.findByRole('button', { name: /5Missi\.\.\.123456/ });
        const rows = within(screen.getByRole('dialog'))
            .getAllByRole('button')
            .filter(row => row.tagName === 'DIV');
        expect(rows[0]).toBe(ownedRow);
        expect(within(ownedRow).getByText('500.00')).toBeInTheDocument();
        fireEvent.click(ownedRow);
        expect(defaultProps.onValidatorChange).toHaveBeenLastCalledWith(ownedHotkey);

        rerender(<ValidatorSelectorModal {...props} selectedValidator={ownedHotkey} />);
        fireEvent.click(screen.getByRole('button'));
        const selectedRow = within(screen.getByRole('dialog')).getByRole('button', {
            pressed: true,
        });
        expect(within(selectedRow).getByText('5Missi...123456')).toBeInTheDocument();
        expect(within(selectedRow).getByText('Selected')).toBeInTheDocument();
    });

    it('keeps low-stake TAO.app validators in a tao.app search', async () => {
        const renamed = validators.map(v =>
            v.hotkey === TAOAPP_HOTKEY ? { ...v, name: 'Latent Holdings' } : v
        );
        vi.mocked(fetchValidatorStakes).mockResolvedValue(
            renamed.map(v => ({
                hotkey: v.hotkey,
                name: v.name,
                netuid: 1,
                stake: v.hotkey === TAOAPP_HOTKEY ? 0.001 : 100,
            }))
        );
        render(
            <ValidatorSelectorModal
                {...defaultProps}
                validators={renamed}
                sortBy={undefined}
                userStakes={undefined}
            />
        );
        fireEvent.click(screen.getByRole('button'));
        await waitFor(() => expect(visibleNames()).not.toContain('Latent Holdings'));

        fireEvent.change(screen.getByPlaceholderText('Search by name or hotkey...'), {
            target: { value: 'tao.app' },
        });

        const names = within(screen.getByRole('dialog'))
            .getAllByRole('button')
            .filter(row => row.tagName === 'DIV')
            .map(row => row.textContent ?? '');
        expect(names.some(name => name.includes('TAO.app Other'))).toBe(true);
        expect(names.some(name => name.includes('Latent Holdings'))).toBe(true);
        expect(names.some(name => name.includes('High APY'))).toBe(false);
    });

    it('keeps hiding low-stake validators for other searches', async () => {
        render(
            <ValidatorSelectorModal {...defaultProps} sortBy={undefined} userStakes={undefined} />
        );
        fireEvent.click(screen.getByRole('button'));
        await waitFor(() => expect(visibleNames()).not.toContain('Small Balance'));

        fireEvent.change(screen.getByPlaceholderText('Search by name or hotkey...'), {
            target: { value: 'small' },
        });
        expect(screen.queryByText('Small Balance')).not.toBeInTheDocument();
        expect(screen.getByText('No validators match your search')).toBeInTheDocument();
    });

    it('preserves the existing APY ordering for other callers', async () => {
        render(<ValidatorSelectorModal {...defaultProps} sortBy={undefined} />);
        fireEvent.click(screen.getByRole('button'));

        await waitFor(() =>
            expect(visibleNames()).toEqual([
                'High Total Stake',
                'TAO.app Other',
                'High APY',
                'TAO.app',
                '5Largest...balance',
            ])
        );
    });
});
