import { afterEach, describe, expect, it } from 'vitest';
import { loadAdvancedChartWidget } from '@/lib/advanced-chart-loader';

describe('optional advanced chart provider', () => {
    afterEach(() => {
        delete window.__TAO_PUBLIC_ENV__;
    });

    it('does not require a provider module in the default public installation', async () => {
        delete window.__TAO_PUBLIC_ENV__;
        await expect(loadAdvancedChartWidget()).resolves.toBeNull();
    });

    it('keeps the provider disabled unless it is explicitly enabled', async () => {
        window.__TAO_PUBLIC_ENV__ = { NEXT_PUBLIC_ENABLE_ADVANCED_CHARTS: 'false' };
        await expect(loadAdvancedChartWidget()).resolves.toBeNull();
    });
});
