import { NextRequest, NextResponse } from 'next/server';
import { checkAddress } from '@polkadot/util-crypto';
import { isHex } from '@polkadot/util';
import { z } from 'zod';
import { authApiFetch, setAuthCookie, errorResponse, verifyAccessToken } from '@/lib/auth';
import { getPostHogClient } from '@/lib/posthog-server';

const AUTH_FAILED = 'Authentication failed';

// Input validation schema
const verificationSchema = z.object({
    address: z.string().refine(val => checkAddress(val, 42)?.[0], {
        message: 'Invalid SS58 address',
    }),
    message: z.string().min(1, 'Message is required'),
    signature: z.string().refine(isHex, { message: 'Signature must be a valid hex string' }),
    token: z.string().min(1, 'Token is required'),
});

/** What the API answers for a sign-in it accepted. */
const signedInSchema = z.object({
    address: z.string(),
    token: z.string().min(1),
    issued_at: z.string(),
    expires_at: z.string(),
});

const apiErrorSchema = z.object({ detail: z.string() });

/**
 * Finishes a wallet sign-in. The API checks the signed message and lets its nonce log in
 * once; the access token it issues is kept in the HTTP-only session cookie.
 */
export async function POST(request: NextRequest) {
    try {
        const body = await request.json();

        // Validate inputs
        const parsed = verificationSchema.safeParse(body);
        if (!parsed.success) {
            return errorResponse(parsed.error.issues.map(i => i.message).join(', '), 400);
        }

        const res = await authApiFetch('/verify', {
            method: 'POST',
            body: JSON.stringify(parsed.data),
        });
        const result: unknown = await res.json().catch(() => null);
        if (!res.ok) {
            const apiError = apiErrorSchema.safeParse(result);
            return errorResponse(apiError.success ? apiError.data.detail : AUTH_FAILED, res.status);
        }
        const signedIn = signedInSchema.safeParse(result);
        if (!signedIn.success) {
            return errorResponse(AUTH_FAILED, 502);
        }
        const { token, issued_at, expires_at } = signedIn.data;
        // Only an access token for this account may become its session cookie.
        const payload = verifyAccessToken(token);
        if (!payload || payload.address !== parsed.data.address) {
            console.error(
                "Verification error: the API's access token must match this site's JWT_SECRET and the requested account"
            );
            return errorResponse(AUTH_FAILED, 500);
        }
        const { address } = payload;

        // Analytics — non-critical, must not block auth
        try {
            const posthog = getPostHogClient();
            if (posthog) {
                posthog.capture({
                    distinctId: address,
                    event: 'auth_login_success',
                    properties: {
                        wallet_address: address,
                        source: 'api',
                    },
                });
                posthog.identify({
                    distinctId: address,
                    properties: {
                        wallet_address: address,
                    },
                });
                await posthog.shutdown();
            }
        } catch (e) {
            console.warn('PostHog tracking failed:', e);
        }

        // Set JWT as HTTP-only cookie
        const response = NextResponse.json({ success: true, address, expires_at, issued_at });

        return setAuthCookie(response, token);
    } catch (error) {
        console.error('Verification error:', {
            error: error,
        });
        return errorResponse(AUTH_FAILED, 500);
    }
}
