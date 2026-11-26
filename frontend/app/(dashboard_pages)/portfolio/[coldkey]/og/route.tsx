import { COLDKEY_PATTERN, getPortfolioPreview } from '@/lib/portfolio-preview';
import { renderPortfolioImage } from '@/lib/portfolio-og-image';

/**
 * The Open Graph image of a wallet, for every tab under it: tabs change the table, not the
 * wallet. A route handler rather than an `opengraph-image.tsx`: Next refuses that file inside
 * the `[[...tab]]` catch-all, and one in the parent segment is dropped when the page's
 * metadata sets its own `openGraph` object (Next replaces the object whole). The page's
 * metadata links here by path, so the URL has no build hash and stays stable across deploys.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ coldkey: string }> }) {
    const { coldkey } = await params;
    // The page redirects a malformed coldkey away; its image is nothing to render.
    if (!COLDKEY_PATTERN.test(coldkey)) return new Response('Not found', { status: 404 });
    return renderPortfolioImage(await getPortfolioPreview(coldkey));
}
