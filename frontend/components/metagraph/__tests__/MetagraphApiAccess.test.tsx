import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MetagraphApiAccess } from '../MetagraphApiAccess';

describe('MetagraphApiAccess initial HTML', () => {
    it('includes the request and documentation links before JavaScript or interaction', () => {
        const html = renderToStaticMarkup(<MetagraphApiAccess netuid={64} />);
        const document = new DOMParser().parseFromString(html, 'text/html');
        const dialog = document.querySelector('dialog');

        expect(dialog).not.toBeNull();
        expect(dialog?.hasAttribute('open')).toBe(false);
        expect(dialog?.querySelector('code')?.textContent).toContain(
            'https://api.tao.app/api/beta/analytics/subnets/metagraph/64'
        );
        expect(dialog?.querySelector('code')?.textContent).toContain('$TAO_API_KEY');
        expect(dialog?.querySelector('a[href="/developer/metagraph"]')).not.toBeNull();
        expect(dialog?.querySelector('a[href="https://api.tao.app/docs"]')).not.toBeNull();
        expect(dialog?.textContent).not.toContain('x402');
        expect(dialog?.textContent).not.toContain('npx awal');
        expect(document.getElementById(dialog!.getAttribute('aria-labelledby')!)).not.toBeNull();
    });

    it('renders the selected subnet and encoded historical timestamp in the initial request', () => {
        const timestamp = '2026-10-01T12:00:00';
        const html = renderToStaticMarkup(<MetagraphApiAccess netuid={4} timestamp={timestamp} />);
        const document = new DOMParser().parseFromString(html, 'text/html');
        const request = document.querySelector('code')!.textContent!;
        const url = new URL(request.split("'")[1]);

        expect(url.pathname).toBe('/api/beta/analytics/subnets/metagraph/4');
        expect(url.searchParams.get('timestamp')).toBe(timestamp);
    });
});
