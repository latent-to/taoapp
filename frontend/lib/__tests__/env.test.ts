import { afterEach, describe, expect, it } from 'vitest';
import { PUBLIC_ENV_KEYS, env, getPublicEnv, serializePublicEnv } from '@/lib/env';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
});

describe('public runtime environment', () => {
    it('keeps the runtime contract explicit and stable', () => {
        expect(PUBLIC_ENV_KEYS).toEqual([
            'NEXT_PUBLIC_ENABLE_ADVANCED_CHARTS',
            'NEXT_PUBLIC_API_BASE_PUBLIC_URL',
            'NEXT_PUBLIC_AUTH_API_BASE_URL',
            'NEXT_PUBLIC_DEV_API_BASE_URL',
            'NEXT_PUBLIC_RPC_ENDPOINT',
            'NEXT_PUBLIC_TX_ERA_BLOCKS',
            'NEXT_PUBLIC_VAPID_PUBLIC_KEY',
            'NEXT_PUBLIC_WS_BASE_URL',
        ]);
    });

    it('exposes only explicitly allowlisted public variables', () => {
        process.env.NEXT_PUBLIC_RPC_ENDPOINT = 'wss://rpc.example';
        process.env.NEXT_PUBLIC_API_KEY = 'must-not-leak-even-with-public-prefix';
        process.env.NEXT_PUBLIC_POSTHOG_KEY = 'build-time-only';
        process.env.JWT_SECRET = 'must-not-leak';

        expect(getPublicEnv()).toEqual({ NEXT_PUBLIC_RPC_ENDPOINT: 'wss://rpc.example' });
        expect(PUBLIC_ENV_KEYS).not.toContain('JWT_SECRET');
        expect(PUBLIC_ENV_KEYS).not.toContain('NEXT_PUBLIC_API_KEY');
        expect(PUBLIC_ENV_KEYS).not.toContain('NEXT_PUBLIC_POSTHOG_KEY');
    });

    it('escapes values before embedding them in an inline script', () => {
        const serialized = serializePublicEnv({
            NEXT_PUBLIC_RPC_ENDPOINT: '</script><script>alert(1)</script>\u2028',
        });

        expect(serialized).not.toContain('</script>');
        expect(serialized).toContain('\\u003c/script>');
        expect(serialized).toContain('\\u2028');
    });

    it('reads serialized allowlisted values in the browser', () => {
        window.__TAO_PUBLIC_ENV__ = { NEXT_PUBLIC_WS_BASE_URL: 'wss://stream.example' };
        expect(env('NEXT_PUBLIC_WS_BASE_URL')).toBe('wss://stream.example');
        delete window.__TAO_PUBLIC_ENV__;
    });
});
