import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '../route';

afterEach(() => {
    vi.unstubAllGlobals();
});
const path = (suffix: string[] = []) => ({
    params: Promise.resolve({ path: ['address', 'labels', ...suffix] }),
});

describe('address label proxy', () => {
    it('forwards public search without a wallet session', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValue(Response.json([{ address: 'address', label: 'label' }]));
        vi.stubGlobal('fetch', fetch);
        const response = await GET(
            new NextRequest('http://localhost/api/beta/address/labels/search?q=treasury'),
            path(['search'])
        );
        expect(response.status).toBe(200);
        expect(fetch.mock.calls[0][0]).toContain('/api/beta/address/labels/search?q=treasury');
        expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
    });
    it('requires a session before forwarding suggestions', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        const response = await POST(
            new NextRequest('http://localhost/api/beta/address/labels/suggestions', {
                method: 'POST',
                body: '{}',
            }),
            path(['suggestions'])
        );
        expect(response.status).toBe(401);
        expect(fetch).not.toHaveBeenCalled();
    });
    it('forwards the cookie as a bearer token for backend validation', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValue(Response.json({ id: 'id', status: 'pending' }, { status: 201 }));
        vi.stubGlobal('fetch', fetch);
        const response = await POST(
            new NextRequest('http://localhost/api/beta/address/labels/suggestions', {
                method: 'POST',
                headers: { cookie: 'auth_token=token' },
                body: '{"label":"Treasury"}',
            }),
            path(['suggestions'])
        );
        expect(response.ok).toBe(true);
        expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer token');
        expect(fetch.mock.calls[0][1].body).toBe('{"label":"Treasury"}');
    });
});
