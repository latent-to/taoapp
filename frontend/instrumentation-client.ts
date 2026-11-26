import posthog from 'posthog-js';
import { applyStoredConsent } from '@/lib/analytics-consent';

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();

if (posthogKey) {
    posthog.init(posthogKey, {
        api_host: '/ingest',
        ui_host: 'https://us.posthog.com',
        defaults: '2025-05-24',
        capture_exceptions: true,
        opt_out_capturing_by_default: true,
        debug: false,
    });

    applyStoredConsent();
}

// IMPORTANT: Never combine this approach with other client-side PostHog initialization approaches,
// especially components like a PostHogProvider. instrumentation-client.ts is the correct solution
// for initializing client-side PostHog in Next.js 15.3+ apps.
