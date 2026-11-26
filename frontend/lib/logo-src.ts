/** Must be one of Next's default `imageSizes`/`deviceSizes` or the optimizer rejects it. */
const LOGO_WIDTH = 64;
const LOGO_QUALITY = 75;

const IMAGE_EXTENSION_HOST = /\.(?:png|jpe?g|gif|webp|svg|avif|ico)$/i;
const SOCIAL_PAGE_HOSTS = ['x.com', 'twitter.com'];

function isHostOrSubdomain(hostname: string, domain: string): boolean {
    return hostname === domain || hostname.endsWith(`.${domain}`);
}

/**
 * Normalize an on-chain identity logo URL. Returns null for missing values and
 * for URLs that cannot be an image, so the caller paints its fallback without
 * a request that is certain to fail. Share links to an image on GitHub and
 * Dropbox are rewritten to the raw file.
 */
export function normalizeLogoUrl(url?: string | null): string | null {
    if (!url) return null;
    const trimmed = url.trim();
    if (!trimmed) return null;
    const absolute = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : trimmed.match(/^\w+\.\w+/)
          ? `https://${trimmed}`
          : null;
    if (!absolute) return null;
    // Next.js /_next/image optimizer URLs are site-relative. They 403 when
    // hotlinked and often serve a dark-theme asset that vanishes on our UI
    // (Trishool SN23). Treat them as missing so curated fallbacks can paint.
    if (/\/_next\/image(?:\?|$)/i.test(absolute)) return null;

    let parsed: URL;
    try {
        parsed = new URL(absolute);
    } catch {
        return null;
    }
    const host = parsed.hostname.toLowerCase();

    // "deprecated.png" is a file name someone put in the URL field, not a host.
    if (IMAGE_EXTENSION_HOST.test(host)) return null;
    // Profile and photo pages are HTML, never the image.
    if (SOCIAL_PAGE_HOSTS.some(domain => isHostOrSubdomain(host, domain))) return null;
    // A site's home page is not an image.
    if (parsed.pathname === '/') return null;

    // github.com/{owner}/{repo}/blob/{ref}/{path} is the HTML viewer.
    if (host === 'github.com' || host === 'www.github.com') {
        const [owner, repo, kind, ...rest] = parsed.pathname.split('/').filter(Boolean);
        if (kind === 'blob' && owner && repo && rest.length >= 2) {
            return `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`;
        }
    }

    // A Dropbox share link serves its preview page unless it asks for the raw file.
    if (host === 'dropbox.com' || host === 'www.dropbox.com') {
        parsed.searchParams.delete('dl');
        parsed.searchParams.set('raw', '1');
        return parsed.toString();
    }

    return absolute;
}

/** `direct`: the optimizer request failed, load from the host. `failed`: nothing loads it. */
type LogoLoadState = 'direct' | 'failed';

// Verdicts are forgotten after this long, so a transient failure (a cold-start
// burst, a flaky host) heals without a hard reload.
const LOGO_LOAD_STATE_TTL_MS = 5 * 60 * 1000;

// Load verdicts keyed by normalized logo URL. A logo that remounts (sorting,
// scrolling, navigating) must not repeat requests that already failed. Like the
// identity cache, this is module state shared by every SubnetLogo and ValidatorLogo.
const logoLoadStates = new Map<string, { state: LogoLoadState; at: number }>();

export function logoLoadState(url: string): LogoLoadState | undefined {
    const entry = logoLoadStates.get(url);
    if (!entry) return undefined;
    if (Date.now() - entry.at > LOGO_LOAD_STATE_TTL_MS) {
        logoLoadStates.delete(url);
        return undefined;
    }
    return entry.state;
}

/**
 * Record that `url` failed to load. A failed optimizer request means the next
 * attempt goes straight to the host; a failed direct request means give up.
 */
export function recordLogoError(url: string, wasProxied: boolean): void {
    logoLoadStates.set(url, { state: wasProxied ? 'direct' : 'failed', at: Date.now() });
}

export function resetLogoLoadState(): void {
    logoLoadStates.clear();
}

/**
 * Image `src` for a logo shown at icon size. Remote identity logos are
 * third-party hotlinks, often a full-size PNG off a slow host. Going through the
 * Next.js optimizer serves a few KB from our own domain, which Cloudflare can
 * cache. Site-relative assets and data URLs are already local and pass through.
 */
export function logoImageSrc(url: string): string {
    if (!/^https?:\/\//i.test(url)) return url;
    return `/_next/image?url=${encodeURIComponent(url)}&w=${LOGO_WIDTH}&q=${LOGO_QUALITY}`;
}
