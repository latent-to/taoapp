import { NextRequest, NextResponse } from 'next/server';
import { unstable_rethrow } from 'next/navigation';
import { verifyAuthToken, getExpiryFromJwt, AUTH_ENV } from '@/lib/auth';

export async function GET(request: NextRequest) {
    try {
        // Verify the auth token
        const payload = await verifyAuthToken(request);

        if (!payload) {
            return NextResponse.json({ authenticated: false });
        }

        // Get the token for expiry calculation
        const authCookie = request.cookies.get(AUTH_ENV.AUTH_COOKIE_NAME);

        // JWT is valid, user is authenticated
        return NextResponse.json({
            authenticated: true,
            address: payload.address,
            issued_at: payload.issued_at,
            expires_at: authCookie ? getExpiryFromJwt(authCookie.value) : 'unknown',
        });
    } catch (error) {
        unstable_rethrow(error);
        console.error('Auth status error:', error);
        return NextResponse.json({ authenticated: false, error: 'Server error' }, { status: 500 });
    }
}
