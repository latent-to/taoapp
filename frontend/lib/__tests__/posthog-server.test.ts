import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('getPostHogClient', () => {
    beforeEach(() => {
        vi.resetModules();
        // Clear any cached client between tests
        delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
        delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
    });

    it('returns null when NEXT_PUBLIC_POSTHOG_KEY is not set', async () => {
        const { getPostHogClient } = await import('../posthog-server');
        expect(getPostHogClient()).toBeNull();
    });

    it('returns null when NEXT_PUBLIC_POSTHOG_KEY is empty string', async () => {
        process.env.NEXT_PUBLIC_POSTHOG_KEY = '';
        const { getPostHogClient } = await import('../posthog-server');
        expect(getPostHogClient()).toBeNull();
    });

    it('returns a PostHog instance when key is set', async () => {
        process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test_key_123';
        process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://ph.example.com';
        const { getPostHogClient } = await import('../posthog-server');

        const client = getPostHogClient();
        expect(client).not.toBeNull();
        expect(client).toBeDefined();
    });

    it('returns the same singleton instance on subsequent calls', async () => {
        process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test_key_456';
        const { getPostHogClient } = await import('../posthog-server');

        const first = getPostHogClient();
        const second = getPostHogClient();
        expect(first).toBe(second);
    });
});
