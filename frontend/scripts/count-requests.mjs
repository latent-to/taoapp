#!/usr/bin/env node
/**
 * Counts HTTP requests made while simulating a user browsing session.
 *
 * Simulates tab-switching (triggers refetchOnWindowFocus), revisits pages,
 * and filters out external/non-deterministic requests to isolate app-level
 * network traffic.
 *
 * Usage:
 *   node scripts/count-requests.mjs            # starts yarn dev itself
 *   node scripts/count-requests.mjs --no-server # assumes dev server already running
 *
 * Requires: playwright (npm)
 */

import { chromium } from 'playwright';
import { spawn } from 'child_process';

const BASE = 'http://localhost:3000';
const PAGES = [
    '/',
    '/explorer',
    '/subnets',
    '/validators',
    '/savant',
    '/tokenomics',
    '/bridge',
    '/wallet',
    '/blocks',
    '/explorer', // revisit to simulate real browsing
];
const SETTLE_MS = 6000;

let devProc = null;

// Only count requests to our own app (localhost), not external services
function isAppRequest(url) {
    return url.startsWith(BASE);
}

// Simulate a user switching away and back (triggers visibilitychange + focus)
async function simulateTabSwitch(page) {
    await page.evaluate(() => {
        // Fire hidden
        Object.defineProperty(document, 'visibilityState', {
            value: 'hidden',
            writable: true,
            configurable: true,
        });
        document.dispatchEvent(new Event('visibilitychange'));
        // Fire visible after a short delay
        setTimeout(() => {
            Object.defineProperty(document, 'visibilityState', {
                value: 'visible',
                writable: true,
                configurable: true,
            });
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('focus'));
        }, 200);
    });
    // Wait for any refetches triggered by focus
    await page.waitForTimeout(2000);
}

async function startDevServer() {
    return new Promise((resolve, reject) => {
        devProc = spawn('yarn', ['dev'], {
            cwd: new URL('..', import.meta.url).pathname,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, PORT: '3000' },
        });

        let resolved = false;
        const timeout = setTimeout(() => {
            if (!resolved) reject(new Error('Dev server did not start within 90s'));
        }, 90_000);

        const check = text => {
            if (
                !resolved &&
                (text.includes('Ready in') ||
                    text.includes('ready started') ||
                    text.includes('localhost:3000'))
            ) {
                resolved = true;
                clearTimeout(timeout);
                setTimeout(resolve, 3000);
            }
        };

        devProc.stdout.on('data', chunk => check(chunk.toString()));
        devProc.stderr.on('data', chunk => check(chunk.toString()));
        devProc.on('error', err => {
            clearTimeout(timeout);
            reject(err);
        });
    });
}

async function run() {
    const skipServer = process.argv.includes('--no-server');

    if (!skipServer) {
        console.log('Starting dev server...');
        await startDevServer();
        console.log('Dev server ready.\n');
    }

    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();

    // Track requests — separate app vs external
    const appRequests = [];
    const externalRequests = [];

    context.on('request', req => {
        const url = req.url();
        if (url.startsWith('data:') || url.startsWith('chrome')) return;
        const entry = {
            page: currentPage,
            method: req.method(),
            url,
            resourceType: req.resourceType(),
        };
        if (isAppRequest(url)) {
            appRequests.push(entry);
        } else {
            externalRequests.push(entry);
        }
    });

    let currentPage = '';
    const page = await context.newPage();

    const perPage = {};

    for (let i = 0; i < PAGES.length; i++) {
        const path = PAGES[i];
        currentPage = path;
        const before = appRequests.length;

        try {
            await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle', timeout: 30_000 });
        } catch {
            // networkidle can timeout on long-poll/websocket pages; that's fine
        }

        // Wait for lazy/interval-based fetches
        await page.waitForTimeout(SETTLE_MS);

        // Simulate tab switch on every other page to trigger refetchOnWindowFocus
        if (i % 2 === 1) {
            await simulateTabSwitch(page);
        }

        const count = appRequests.length - before;
        const label = i % 2 === 1 ? `${path} (+tab switch)` : path;
        perPage[label] = count;
        console.log(`  ${label.padEnd(30)} ${count} app requests`);
    }

    // --- Analysis (app requests only) ---

    const total = appRequests.length;

    // Break down by type
    const byType = {};
    for (const r of appRequests) {
        byType[r.resourceType] = (byType[r.resourceType] || 0) + 1;
    }

    // Fetch/XHR requests are the most meaningful metric
    const fetchRequests = appRequests.filter(
        r => r.resourceType === 'fetch' || r.resourceType === 'xhr'
    );

    // Count duplicate fetch URLs
    const fetchUrlCounts = {};
    for (const r of fetchRequests) {
        const key = `${r.method} ${r.url}`;
        fetchUrlCounts[key] = (fetchUrlCounts[key] || 0) + 1;
    }
    const duplicateFetches = Object.entries(fetchUrlCounts)
        .filter(([, count]) => count > 1)
        .sort(([, a], [, b]) => b - a);

    // All duplicate URLs
    const allUrlCounts = {};
    for (const r of appRequests) {
        allUrlCounts[r.url] = (allUrlCounts[r.url] || 0) + 1;
    }
    const allDuplicates = Object.entries(allUrlCounts)
        .filter(([, count]) => count > 1)
        .sort(([, a], [, b]) => b - a);

    console.log(`\n  ${'TOTAL (app only)'.padEnd(30)} ${total} requests`);
    console.log(`  ${'External (excluded)'.padEnd(30)} ${externalRequests.length} requests\n`);

    console.log('By resource type (app only):');
    for (const [type, count] of Object.entries(byType).sort(([, a], [, b]) => b - a)) {
        console.log(`  ${type.padEnd(20)} ${count}`);
    }

    if (duplicateFetches.length > 0) {
        console.log('\nDuplicate API calls (fetch/xhr requested >1 time):');
        for (const [key, count] of duplicateFetches.slice(0, 25)) {
            const short = key.replace(BASE, '').substring(0, 90);
            console.log(`  ${String(count).padStart(3)}x  ${short}`);
        }
        if (duplicateFetches.length > 25) {
            console.log(`  ... and ${duplicateFetches.length - 25} more`);
        }
    }

    if (allDuplicates.length > 0) {
        console.log('\nTop duplicate URLs (all types):');
        for (const [url, count] of allDuplicates.slice(0, 15)) {
            const short = url.replace(BASE, '').substring(0, 90);
            console.log(`  ${String(count).padStart(3)}x  ${short}`);
        }
    }

    await browser.close();

    if (devProc) {
        devProc.kill('SIGTERM');
    }

    // Machine-readable summary
    console.log(`\n--- SUMMARY ---`);
    console.log(`APP_REQUESTS=${total}`);
    console.log(`FETCH_XHR=${fetchRequests.length}`);
    console.log(`DUPLICATE_FETCHES=${duplicateFetches.reduce((sum, [, c]) => sum + c, 0)}`);
    console.log(`EXTERNAL_REQUESTS=${externalRequests.length}`);
}

run().catch(err => {
    console.error(err);
    if (devProc) devProc.kill('SIGTERM');
    process.exit(1);
});
