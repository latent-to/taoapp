import { beforeEach, describe, expect, it, vi } from 'vitest';
import { headers } from 'next/headers';
import { requestOrigin } from '../request-origin';

vi.mock('next/headers', () => ({ headers: vi.fn() }));

const withHeaders = (values: Record<string, string>) =>
    vi.mocked(headers).mockResolvedValue(new Headers(values) as never);

describe('requestOrigin', () => {
    beforeEach(() => vi.clearAllMocks());

    it.each([
        ['www.tao.app', 'https://www.tao.app'],
        ['pr-1813.tao.app', 'https://pr-1813.tao.app'],
        ['staging.tao.app', 'https://staging.tao.app'],
        ['localhost:3000', 'http://localhost:3000'],
        ['127.0.0.1:3010', 'http://127.0.0.1:3010'],
    ])('serves %s from itself', async (host, origin) => {
        withHeaders({ host });
        await expect(requestOrigin()).resolves.toBe(origin);
    });

    it('prefers the forwarded host and takes the first of several', async () => {
        withHeaders({ host: 'frontend.svc:3000', 'x-forwarded-host': 'pr-1813.tao.app, proxy' });
        await expect(requestOrigin()).resolves.toBe('https://pr-1813.tao.app');
    });

    it.each(['evil.example.com', 'tao.app.example.com', 'nottao.app', ''])(
        'does not echo a foreign host (%s)',
        async host => {
            withHeaders(host ? { host } : {});
            await expect(requestOrigin()).resolves.toBe('https://www.tao.app');
        }
    );
});
