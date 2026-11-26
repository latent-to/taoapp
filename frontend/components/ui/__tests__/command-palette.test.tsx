import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from '../command-palette';
import { TAO_APP_PARENT_HOTKEY, TAO_APP_VALIDATORS } from '@/lib/constants';
import type { AddressLabel } from '@/lib/address-labels';
import type { SubnetScreenerItem } from '@/types';

const mocks = vi.hoisted(() => ({ push: vi.fn(), search: vi.fn(), getIdentity: vi.fn(), api: {} }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/lib/address-labels', () => ({ searchAddressLabels: mocks.search }));
vi.mock('@/hooks/use-subtensor-api', () => ({ useSubtensorApi: () => ({ api: mocks.api }) }));
vi.mock('@/hooks/use-subnet-identities', () => ({
    useSubnetIdentities: () => ({ getIdentity: mocks.getIdentity }),
}));
vi.mock('@/components/ui/subnet-logo', () => ({
    SubnetLogo: ({ netuid }: { netuid: number }) => <span data-testid={`logo-${netuid}`} />,
}));
vi.mock('@/components/ui/address-avatar', () => ({
    AddressAvatar: ({ label }: { label?: AddressLabel }) => (
        <span data-testid="avatar" data-kind={label?.kind} />
    ),
}));

const address = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const subnets = [
    { netuid: 7, subnet_name: 'Old name', owner_coldkey: address, owner_hotkey: '' },
] as SubnetScreenerItem[];

function makeLabel(label: string, overrides: Partial<AddressLabel> = {}): AddressLabel {
    return {
        address,
        label,
        kind: 'exchange',
        slug: '',
        image: '',
        url: '',
        source: 'curated',
        netuid: -1,
        ...overrides,
    };
}

describe('label and on-chain identity search', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.search.mockResolvedValue([]);
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Chain identity' });
    });
    it('shows label and full address together and opens the portfolio', async () => {
        mocks.search.mockResolvedValue([makeLabel('Exchange treasury')]);
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Exchange' } });
        const result = await screen.findByRole('button', { name: /Exchange treasury/ });
        expect(result).toHaveTextContent(address);
        expect(result).toHaveTextContent('Public address label · View portfolio');
        expect(within(result).getByTestId('avatar')).toHaveAttribute('data-kind', 'exchange');
        fireEvent.click(result);
        expect(mocks.push).toHaveBeenCalledWith(`/portfolio/${address}`);
    });
    it('opens a validator identity match on the validator page', async () => {
        mocks.search.mockResolvedValue([
            makeLabel('Round Table', { kind: 'validator', source: 'validator_identity' }),
        ]);
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Round' } });
        const result = await screen.findByRole('button', { name: /Round Table/ });
        expect(result).toHaveTextContent('Validator identity · View validator');
        fireEvent.click(result);
        expect(mocks.push).toHaveBeenCalledWith(`/validator/${address}`);
    });
    it('describes a subnet owner by its subnet and shows the subnet logo', async () => {
        mocks.search.mockResolvedValue([
            makeLabel('Apex owner', { kind: 'subnet_owner', source: 'subnet_owner', netuid: 1 }),
        ]);
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Apex' } });
        const result = await screen.findByRole('button', { name: /Apex owner/ });
        expect(result).toHaveTextContent('Subnet 1 owner · View portfolio');
        expect(within(result).getByTestId('logo-1')).toBeInTheDocument();
        fireEvent.click(result);
        expect(mocks.push).toHaveBeenCalledWith(`/portfolio/${address}`);
    });
    it('describes an on-chain coldkey identity', async () => {
        mocks.search.mockResolvedValue([
            makeLabel('Alice', { kind: 'identity', source: 'coldkey_identity' }),
        ]);
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Alice' } });
        const result = await screen.findByRole('button', { name: /Alice/ });
        expect(result).toHaveTextContent('On-chain identity · View portfolio');
        expect(within(result).getByTestId('avatar')).toHaveAttribute('data-kind', 'identity');
    });
    it('shows a name match without adding an unrequested owner address', async () => {
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Bitmind' });
        render(<CommandPalette isOpen onClose={vi.fn()} subnets={subnets} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Bitmind' } });
        await screen.findByRole('button', { name: /Subnet 7 · View subnet/ });
        const results = screen.getAllByRole('button');
        expect(results[0]).toHaveTextContent('Bitmind');
        expect(results[0]).toHaveTextContent('Subnet 7 · View subnet');
        expect(results[0]).not.toHaveTextContent(address);
        expect(results).toHaveLength(1);
        expect(screen.getAllByTestId('logo-7')).toHaveLength(1);
        fireEvent.click(results[0]);
        expect(mocks.push).toHaveBeenCalledWith('/subnets/7');
    });
    it('opens a pasted owner address as a portfolio on Enter', async () => {
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Bitmind' });
        render(<CommandPalette isOpen onClose={vi.fn()} subnets={subnets} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: address } });
        await screen.findByRole('button', { name: /Subnet 7 owner address/ });
        expect(screen.getAllByRole('button')[0]).toHaveTextContent(address);
        fireEvent.keyDown(document, { key: 'Enter' });
        expect(mocks.push).toHaveBeenCalledWith(`/portfolio/${address}`);
    });
    it('merges database labels into owner address results without merging away the subnet', async () => {
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Bitmind' });
        mocks.search.mockResolvedValue([makeLabel('Bitmind Treasury')]);
        render(<CommandPalette isOpen onClose={vi.fn()} subnets={subnets} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Bitmind' } });
        await screen.findByRole('button', { name: /Bitmind Treasury/ });
        const results = screen.getAllByRole('button');
        expect(results).toHaveLength(2);
        expect(results[0]).toHaveTextContent('Subnet 7 · View subnet');
        expect(results[1]).toHaveTextContent('Bitmind Treasury');
        expect(results[1]).toHaveTextContent(address);
    });
    it('keeps one pasted owner address ahead of all its matching subnets', async () => {
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Bitmind' });
        const related = [...subnets, { ...subnets[0], netuid: 8 }];
        mocks.search.mockResolvedValue([makeLabel('Bitmind Treasury')]);
        render(<CommandPalette isOpen onClose={vi.fn()} subnets={related} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: address } });
        await screen.findByText('Bitmind Treasury');
        const results = screen.getAllByRole('button');
        expect(results).toHaveLength(3);
        expect(results[0]).toHaveTextContent(address);
        expect(results[1]).toHaveTextContent('Subnet 7 · View subnet');
        expect(results[2]).toHaveTextContent('Subnet 8 · View subnet');
    });
    it.each([null, undefined, { subnetName: '   ' }])(
        'keeps Root searchable when the chain returns %j',
        async identity => {
            let resolveIdentity!: (value: typeof identity) => void;
            mocks.getIdentity.mockImplementation(
                () =>
                    new Promise(resolve => {
                        resolveIdentity = resolve;
                    })
            );
            render(
                <CommandPalette
                    isOpen
                    onClose={vi.fn()}
                    subnets={[{ ...subnets[0], netuid: 0, subnet_name: 'Root' }]}
                />
            );
            fireEvent.change(screen.getByRole('textbox'), { target: { value: 'root' } });
            expect(screen.getByRole('button', { name: /Root/ })).toBeInTheDocument();
            await act(async () => resolveIdentity(identity));
            expect(screen.getByRole('button', { name: /Root/ })).toHaveTextContent('Subnet 0');
        }
    );
    it('keeps Block 7 directly after Subnet 7 without an owner row', async () => {
        render(<CommandPalette isOpen onClose={vi.fn()} subnets={subnets} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '7' } });
        await screen.findByText('Chain identity');
        const results = screen.getAllByRole('button');
        expect(results).toHaveLength(2);
        expect(results[0]).toHaveTextContent('Subnet 7');
        expect(results[1]).toHaveTextContent('Block 7');
    });
    it('does not let late labels replace the Portfolio page as the Enter destination', async () => {
        mocks.search.mockResolvedValue([makeLabel('Portfolio treasury')]);
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Portfolio' } });
        expect(screen.getAllByRole('button')[0]).toHaveTextContent('Wallet portfolio view');
        await screen.findByText('Portfolio treasury');
        expect(screen.getAllByRole('button')[0]).toHaveTextContent('Wallet portfolio view');
        fireEvent.keyDown(document, { key: 'Enter' });
        expect(mocks.push).toHaveBeenCalledWith('/portfolio');
    });
    it('preserves keyboard selection when labels arrive', async () => {
        mocks.search.mockResolvedValue([makeLabel('Validators treasury')]);
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Validators' } });
        fireEvent.keyDown(document, { key: 'ArrowDown' });
        await screen.findByText('Validators treasury');
        fireEvent.keyDown(document, { key: 'Enter' });
        expect(mocks.push).toHaveBeenCalledWith('/my-validators');
    });
    it('leaves room for all five labels when three subnet names match', async () => {
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Bitmind' });
        mocks.search.mockResolvedValue(
            Array.from({ length: 5 }, (_, index) =>
                makeLabel(`Bitmind ${index}`, { address: `5${String(index).repeat(47)}` })
            )
        );
        render(
            <CommandPalette
                isOpen
                onClose={vi.fn()}
                subnets={[...subnets, { ...subnets[0], netuid: 8 }, { ...subnets[0], netuid: 9 }]}
            />
        );
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Bitmind' } });
        await screen.findByText('Bitmind 4');
        expect(screen.getAllByRole('button')).toHaveLength(8);
        expect(screen.queryByText(/owner address/)).not.toBeInTheDocument();
    });
    it('ignores an older search that resolves after a newer query', async () => {
        let resolveOld!: (value: AddressLabel[]) => void;
        mocks.search.mockImplementation((q: string) =>
            q === 'older'
                ? new Promise(resolve => {
                      resolveOld = resolve;
                  })
                : Promise.resolve([makeLabel('New result')])
        );
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'older' } });
        await waitFor(() => expect(mocks.search).toHaveBeenCalled());
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'newer' } });
        await screen.findByText('New result');
        resolveOld([makeLabel('Old result')]);
        await waitFor(() => expect(screen.queryByText('Old result')).not.toBeInTheDocument());
        expect(screen.getByText('New result')).toBeInTheDocument();
    });
    it('preserves local results when label search fails', async () => {
        mocks.search.mockRejectedValue(new Error('offline'));
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Portfolio' } });
        expect(await screen.findByRole('status')).toHaveTextContent(
            'Address label search is unavailable'
        );
        expect(screen.getByRole('button', { name: /Portfolio/ })).toBeInTheDocument();
    });
    it('highlights the row under the pointer', () => {
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        const metrics = screen.getByRole('button', { name: /View TAO network metrics/ });
        expect(metrics).not.toHaveClass('border-primary');
        fireEvent.mouseEnter(metrics);
        expect(metrics).toHaveClass('border-primary');
    });
});

