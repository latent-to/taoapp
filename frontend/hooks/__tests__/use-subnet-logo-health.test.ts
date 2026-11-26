import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useSubnetLogoHealth } from '@/hooks/use-subnet-logo-health';

/** Minimal Image stand-in: resolves load/error by URL suffix. */
class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 0;
    private _src = '';
    set src(value: string) {
        this._src = value;
        queueMicrotask(() => {
            if (value.endsWith('/broken.png')) {
                this.onerror?.();
            } else {
                this.naturalWidth = 64;
                this.onload?.();
            }
        });
    }
    get src() {
        return this._src;
    }
}

describe('useSubnetLogoHealth', () => {
    const originalImage = globalThis.Image;
    beforeEach(() => {
        globalThis.Image = FakeImage as unknown as typeof Image;
    });
    afterEach(() => {
        globalThis.Image = originalImage;
    });

    it('reports unset for empty values', () => {
        const { result } = renderHook(() => useSubnetLogoHealth(''));
        expect(result.current).toEqual({ status: 'unset' });
        const { result: nullResult } = renderHook(() => useSubnetLogoHealth(null));
        expect(nullResult.current).toEqual({ status: 'unset' });
    });

    it('reports invalid for values the logo normaliser rejects', () => {
        const { result } = renderHook(() => useSubnetLogoHealth('not a url'));
        expect(result.current).toEqual({ status: 'invalid', url: 'not a url' });
    });

    it('reports ok when the image loads', async () => {
        const { result } = renderHook(() =>
            useSubnetLogoHealth('https://example.org/logo-fresh-1.png')
        );
        expect(result.current.status).toBe('checking');
        await waitFor(() => expect(result.current.status).toBe('ok'));
    });

    it('reports broken when the image fails to load', async () => {
        const { result } = renderHook(() => useSubnetLogoHealth('https://example.org/broken.png'));
        await waitFor(() => expect(result.current.status).toBe('broken'));
    });

    it('follows a changed URL', async () => {
        const { result, rerender } = renderHook(({ url }) => useSubnetLogoHealth(url), {
            initialProps: { url: 'https://example.org/broken.png' },
        });
        await waitFor(() => expect(result.current.status).toBe('broken'));
        rerender({ url: 'https://example.org/logo-fresh-2.png' });
        await waitFor(() => expect(result.current.status).toBe('ok'));
    });
});
