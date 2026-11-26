import posthog from 'posthog-js';
import type { Region } from '@/lib/regions';

export type ConsentState = 'granted' | 'denied' | null;

const CONSENT_COOKIE = 'analytics_consent';
const CONSENT_MAX_AGE_DAYS = 365;

const PLAUSIBLE_SCRIPT_SRC = '/xenodochial/js/script.tagged-events.js';
const PLAUSIBLE_API = '/xenodochial/api/event';
const PLAUSIBLE_DOMAIN = process.env.NEXT_PUBLIC_BASE_DOMAIN?.trim() || '';

function getCookie(name: string): string | null {
    if (typeof document === 'undefined') return null;
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
}

function setCookie(name: string, value: string, days: number) {
    if (typeof document === 'undefined') return;
    document.cookie = `${name}=${encodeURIComponent(value)};path=/;max-age=${days * 86400};samesite=lax`;
}

/** Read the region cookie set by proxy.ts on every request. */
export function getRegion(): Region {
    return getCookie('region') === 'eu' ? 'eu' : 'row';
}

/** Explicit user choice, or null if the user never interacted with the banner. */
export function getConsentCookie(): ConsentState {
    const v = getCookie(CONSENT_COOKIE);
    if (v === 'granted' || v === 'denied') return v;
    return null;
}

/** Resolves actual consent: explicit choice wins, otherwise ROW=granted, EU=denied. */
export function getEffectiveConsent(): boolean {
    const explicit = getConsentCookie();
    if (explicit !== null) return explicit === 'granted';
    return getRegion() !== 'eu';
}

/** True only for EU/UK visitors who haven't made a choice yet. */
export function shouldShowBanner(): boolean {
    return getRegion() === 'eu' && getConsentCookie() === null;
}

/** Persist choice to cookie and immediately toggle all analytics (PostHog, Plausible). */
export function setConsent(granted: boolean): void {
    setCookie(CONSENT_COOKIE, granted ? 'granted' : 'denied', CONSENT_MAX_AGE_DAYS);
    if (granted) {
        enableAnalytics();
    } else {
        disableAnalytics();
    }
}

/** Opt PostHog in, enable Plausible. */
function enableAnalytics(): void {
    if (typeof window === 'undefined') return;

    const ph = posthog as unknown as { __loaded?: boolean };
    if (ph.__loaded) {
        posthog.opt_in_capturing();
    }

    try {
        delete (localStorage as any).plausible_ignore;
    } catch {
        /* noop */
    }
    injectPlausibleScript();
}

/** Opt PostHog out, set Plausible ignore flag. */
function disableAnalytics(): void {
    if (typeof window === 'undefined') return;

    const ph = posthog as unknown as { __loaded?: boolean };
    if (ph.__loaded) {
        posthog.opt_out_capturing();
    }

    try {
        localStorage.plausible_ignore = 'true';
    } catch {
        /* noop */
    }
}

/** Dynamically load the Plausible script when PlausibleProvider rendered with enabled=false. */
function injectPlausibleScript(): void {
    if (!PLAUSIBLE_DOMAIN) return;
    if (document.querySelector(`script[src="${PLAUSIBLE_SCRIPT_SRC}"]`)) return;

    (window as any).plausible =
        (window as any).plausible ||
        function (...args: any[]) {
            ((window as any).plausible.q = (window as any).plausible.q || []).push(args);
        };

    const el = document.createElement('script');
    el.async = true;
    el.defer = true;
    el.src = PLAUSIBLE_SCRIPT_SRC;
    el.setAttribute('data-domain', PLAUSIBLE_DOMAIN);
    el.setAttribute('data-api', PLAUSIBLE_API);
    document.head.appendChild(el);
}

/**
 * Called once from instrumentation-client.ts right after posthog.init().
 * Syncs PostHog opt-in state with the consent cookie without firing capture events.
 */
export function applyStoredConsent(): void {
    if (getEffectiveConsent()) {
        const ph = posthog as unknown as { __loaded?: boolean };
        if (ph.__loaded) {
            posthog.opt_in_capturing({ captureEventName: false });
        }
    }
}
