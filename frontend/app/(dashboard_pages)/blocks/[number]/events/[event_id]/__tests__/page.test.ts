import { beforeEach, describe, expect, it, vi } from 'vitest';
import BlockEventPage from '@/app/(dashboard_pages)/blocks/[number]/events/[event_id]/page';

const { fetchEventLocation } = vi.hoisted(() => ({ fetchEventLocation: vi.fn() }));
vi.mock('@/lib/tao-api-service', () => ({ fetchEventLocation }));
vi.mock('next/navigation', () => ({
    redirect: (path: string) => {
        throw new Error(`redirect:${path}`);
    },
    notFound: () => {
        throw new Error('notFound');
    },
}));

describe('block-wide event route', () => {
    beforeEach(() => fetchEventLocation.mockReset());

    it.each([
        [2, '/blocks/6000000/extrinsics/2#event-15'],
        [65535, '/blocks/6000000/events#event-15'],
    ])('resolves extrinsic index %s', async (extrinsicIndex, path) => {
        fetchEventLocation.mockResolvedValue({ extrinsic_idx: extrinsicIndex });
        await expect(
            BlockEventPage({ params: Promise.resolve({ number: '6000000', event_id: '15' }) })
        ).rejects.toThrow(`redirect:${path}`);
        expect(fetchEventLocation).toHaveBeenCalledWith(6000000, 15);
    });

    it('returns not found for a missing event', async () => {
        fetchEventLocation.mockResolvedValue(null);
        await expect(
            BlockEventPage({ params: Promise.resolve({ number: '6000000', event_id: '15' }) })
        ).rejects.toThrow('notFound');
    });

    it('rejects invalid parameters before fetching', async () => {
        await expect(
            BlockEventPage({ params: Promise.resolve({ number: '6000000', event_id: '-1' }) })
        ).rejects.toThrow('notFound');
        expect(fetchEventLocation).not.toHaveBeenCalled();
    });
});
