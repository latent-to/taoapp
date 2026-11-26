export const PUBLIC_ENV_KEYS = [
    'NEXT_PUBLIC_ENABLE_ADVANCED_CHARTS',
    'NEXT_PUBLIC_API_BASE_PUBLIC_URL',
    'NEXT_PUBLIC_AUTH_API_BASE_URL',
    'NEXT_PUBLIC_DEV_API_BASE_URL',
    'NEXT_PUBLIC_RPC_ENDPOINT',
    'NEXT_PUBLIC_TX_ERA_BLOCKS',
    'NEXT_PUBLIC_VAPID_PUBLIC_KEY',
    'NEXT_PUBLIC_WS_BASE_URL',
] as const;

export type PublicEnvKey = (typeof PUBLIC_ENV_KEYS)[number];
export type PublicEnv = Partial<Record<PublicEnvKey, string>>;

declare global {
    interface Window {
        __TAO_PUBLIC_ENV__?: PublicEnv;
    }
}

export function getPublicEnv(): PublicEnv {
    return Object.fromEntries(
        PUBLIC_ENV_KEYS.flatMap(key => {
            const value = process.env[key];
            return value === undefined ? [] : [[key, value]];
        })
    );
}

export function serializePublicEnv(publicEnv: PublicEnv): string {
    return JSON.stringify(publicEnv)
        .replaceAll('<', '\\u003c')
        .replaceAll('\u2028', '\\u2028')
        .replaceAll('\u2029', '\\u2029');
}

export function env(key: PublicEnvKey): string | undefined {
    if (typeof window !== 'undefined') return window.__TAO_PUBLIC_ENV__?.[key];
    return process.env[key];
}
