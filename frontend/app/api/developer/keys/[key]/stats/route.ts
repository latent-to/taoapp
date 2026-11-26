import { NextRequest, NextResponse } from 'next/server';
import { API_ENV } from '@/lib/api-utils';
import { verifyAuthToken, errorResponse } from '@/lib/auth';

export async function GET(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
    try {
        const { key } = await params;

        // Verify auth token
        const payload = await verifyAuthToken(request);

        if (!payload) {
            return errorResponse('Authentication required', 401);
        }

        // Extract wallet address from the JWT
        const walletAddress = payload.address;

        // First, verify that this API key belongs to the authenticated wallet
        const keysResponse = await fetch(
            `${API_ENV.API_GATE_URL}/api/wallet/${walletAddress}/keys`,
            {
                method: 'GET',
                headers: {
                    'Content-Type': 'application/json',
                },
            }
        );

        if (!keysResponse.ok) {
            return errorResponse('Failed to verify key ownership', 403);
        }

        const userKeys = await keysResponse.json();

        // Check if the requested key belongs to this wallet
        const keyBelongsToUser = userKeys.some((apiKey: any) => apiKey.key_id === key);

        if (!keyBelongsToUser) {
            return errorResponse(
                'You do not have permission to access statistics for this key',
                403
            );
        }

        // Now fetch the stats from API Gate
        const statsResponse = await fetch(`${API_ENV.API_GATE_URL}/api/stats/${key}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
        });

        if (!statsResponse.ok) {
            const errorData = await statsResponse
                .json()
                .catch(() => ({ message: 'Unknown error' }));
            return errorResponse(
                errorData.message || `Failed to fetch statistics: ${statsResponse.statusText}`,
                statsResponse.status
            );
        }

        const stats = await statsResponse.json();
        return NextResponse.json({ success: true, stats });
    } catch (error) {
        console.error('API stats fetch error:', error);
        return errorResponse('Server error', 500);
    }
}
