import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAddressLabelsServer } from '@/lib/tao-api-service';
import { getAddressLabelName } from '@/lib/address-label-name';
import type { AddressLabel } from '@/lib/address-labels';

vi.mock('@/lib/tao-api-service', () => ({ fetchAddressLabelsServer: vi.fn() }));

const HOTKEY = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const label = (name: string): AddressLabel => ({
    address: HOTKEY,
    label: name,
    kind: 'identity',
    slug: '',
    image: '',
    url: '',
    source: 'validator_identity',
    netuid: -1,
});

beforeEach(() => {
    vi.mocked(fetchAddressLabelsServer).mockReset();
});

describe('getAddressLabelName', () => {
    it('returns the label of the address', async () => {
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([label(' Opentensor Foundation ')]);
        await expect(getAddressLabelName(HOTKEY)).resolves.toBe('Opentensor Foundation');
        expect(fetchAddressLabelsServer).toHaveBeenCalledWith([HOTKEY]);
    });

    it('returns undefined for an unlabelled address or a blank label', async () => {
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([]);
        await expect(getAddressLabelName(HOTKEY)).resolves.toBeUndefined();
        vi.mocked(fetchAddressLabelsServer).mockResolvedValue([label('   ')]);
        await expect(getAddressLabelName(HOTKEY)).resolves.toBeUndefined();
    });
});
