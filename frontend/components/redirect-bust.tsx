'use client';

import { useEffect } from 'react';

/**
 * This component helps users who have a cached 301 redirect from '/' to '/explorer'.
 * It uses the PerformanceNavigationTiming API to detect if the page was loaded via a redirect,
 * and sends them to the landing page if so.
 *
 * This is a migration helper and can be removed once most users have cleared their cache.
 */
export function RedirectBust() {
    useEffect(() => {
        // Only run on client
        if (typeof window === 'undefined') return;

        // Check if user explicitly navigated to explorer (via sidebar, link, etc.)
        const url = new URL(window.location.href);
        if (url.searchParams.has('direct')) return;

        // Check if user has already seen the landing page this session
        const hasSeenLanding = sessionStorage.getItem('tao_seen_landing');
        if (hasSeenLanding) return;

        // Use PerformanceNavigationTiming API to detect if this was a redirect
        // This accurately detects cached 301 redirects without false positives
        const navEntries = performance.getEntriesByType('navigation');
        const navEntry = navEntries[0] as PerformanceNavigationTiming | undefined;

        // Only redirect if we can confirm this page was loaded via a redirect
        const isFromRedirect = navEntry && navEntry.redirectCount > 0;

        if (isFromRedirect) {
            // Add cache-busting param to ensure browser fetches fresh response
            window.location.replace('/?_=' + Date.now());
        }
    }, []);

    return null;
}
