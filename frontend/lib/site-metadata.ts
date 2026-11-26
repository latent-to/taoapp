import type { Metadata } from 'next';

export const SITE_NAME = 'TAOApp';
// The apex host redirects to www, so canonical and social URLs use www.
export const SITE_URL = 'https://www.tao.app';

export const DEFAULT_OG_IMAGES = [
    {
        url: `${SITE_URL}/og/opengraph.png`,
        width: 1200,
        height: 630,
        alt: 'TAOApp - Your Gateway to Bittensor',
    },
];

export interface PageMetadataInput {
    /** Page title; the root layout's template appends " | TAOApp | ..." to a string. */
    title: string | { absolute: string };
    /** Unique per page, 50-160 characters: search snippets and social previews show it. */
    description: string;
    /** Route path such as "/explorer"; the root layout's metadataBase makes it absolute. */
    path: string;
    images?: NonNullable<Metadata['openGraph']>['images'];
    /** Pages that need a connected wallet show a crawler nothing worth indexing. */
    noIndex?: boolean;
}

/**
 * Metadata for one page: title, description, its own canonical URL and Open Graph / Twitter
 * cards. Next merges `openGraph` and `alternates` by replacing the whole object, so a page
 * that sets neither inherits the root layout's canonical and social copy; every page must
 * set its own.
 *
 * `openGraph.title`, `openGraph.description` and the whole `twitter` title/description are
 * left out on purpose: Next fills them from the page's template-resolved `title` and
 * `description` (see `postProcessMetadata` in next/dist/lib/metadata), so the social copy
 * cannot drift from the page copy. Next uses a route's `opengraph-image.tsx` only when the
 * page's own metadata sets no images (`mergeStaticMetadata` in next/lib/metadata), and the
 * `images` default here always does, so a page with such a file does not use this helper.
 */
/** A dynamic route whose parameter names nothing: titled for the tab, hidden from crawlers. */
export function notFoundMetadata(title: string): Metadata {
    return { title, robots: { index: false, follow: false } };
}

// Search snippets cut off around 160 characters.
const DESCRIPTION_MAX = 155;

/** One line of at most `max` characters, cut at a word boundary with an ellipsis. */
export function truncateDescription(text: string, max = DESCRIPTION_MAX): string {
    const line = text.replace(/\s+/g, ' ').trim();
    if (line.length <= max) return line;
    const cut = line.slice(0, max - 1);
    const lastSpace = cut.lastIndexOf(' ');
    return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

export function pageMetadata({
    title,
    description,
    path,
    images = DEFAULT_OG_IMAGES,
    noIndex = false,
}: PageMetadataInput): Metadata {
    return {
        title,
        description,
        alternates: { canonical: path },
        openGraph: { type: 'website', siteName: SITE_NAME, url: path, images },
        twitter: { card: 'summary_large_image', images },
        ...(noIndex ? { robots: { index: false, follow: false } } : {}),
    };
}
