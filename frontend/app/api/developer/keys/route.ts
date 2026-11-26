import { NextRequest, NextResponse } from 'next/server';
import { unstable_rethrow } from 'next/navigation';
import { API_ENV } from '@/lib/api-utils';
import { verifyAuthToken, errorResponse } from '@/lib/auth';

export async function GET(request: NextRequest) {
    try {
        // Verify auth token
        const payload = await verifyAuthToken(request);

        if (!payload) {
            return errorResponse('Authentication required', 401);
        }

        // Extract wallet address from the payload
        const walletAddress = payload.address;

        // Call the API-gate endpoint to get keys for this wallet address
        const response = await fetch(`${API_ENV.API_GATE_URL}/api/wallet/${walletAddress}/keys`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ message: 'Unknown error' }));
            return errorResponse(
                errorData.message || `Failed to fetch API keys: ${response.statusText}`,
                response.status
            );
        }

        const apiKeys = await response.json();
        return NextResponse.json({ success: true, keys: apiKeys });
    } catch (error) {
        unstable_rethrow(error);
        console.error('API keys fetch error:', error);
        return errorResponse('Server error', 500);
    }
}
