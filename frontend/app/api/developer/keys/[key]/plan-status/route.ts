import { NextRequest, NextResponse } from 'next/server';
import { API_ENV } from '@/lib/api-utils';
import { verifyAuthToken, errorResponse } from '@/lib/auth';

export async function GET(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
    try {
        const { key } = await params;

        const payload = await verifyAuthToken(request);
        if (!payload) return errorResponse('Authentication required', 401);

        const walletAddress = payload.address;

        // Verify the key belongs to this wallet
        const keysRes = await fetch(`${API_ENV.API_GATE_URL}/api/wallet/${walletAddress}/keys`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' },
        });
        if (!keysRes.ok) return errorResponse('Failed to verify key ownership', 403);
        const userKeys = await keysRes.json();
        const owns = userKeys.some((k: any) => k.key_id === key);
        if (!owns) return errorResponse('You do not have permission for this key', 403);

        // Fetch plan status
        const statusRes = await fetch(`${API_ENV.API_GATE_URL}/api/keys/${key}/plan-status`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' },
        });
        if (!statusRes.ok) {
            const err = await statusRes.json().catch(() => ({ message: 'Unknown error' }));
            return errorResponse(err.message || 'Failed to fetch plan status', statusRes.status);
        }
        const status = await statusRes.json();
        return NextResponse.json({ success: true, status });
    } catch (error) {
        console.error('Plan status fetch error:', error);
        return errorResponse('Server error', 500);
    }
}
