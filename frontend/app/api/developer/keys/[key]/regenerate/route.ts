import { NextRequest, NextResponse } from 'next/server';
import { API_ENV } from '@/lib/api-utils';
import { verifyAuthToken, errorResponse } from '@/lib/auth';

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ key: string }> }
): Promise<NextResponse> {
    try {
        const { key } = await params;

        // Verify auth token
        const payload = await verifyAuthToken(request);

        if (!payload) {
            return errorResponse('Authentication required', 401);
        }

        // Extract wallet address from the payload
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
            return errorResponse('You do not have permission to regenerate this key', 403);
        }

        // Now call the regenerate endpoint from API Gate
        const regenerateResponse = await fetch(
            `${API_ENV.API_GATE_URL}/api/keys/${key}/regenerate`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
            }
        );

        if (!regenerateResponse.ok) {
            const errorData = await regenerateResponse
                .json()
                .catch(() => ({ message: 'Unknown error' }));
            return errorResponse(
                errorData.message || `Failed to regenerate key: ${regenerateResponse.statusText}`,
                regenerateResponse.status
            );
        }

        // Return the regenerated key details
        const keyData = await regenerateResponse.json();
        return NextResponse.json({
            success: true,
            key: keyData.key,
            key_id: keyData.key_id,
            message: 'API key has been regenerated successfully',
        });
    } catch (error) {
        console.error('Key regeneration error:', error);
        return errorResponse('Server error', 500);
    }
}
