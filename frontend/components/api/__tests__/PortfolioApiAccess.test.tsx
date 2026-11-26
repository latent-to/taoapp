import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PortfolioApiAccess } from '@/components/api/PortfolioApiAccess';

describe('Portfolio API discovery', () => {
    it('includes the selected coldkey before interaction without advertising unsupported payments', () => {
        const html = renderToStaticMarkup(<PortfolioApiAccess coldkey="wallet-address" />);
        const document = new DOMParser().parseFromString(html, 'text/html');
        const dialog = document.querySelector('dialog');
        const request = dialog?.querySelector('code')?.textContent ?? '';
        const url = new URL(request.split("'")[1]);
        expect(url.pathname).toBe('/api/beta/portfolio/allocation');
        expect(url.searchParams.get('coldkey')).toBe('wallet-address');
        expect(dialog?.hasAttribute('open')).toBe(false);
        expect(dialog?.textContent).not.toContain('SNundefined');
        expect(dialog?.textContent).not.toContain('npx awal');
        expect(dialog?.textContent).toContain('count repeated subnet P&L once');
        expect(dialog?.querySelector('a[href="/developer/portfolio"]')).not.toBeNull();
    });
});
