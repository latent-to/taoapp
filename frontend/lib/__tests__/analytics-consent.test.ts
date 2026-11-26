import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const posthog = vi.hoisted(() => ({
    __loaded: true,
    init: vi.fn(),
    opt_in_capturing: vi.fn(),
    opt_out_capturing: vi.fn(),
}));

vi.mock('posthog-js', () => ({ default: posthog }));

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_BASE_DOMAIN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', '');
    document.head.innerHTML = '';
    document.cookie = 'analytics_consent=;path=/;max-age=0';
    document.cookie = 'region=;path=/;max-age=0';
    delete (window as any).plausible;
    localStorage.clear();
});

afterEach(() => {
    vi.unstubAllEnvs();
});

describe('optional analytics', () => {
    it.each(['', '   '])('does not load Plausible without a site domain (%j)', async domain => {
        vi.stubEnv('NEXT_PUBLIC_BASE_DOMAIN', domain);
        const { setConsent } = await import('../analytics-consent');

        setConsent(true);

        expect(document.querySelector('script')).toBeNull();
        expect((window as any).plausible).toBeUndefined();
    });

    it('loads Plausible for the configured site once after consent', async () => {
        vi.stubEnv('NEXT_PUBLIC_BASE_DOMAIN', ' analytics.example.org ');
        const { setConsent } = await import('../analytics-consent');

        setConsent(false);
        expect(document.querySelector('script')).toBeNull();
        setConsent(true);
        setConsent(true);

        const scripts = document.querySelectorAll('script');
        expect(scripts).toHaveLength(1);
        expect(scripts[0]).toHaveAttribute('data-domain', 'analytics.example.org');
        expect(scripts[0]).toHaveAttribute('src', '/xenodochial/js/script.tagged-events.js');
    });

    it.each(['', '   '])('does not initialize PostHog without a project key (%j)', async key => {
        vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', key);

        await import('../../instrumentation-client');

        expect(posthog.init).not.toHaveBeenCalled();
        expect(posthog.opt_in_capturing).not.toHaveBeenCalled();
    });

    it('initializes a configured PostHog project and applies existing consent', async () => {
        vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', ' configured-project ');
        document.cookie = 'analytics_consent=granted;path=/';

        await import('../../instrumentation-client');

        expect(posthog.init).toHaveBeenCalledWith(
            'configured-project',
            expect.objectContaining({ api_host: '/ingest', opt_out_capturing_by_default: true })
        );
        expect(posthog.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
    });

    it('keeps configured PostHog opted out when consent was denied', async () => {
        vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'configured-project');
        document.cookie = 'analytics_consent=denied;path=/';

        await import('../../instrumentation-client');

        expect(posthog.init).toHaveBeenCalledOnce();
        expect(posthog.opt_in_capturing).not.toHaveBeenCalled();
    });
});
