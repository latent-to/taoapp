import { NextResponse } from 'next/server';
import { fetchFromApi } from '@/lib/api-utils';

export async function GET() {
    try {
        await fetchFromApi('/ready');
        return NextResponse.json({ status: 'ready' }, { status: 200 });
    } catch (error) {
        return NextResponse.json(
            { status: 'not ready', error: 'API connectivity failed' },
            { status: 503 }
        );
    }
}
