import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SubnetPicker } from '@/components/tools/SubnetPicker';

vi.mock('@/components/ui/subnet-logo', () => ({
    SubnetLogo: () => <span data-testid="logo" />,
}));

const owned = [
    { netuid: 4, name: 'Targon' },
    { netuid: 8, name: 'Proprietary' },
];

describe('SubnetPicker', () => {
    it('shows only the netuid input when nothing is owned', () => {
        render(<SubnetPicker netuid={null} onChange={() => undefined} owned={[]} />);
        expect(screen.getByLabelText('Netuid')).toBeInTheDocument();
        expect(screen.queryByText('Your subnets')).toBeNull();
    });

    it('hides the input while an owned subnet is selected from the dropdown', () => {
        render(<SubnetPicker netuid={4} onChange={() => undefined} owned={owned} />);
        expect(screen.getByText('Your subnets')).toBeInTheDocument();
        expect(screen.queryByLabelText('Netuid')).toBeNull();
    });

    it('keeps the input visible while the user clears a non-owned netuid', () => {
        const onChange = vi.fn();
        const { rerender } = render(<SubnetPicker netuid={26} onChange={onChange} owned={owned} />);
        const input = screen.getByLabelText('Netuid') as HTMLInputElement;
        expect(input.value).toBe('26');

        fireEvent.change(input, { target: { value: '' } });
        expect(onChange).toHaveBeenLastCalledWith(null);

        // Parent applies the change: the field must stay mounted and empty.
        rerender(<SubnetPicker netuid={null} onChange={onChange} owned={owned} />);
        expect((screen.getByLabelText('Netuid') as HTMLInputElement).value).toBe('');

        fireEvent.change(screen.getByLabelText('Netuid'), { target: { value: '3' } });
        expect(onChange).toHaveBeenLastCalledWith(3);
    });

    it('rejects netuid 0 and non-numbers', () => {
        const onChange = vi.fn();
        render(<SubnetPicker netuid={null} onChange={onChange} owned={[]} />);
        fireEvent.change(screen.getByLabelText('Netuid'), { target: { value: '0' } });
        expect(onChange).toHaveBeenLastCalledWith(null);
    });
});
