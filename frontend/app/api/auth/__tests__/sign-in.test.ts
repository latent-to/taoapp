// @vitest-environment node
import { NextRequest } from 'next/server';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { authApiFetch, verifyAccessToken } from '@/lib/auth';
import { GET as start } from '../nonce/[address]/route';
import { POST as verify } from '../verify/route';

// Read once, when lib/auth loads.
const JWT_SECRET = vi.hoisted(() => {
    const secret = 'site-and-api-jwt-secret';
    vi.stubEnv('JWT_SECRET', secret);
    return secret;
});
afterAll(() => {
    vi.unstubAllEnvs();
});

const posthog = vi.hoisted(() => ({ capture: vi.fn(), identify: vi.fn(), shutdown: vi.fn() }));
vi.mock('@/lib/posthog-server', () => ({ getPostHogClient: () => posthog }));

const ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const MESSAGE = 'tao.app wants you to sign in with your Substrate account:\n' + ADDRESS;
const params = { params: Promise.resolve({ address: ADDRESS }) };

afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const verifyRequest = (body: object) =>
    new NextRequest('https://tao.app/api/auth/verify', {
        method: 'POST',
        body: JSON.stringify(body),
    });

describe('wallet sign-in on the site', () => {
    it('asks the API for the sign-in message of the host the visitor is on', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ message: MESSAGE, token: 't' }));
        vi.stubGlobal('fetch', fetch);

        const response = await start(
            new NextRequest(`https://tao.app/api/auth/nonce/${ADDRESS}`, {
                headers: { host: 'pr-1731.tao.app' },
            }),
            params
        );

        expect(await response.json()).toEqual({ message: MESSAGE, token: 't' });
        expect(fetch.mock.calls[0][0]).toMatch(new RegExp(`/api/auth/nonce/${ADDRESS}$`));
        const headers = new Headers(fetch.mock.calls[0][1].headers);
        expect(headers.get('X-Sign-In-Site')).toBe('pr-1731.tao.app');
        // A server-side Origin would be checked by the gateway against the key's browser origins.
        expect(headers.has('Origin')).toBe(false);
    });

    it('passes on the API refusing a site', async () => {
        const logged = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.stubGlobal(
            'fetch',
            vi
                .fn()
                .mockResolvedValue(
                    Response.json(
                        { detail: 'Sign-in is not allowed from this site' },
                        { status: 403 }
                    )
                )
        );
        const response = await start(
            new NextRequest(`https://tao.app/api/auth/nonce/${ADDRESS}`, {
                headers: { host: 'preview.example:3000' },
            }),
            params
        );
        expect(response.status).toBe(403);
        expect((await response.json()).detail).toBe('Sign-in is not allowed from this site');
        const headers = new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers);
        expect(headers.get('X-Sign-In-Site')).toBe('preview.example:3000');
        expect(logged).toHaveBeenCalledExactlyOnceWith(
            'Sign-in refused for site',
            'preview.example:3000'
        );
        logged.mockRestore();
    });

    it.each(['Headers', 'tuples'])(
        'keeps sign-in headers supplied as %s along with the API defaults',
        async shape => {
            const fetch = vi.fn().mockResolvedValue(Response.json({}));
            vi.stubGlobal('fetch', fetch);
            vi.stubEnv('TAO_API_KEY', 'test-api-key');
            try {
                const entries: [string, string][] = [['X-Sign-In-Site', 'pr-1731.tao.app']];
                const headers = shape === 'Headers' ? new Headers(entries) : entries;

                await authApiFetch(`/nonce/${ADDRESS}`, { method: 'GET', headers });

                const sent = new Headers(fetch.mock.calls[0][1].headers);
                expect(sent.get('X-Sign-In-Site')).toBe('pr-1731.tao.app');
                expect(sent.get('Content-Type')).toBe('application/json');
                expect(sent.get('X-API-Key')).toBe('test-api-key');
            } finally {
                vi.unstubAllEnvs();
            }
        }
    );

    const signedIn = (token: string, address = ADDRESS) =>
        Response.json({
            success: true,
            address,
            token,
            issued_at: '2026-10-10T18:00:00+00:00',
            expires_at: '2026-10-17T18:00:00+00:00',
        });
    const accessToken = (secret: string) =>
        jwt.sign({ address: ADDRESS, token_type: 'access' }, secret, { expiresIn: '7d' });

    it('keeps the access token the API issued in the session cookie', async () => {
        const token = accessToken(JWT_SECRET);
        const fetch = vi.fn().mockResolvedValue(signedIn(token));
        vi.stubGlobal('fetch', fetch);
        const body = { address: ADDRESS, message: MESSAGE, signature: '0x01', token: 't' };

        const response = await verify(verifyRequest(body));

        expect(response.status).toBe(200);
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(body);
        expect(response.cookies.get('auth_token')?.value).toBe(token);
        // The token is in the cookie only, never in the page's reach.
        expect(await response.json()).not.toHaveProperty('token');
    });

    it('refuses a token signed with another JWT_SECRET than the site reads it with', async () => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(signedIn(accessToken('another-jwt-secret')))
        );

        const response = await verify(
            verifyRequest({ address: ADDRESS, message: MESSAGE, signature: '0x01', token: 't' })
        );

        expect(response.status).toBe(500);
        expect((await response.json()).detail).toBe('Authentication failed');
        expect(response.cookies.get('auth_token')).toBeUndefined();
        expect(logged.mock.calls[0][0]).toContain('JWT_SECRET');
        logged.mockRestore();
    });

    it.each([
        ['nonce', { address: ADDRESS, token_type: 'nonce' }],
        ['missing type', { address: ADDRESS }],
        ['wrong type', { address: ADDRESS, token_type: 'refresh' }],
        ['missing address', { token_type: 'access' }],
        ['non-string address', { address: 42, token_type: 'access' }],
        ['empty address', { address: '', token_type: 'access' }],
    ])('refuses a token with %s even with the right secret', async (_, claims) => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        const token = jwt.sign(claims, JWT_SECRET, { expiresIn: '7d' });
        expect(verifyAccessToken(token)).toBeNull();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(signedIn(token)));

        const response = await verify(
            verifyRequest({ address: ADDRESS, message: MESSAGE, signature: '0x01', token: 't' })
        );

        expect(response.status).toBe(500);
        expect(response.cookies.get('auth_token')).toBeUndefined();
        expect(posthog.capture).not.toHaveBeenCalled();
        expect(posthog.identify).not.toHaveBeenCalled();
        logged.mockRestore();
    });

    it.each([
        ['another account', { address: 'another-account', token_type: 'access' }],
        ['expired', { address: ADDRESS, token_type: 'access', exp: 1 }],
    ])('sets no cookie or analytics for an %s token', async (_, claims) => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(signedIn(jwt.sign(claims, JWT_SECRET))));

        const response = await verify(
            verifyRequest({ address: ADDRESS, message: MESSAGE, signature: '0x01', token: 't' })
        );

        expect(response.status).toBe(500);
        expect(response.cookies.get('auth_token')).toBeUndefined();
        expect(posthog.capture).not.toHaveBeenCalled();
        expect(posthog.identify).not.toHaveBeenCalled();
        logged.mockRestore();
    });

    it('uses the signed address for the response and analytics', async () => {
        const token = accessToken(JWT_SECRET);
        expect(verifyAccessToken(token)?.address).toBe(ADDRESS);
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(signedIn(token, 'untrusted-response-address'))
        );

        const response = await verify(
            verifyRequest({ address: ADDRESS, message: MESSAGE, signature: '0x01', token: 't' })
        );

        expect(response.status).toBe(200);
        expect((await response.json()).address).toBe(ADDRESS);
        expect(response.cookies.get('auth_token')?.value).toBe(token);
        expect(posthog.capture).toHaveBeenCalledWith({
            distinctId: ADDRESS,
            event: 'auth_login_success',
            properties: { wallet_address: ADDRESS, source: 'api' },
        });
        expect(posthog.identify).toHaveBeenCalledWith({
            distinctId: ADDRESS,
            properties: { wallet_address: ADDRESS },
        });
    });

    it('sets no cookie when the API refuses the sign-in', async () => {
        vi.stubGlobal(
            'fetch',
            vi
                .fn()
                .mockResolvedValue(
                    Response.json({ detail: 'Sign-in already used' }, { status: 401 })
                )
        );

        const response = await verify(
            verifyRequest({ address: ADDRESS, message: MESSAGE, signature: '0x01', token: 't' })
        );

        expect(response.status).toBe(401);
        expect((await response.json()).detail).toBe('Sign-in already used');
        expect(response.cookies.get('auth_token')).toBeUndefined();
    });

    it('refuses a bare nonce before asking the API', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);

        const response = await verify(
            verifyRequest({ address: ADDRESS, nonce: 'abc', signature: '0x01', token: 't' })
        );

        expect(response.status).toBe(400);
        expect(fetch).not.toHaveBeenCalled();
    });
});
