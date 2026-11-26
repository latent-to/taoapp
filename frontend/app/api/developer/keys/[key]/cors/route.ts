import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { API_ENV } from '@/lib/api-utils';
import { verifyAuthToken, errorResponse } from '@/lib/auth';

// Schema for the CORS update request
const corsUpdateSchema = z.object({
    allowed_origins: z.array(z.string()),
});

export async function PUT(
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
            return errorResponse(
                'You do not have permission to modify CORS settings for this key',
                403
            );
        }

        // Parse and validate the request body
        const body = await request.json();
        const result = corsUpdateSchema.safeParse(body);

        if (!result.success) {
            return NextResponse.json(
                {
                    error: 'Invalid request. allowed_origins must be an array of strings.',
                    details: result.error.format(),
                },
                { status: 400 }
            );
        }

        const { allowed_origins } = result.data;

        // Now call the CORS update endpoint from API Gate
        const corsUpdateResponse = await fetch(`${API_ENV.API_GATE_URL}/api/keys/${key}/cors`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ allowed_origins }),
        });

        if (!corsUpdateResponse.ok) {
            const errorData = await corsUpdateResponse
                .json()
                .catch(() => ({ message: 'Unknown error' }));
            return errorResponse(
                errorData.message ||
                    `Failed to update CORS origins: ${corsUpdateResponse.statusText}`,
                corsUpdateResponse.status
            );
        }

        const updatedKey = await corsUpdateResponse.json();
        return NextResponse.json(updatedKey);
    } catch (error) {
        console.error('CORS update error:', error);
        return errorResponse('Server error', 500);
    }
}
