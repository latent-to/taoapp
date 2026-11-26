import { NextRequest, NextResponse } from 'next/server';
import { checkAddress } from '@polkadot/util-crypto';
import { SIGN_IN_SITE_HEADER, authApiFetch, errorResponse, siteHost } from '@/lib/auth';

const START_FAILED = 'Error generating the sign-in message';

/** Starts a wallet sign-in: the API's Sign-In With Substrate message for this site. */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ address: string }> }
): Promise<Response> {
    try {
        const { address } = await params;

        if (!checkAddress(address, 42)?.[0]) {
            return errorResponse('Invalid wallet address', 400);
        }

        const site = siteHost(request);
        const res = await authApiFetch(`/nonce/${encodeURIComponent(address)}`, {
            method: 'GET',
            headers: { [SIGN_IN_SITE_HEADER]: site },
        });
        if (res.status === 403) {
            console.warn('Sign-in refused for site', site);
        }
        const body = await res.json().catch(() => ({ success: false, detail: START_FAILED }));
        return NextResponse.json(body, { status: res.status });
    } catch (error) {
        console.error('Error starting sign-in:', error);
        return errorResponse(START_FAILED, 502);
    }
}
