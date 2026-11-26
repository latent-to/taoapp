import { NextRequest, NextResponse } from 'next/server';

export async function GET(req: NextRequest) {
    const reqUrl = req.nextUrl.toString();
    const rawPath = reqUrl.split('/api/tradingview?')[1] || '';
    const proxyURL = decodeURIComponent(rawPath);
    try {
        const response = await fetch(`https://saveload.tradingview.com${proxyURL}`);
        const data = await response.json();
        return NextResponse.json(data);
    } catch (error) {
        console.error('Server error:', error);
        return NextResponse.json({ error: `Server error ${error}`, url: proxyURL });
    }
}