describe('page aliases', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.search.mockResolvedValue([]);
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Chain identity' });
    });
    it.each(['move', 'MOVE', 'move stake', 'transfer stake'])(
        'opens Transfer Alpha for the %s alias',
        async query => {
            render(<CommandPalette isOpen onClose={vi.fn()} />);
            fireEvent.change(screen.getByRole('textbox'), { target: { value: query } });
            const result = await screen.findByRole('button', { name: /Transfer Alpha/ });
            fireEvent.click(result);
            expect(mocks.push).toHaveBeenCalledWith('/transfer-alpha');
        }
    );
});

describe('tao.app validator search', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.search.mockResolvedValue([]);
        mocks.getIdentity.mockResolvedValue({ subnetName: 'Chain identity' });
    });

    it.each(['tao.app', 'tao app'])('lists the validators page and the parent for %s', query => {
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: query } });

        const page = screen.getByRole('button', { name: /View validator identities/ });
        const parent = screen.getByRole('button', { name: new RegExp(TAO_APP_PARENT_HOTKEY) });
        expect(page).toHaveTextContent('Validators');
        expect(parent).toHaveTextContent('Validator identity · View validator');
        expect(screen.getAllByText('Validator identity · View validator')).toHaveLength(1);
        expect(screen.getAllByRole('button')).toHaveLength(2);
    });

    it('drops child hotkey labels and keeps the parent ahead of label matches', async () => {
        const unlistedChild = '5CaLdTrZmsRRSqXtVToaSUmdNyhxa5nGp1dWDvXmvLwHbLhq';
        const listedChild = TAO_APP_VALIDATORS.find(hotkey => hotkey !== TAO_APP_PARENT_HOTKEY)!;
        const taoAppValidator = (hotkey: string) =>
            makeLabel('TAO.app', {
                address: hotkey,
                kind: 'validator',
                source: 'validator_identity',
            });
        mocks.search.mockResolvedValue([
            makeLabel('TAO.app', { kind: 'identity', source: 'coldkey_identity' }),
            taoAppValidator(listedChild),
            taoAppValidator(unlistedChild),
            taoAppValidator(TAO_APP_PARENT_HOTKEY),
        ]);
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tao.app' } });

        const coldkey = await screen.findByText('On-chain identity · View portfolio');
        const rows = screen.getAllByRole('button');
        expect(rows).toHaveLength(3);
        expect(rows[0]).toHaveTextContent('Validators');
        expect(rows[1]).toHaveTextContent(TAO_APP_PARENT_HOTKEY);
        expect(rows[2]).toContainElement(coldkey);
        expect(screen.getAllByText('Validator identity · View validator')).toHaveLength(1);
        expect(screen.queryByText(listedChild)).not.toBeInTheDocument();
        expect(screen.queryByText(unlistedChild)).not.toBeInTheDocument();
    });

    it('does not list validators while the query is still a prefix', () => {
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tao' } });
        expect(screen.queryByText('Validator identity · View validator')).not.toBeInTheDocument();
        expect(screen.queryByText(TAO_APP_PARENT_HOTKEY)).not.toBeInTheDocument();
    });

    it('opens the parent hotkey', () => {
        render(<CommandPalette isOpen onClose={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tao.app' } });
        fireEvent.click(screen.getByRole('button', { name: new RegExp(TAO_APP_PARENT_HOTKEY) }));
        expect(mocks.push).toHaveBeenCalledWith(`/validator/${TAO_APP_PARENT_HOTKEY}`);
    });
});
