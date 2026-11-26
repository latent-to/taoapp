import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataError } from '@/lib/data-error';
import { fetchSubnetAbout, fetchSubnetIdentityChanges } from '@/lib/tao-api-service';
import { loadIdentityChanges, loadSubnetAbout } from '@/lib/subnet-page-about';

vi.mock('@/lib/tao-api-service', () => ({
    fetchSubnetAbout: vi.fn(),
    fetchSubnetIdentityChanges: vi.fn(),
}));

const about = { title: 'PTN' };
const changes = [{ block: 7991477, netuid: 8, sn_name: 'Vanta', sn_info: {} }];

beforeEach(() => {
    vi.mocked(fetchSubnetAbout).mockReset();
    vi.mocked(fetchSubnetIdentityChanges).mockReset();
    vi.mocked(fetchSubnetAbout).mockResolvedValue(about as never);
    vi.mocked(fetchSubnetIdentityChanges).mockResolvedValue(changes);
});

describe('subnet page about reads', () => {
    it.each([0, -1, 257, 1.5])('skips netuid %s', async netuid => {
        await expect(loadSubnetAbout(netuid)).resolves.toEqual({ status: 'ready', data: null });
        await expect(loadIdentityChanges(netuid)).resolves.toEqual({ status: 'ready', data: [] });
        expect(fetchSubnetAbout).not.toHaveBeenCalled();
        expect(fetchSubnetIdentityChanges).not.toHaveBeenCalled();
    });

    it.each([1, 256])('loads netuid %s', async netuid => {
        await expect(loadSubnetAbout(netuid)).resolves.toEqual({ status: 'ready', data: about });
        await expect(loadIdentityChanges(netuid)).resolves.toEqual({
            status: 'ready',
            data: changes,
        });
        expect(fetchSubnetAbout).toHaveBeenCalledWith(netuid);
        expect(fetchSubnetIdentityChanges).toHaveBeenCalledWith(netuid);
    });

    it('keeps a failed read distinct from a miss', async () => {
        const failure = new DataError('down', { kind: 'http', source: 'subnet about' });
        const timedOut = new DataError('slow', {
            kind: 'timeout',
            source: 'subnet identity changes',
        });
        vi.mocked(fetchSubnetAbout).mockRejectedValue(failure);
        vi.mocked(fetchSubnetIdentityChanges).mockRejectedValue(timedOut);
        await expect(loadSubnetAbout(8)).resolves.toEqual({
            status: 'error',
            message: 'Something went wrong.',
        });
        await expect(loadIdentityChanges(8)).resolves.toEqual({
            status: 'error',
            message: "This isn't loading right now.",
        });
    });
});
