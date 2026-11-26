'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Identicon } from '@polkadot/react-identicon';
import { cn } from '@/lib/utils';
import { logoImageSrc, logoLoadState, normalizeLogoUrl, recordLogoError } from '@/lib/logo-src';

interface ValidatorLogoProps {
    hotkey: string;
    /** Identity image URL from the API (`logo_url`); '' or undefined when unset. */
    logoUrl?: string | null;
    /** Pixel size (square). */
    size?: number;
    className?: string;
}

/**
 * A validator's identity logo, with the hotkey identicon as the fallback:
 * roughly one in four identity-bearing hotkeys sets an image on chain, a URL
 * that fails to load must not leave a hole, and a slow one (some are 500 KB
 * off a free image host) keeps the identicon until the logo has decoded.
 */
export function ValidatorLogo({ hotkey, logoUrl, size = 18, className }: ValidatorLogoProps) {
    const [failed, setFailed] = useState<string | null>(null);
    const [loaded, setLoaded] = useState<string | null>(null);
    // Set once the optimizer request failed; the original URL is then tried directly.
    const [direct, setDirect] = useState<string | null>(null);
    const imgRef = useRef<HTMLImageElement>(null);
    const normalized = normalizeLogoUrl(logoUrl);
    const src =
        normalized && normalized !== failed && logoLoadState(normalized) !== 'failed'
            ? normalized
            : null;
    const loadDirect = src !== null && (direct === src || logoLoadState(src) === 'direct');
    const imgSrc = src && !loadDirect ? logoImageSrc(src) : src;

    const onFail = () => {
        if (!src) return;
        const wasProxied = imgSrc !== src;
        recordLogoError(src, wasProxied);
        if (wasProxied) setDirect(src);
        else setFailed(src);
    };

    // Swap the identicon out only once the bitmap is decoded: with `decoding="async"`
    // the load event fires before the first paint, which showed as a blank circle.
    const reveal = (img: HTMLImageElement, url: string) => {
        const done = () => setLoaded(url);
        if (typeof img.decode === 'function') img.decode().then(done, done);
        else done();
    };

    // A cached image can be complete before React attaches `onLoad` (hydration,
    // or a src swap that resolves synchronously); read the element's state once.
    useEffect(() => {
        const img = imgRef.current;
        if (!src || !img || !img.complete) return;
        if (img.naturalWidth > 0) reveal(img, src);
        else onFail();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- reveal/onFail only read src and imgSrc
    }, [src, imgSrc]);

    if (!src) {
        return <Identicon value={hotkey} size={size} className={className} />;
    }
    const ready = loaded === src;
    return (
        <span
            className={cn('relative inline-block shrink-0 overflow-hidden rounded-full', className)}
            style={{ width: size, height: size }}
        >
            {!ready && <Identicon value={hotkey} size={size} className="absolute inset-0" />}
            {/* eslint-disable-next-line @next/next/no-img-element -- remote identity URL, sized by the caller */}
            <img
                ref={imgRef}
                src={imgSrc ?? undefined}
                alt=""
                width={size}
                height={size}
                className={cn(
                    'absolute inset-0 h-full w-full object-cover',
                    ready ? 'opacity-100' : 'opacity-0'
                )}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onLoad={e => reveal(e.currentTarget, src)}
                onError={onFail}
            />
        </span>
    );
}
