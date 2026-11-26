import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import { API_ENV } from './api-utils';
import { fetchWithTimeout } from './request-timeout';

// Environment variables
export const AUTH_ENV = {
    JWT_SECRET: process.env.JWT_SECRET as string,
    AUTH_COOKIE_NAME: 'auth_token',
};

// Types
export interface JwtAuthPayload {
    address: string;
    issued_at: string;
    exp?: number;
}

// Error response helper
export function errorResponse(detail: string, status: number = 400) {
    return NextResponse.json({ success: false, detail }, { status });
}

/**
 * The session an access token holds, or null when it is invalid or expired. The API issues
 * it, so this holds only while this site's JWT_SECRET is the API's.
 */
export function verifyAccessToken(token: string): JwtAuthPayload | null {
    try {
        const payload = jwt.verify(token, AUTH_ENV.JWT_SECRET);
        if (
            typeof payload === 'string' ||
            payload.token_type !== 'access' ||
            typeof payload.address !== 'string' ||
            !payload.address
        ) {
            return null;
        }
        return payload as JwtAuthPayload;
    } catch {
        return null;
    }
}

// JWT verification
export async function verifyAuthToken(request: NextRequest): Promise<JwtAuthPayload | null> {
    const authCookie = request.cookies.get(AUTH_ENV.AUTH_COOKIE_NAME);

    if (!authCookie || !authCookie.value) {
        return null;
    }

    return verifyAccessToken(authCookie.value);
}

// Set auth cookie
export function setAuthCookie(response: NextResponse, token: string) {
    response.cookies.set({
        name: AUTH_ENV.AUTH_COOKIE_NAME,
        value: token,
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/',
        maxAge: 60 * 60 * 24 * 7, // 7 days
    });

    return response;
}

// Clear auth cookie
export function clearAuthCookie(response: NextResponse) {
    response.cookies.set({
        name: AUTH_ENV.AUTH_COOKIE_NAME,
        value: '',
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: 0, // Expire immediately
    });

    return response;
}

// Calculate expiry date from token
export function getExpiryFromJwt(token: string): string {
    try {
        const payload = jwt.decode(token) as { exp?: number };
        return payload.exp ? new Date(payload.exp * 1000).toISOString() : 'unknown';
    } catch (error) {
        return 'unknown';
    }
}

/** Names, for the API, the host the visitor is on: the sign-in message is written for it. */
export const SIGN_IN_SITE_HEADER = 'X-Sign-In-Site';

/** This site's host as the browser reached it (with its port). */
export function siteHost(request: NextRequest): string {
    return request.headers.get('host') ?? request.nextUrl.host;
}

/**
 * A request to the API's sign-in endpoints. The API writes every sign-in message and is the
 * one place that checks a signed one and lets its nonce log in once.
 */
export function authApiFetch(path: string, init: RequestInit): Promise<Response> {
    const apiKey = process.env.TAO_API_KEY;
    const headers = new Headers({
        'Content-Type': 'application/json',
        ...(apiKey ? { 'X-API-Key': apiKey } : {}),
    });
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    return fetchWithTimeout(
        `${API_ENV.API_BASE_URL}/api/auth${path}`,
        {
            ...init,
            cache: 'no-store',
            headers,
        },
        { source: 'auth' }
    );
}
