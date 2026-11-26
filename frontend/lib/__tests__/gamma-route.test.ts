// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';

import { GET } from '@/app/api/v1/[...path]/route';

afterEach(() => vi.unstubAllGlobals());

it('forwards only the five exact Gamma read paths through the Next API proxy', async () => {
    const fetchMock = vi.fn(async () => Response.json({ sample: true }));
    vi.stubGlobal('fetch', fetchMock);
    for (const path of ['services', 'deposits', 'deposit', 'quote', 'history']) {
        const response = await GET(
            new NextRequest(`http://localhost/api/v1/gamma/${path}?netuid=594`),
            { params: Promise.resolve({ path: ['gamma', path] }) }
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ sample: true });
        expect(fetchMock).toHaveBeenLastCalledWith(
            expect.stringContaining(`/api/v1/gamma/${path}?netuid=594`),
            expect.any(Object)
        );
    }
    for (const path of [
        ['gamma'],
        ['gamma', 'spend'],
        ['gamma', 'quote', 'extra'],
        ['gamma', 'Services'],
    ]) {
        const response = await GET(new NextRequest('http://localhost/api/v1/gamma'), {
            params: Promise.resolve({ path }),
        });
        expect(response.status).toBe(403);
    }
    expect(fetchMock).toHaveBeenCalledTimes(5);
});
