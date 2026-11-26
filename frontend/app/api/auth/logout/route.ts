import { NextRequest, NextResponse } from 'next/server';
import { clearAuthCookie, verifyAuthToken } from '@/lib/auth';
import { getPostHogClient } from '@/lib/posthog-server';

export async function POST(request: NextRequest) {
    try {
        // Get user address before clearing cookie for tracking
        const auth = await verifyAuthToken(request);
        const userAddress = auth?.address;

        // Analytics — non-critical, must not block logout
        try {
            if (userAddress) {
                const posthog = getPostHogClient();
                if (posthog) {
                    posthog.capture({
                        distinctId: userAddress,
                        event: 'auth_logout',
                        properties: {
                            wallet_address: userAddress,
                            source: 'api',
                        },
                    });
                    await posthog.shutdown();
                }
            }
        } catch (e) {
            console.warn('PostHog tracking failed:', e);
        }

        // Create response with success message
        const response = NextResponse.json({ success: true });

        // Clear the auth cookie
        return clearAuthCookie(response);
    } catch (error) {
        console.error('Logout error:', error);
        return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 });
    }
}
