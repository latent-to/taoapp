'use client';

import React, { useState, useEffect, useRef, useCallback, TouchEvent } from 'react';
import dynamic from 'next/dynamic';
import { SubnetScreenerItem } from '@/types';
import { MobileNav } from '@/components/ui/mobile-nav';
import { CommandPalette } from '@/components/ui/command-palette';
import { OpenCommandPaletteProvider } from '@/components/layout/open-command-palette';
import { usePathname } from 'next/navigation';
import { ShutdownBanner } from '@/components/shutdown-banner';

// Dynamically import Sidebar with ssr disabled
// Loading placeholder must match real sidebar width (w-56) to prevent CLS
const Sidebar = dynamic(() => import('./sidebar').then(mod => mod.Sidebar), {
    ssr: false,
    loading: () => <div className="border-border bg-background h-full w-56 border-r"></div>,
});

interface MainLayoutProps {
    children: React.ReactNode;
    subnetScreenerItems: SubnetScreenerItem[];
}

// Routes that should NOT show the sidebar (landing/marketing pages)
const LANDING_ROUTES = ['/'];

export function MainLayout({ children, subnetScreenerItems }: MainLayoutProps) {
    const pathname = usePathname();
    const [viewportHeight, setViewportHeight] = useState('100vh');
    const [isMounted, setIsMounted] = useState(false);
    const mainRef = useRef<HTMLElement>(null);
    const [touchStartY, setTouchStartY] = useState<number | null>(null);
    const [pullDistance, setPullDistance] = useState(0);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

    // Check if we're on a landing page (no sidebar)
    const isLandingPage = LANDING_ROUTES.includes(pathname);

    // Disable pull-to-reload on Savant so an open chat / draft input isn't wiped
    const disablePullToRefresh = pathname === '/savant' || pathname.startsWith('/savant/');

    // Threshold to trigger refresh
    const PULL_THRESHOLD = 110; // pixels

    // Set isMounted to true after component mounts
    useEffect(() => {
        setIsMounted(true);
    }, []);

    // Fix for mobile viewport height (addressing the 100vh issue on mobile browsers)
    useEffect(() => {
        const updateViewportHeight = () => {
            // This ensures we get the real viewport height, not including browser UI
            setViewportHeight(`${window.innerHeight}px`);
        };

        // Set it initially
        updateViewportHeight();

        // Update on resize
        window.addEventListener('resize', updateViewportHeight);

        // Clean up
        return () => window.removeEventListener('resize', updateViewportHeight);
    }, []);

    const openCommandPalette = useCallback(() => {
        setIsCommandPaletteOpen(true);
    }, []);

    // One listener for every route. The palette below is mounted on `/` and in
    // the pro app, so this must not set open state that nothing on `/ renders.
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (
                event.key !== '/' ||
                isCommandPaletteOpen ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey
            ) {
                return;
            }
            if (isTypingTarget(document.activeElement)) return;

            event.preventDefault();
            setIsCommandPaletteOpen(true);
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [isCommandPaletteOpen]);

    const handleTouchStart = (e: TouchEvent<HTMLElement>) => {
        // Skip if pull-to-refresh is disabled
        if (disablePullToRefresh) return;

        // Only track the first touch
        if (e.touches.length === 1 && mainRef.current?.scrollTop === 0) {
            setTouchStartY(e.touches[0].clientY);
            setIsRefreshing(false); // Reset refreshing state on new touch
            setPullDistance(0); // Reset pull distance
        } else {
            setTouchStartY(null); // Not a valid pull-to-refresh start
        }
    };

    const handleTouchMove = (e: TouchEvent<HTMLElement>) => {
        // Skip if pull-to-refresh is disabled
        if (disablePullToRefresh || touchStartY === null || isRefreshing) return;

        const currentY = e.touches[0].clientY;
        const distance = currentY - touchStartY;

        // Only track downward pulls
        if (distance > 0) {
            setPullDistance(distance);
            // Prevent default scroll behavior only when pulling down significantly
            // to allow normal scrolling otherwise
            if (distance > 10) {
                // We might need to prevent default scroll behavior here if it interferes
                // e.preventDefault(); // Uncomment if necessary
            }
        } else {
            // If user scrolls up after starting pull, reset
            setTouchStartY(null);
            setPullDistance(0);
        }
    };

    const handleTouchEnd = () => {
        // Skip if pull-to-refresh is disabled
        if (disablePullToRefresh || touchStartY === null || isRefreshing) return;

        if (pullDistance > PULL_THRESHOLD) {
            setIsRefreshing(true);
            // Optional: Add a small delay for visual feedback before reloading
            setTimeout(() => {
                window.location.reload();
            }, 300); // Adjust delay as needed
        }

        // Reset states after touch ends
        setTouchStartY(null);
        setPullDistance(0);
        // Keep isRefreshing true until page reloads
    };

    const commandPalette = (
        <CommandPalette
            isOpen={isCommandPaletteOpen}
            onClose={() => setIsCommandPaletteOpen(false)}
            subnets={subnetScreenerItems}
        />
    );

    // Landing pages get a clean, full-width layout without sidebar/nav.
    // Both routes render this palette from the same open flag, so `/` on the
    // landing page cannot arm a palette that only appears after navigation.
    if (isLandingPage) {
        return (
            <OpenCommandPaletteProvider open={openCommandPalette}>
                <div
                    className="flex flex-col overflow-hidden"
                    style={{ height: isMounted ? viewportHeight : '100vh' }}
                >
                    <ShutdownBanner />
                    <div className="flex min-h-0 flex-1 overflow-hidden">
                        <main
                            ref={mainRef}
                            className="scrollbar-hide flex-1 overflow-auto"
                            style={{ WebkitOverflowScrolling: 'touch' }}
                        >
                            {children}
                        </main>
                    </div>
                </div>
                {commandPalette}
            </OpenCommandPaletteProvider>
        );
    }

    // Dashboard pages get the full layout with sidebar, mobile nav, etc.
    return (
        <OpenCommandPaletteProvider open={openCommandPalette}>
            <div
                className="flex flex-col overflow-hidden"
                style={{ height: isMounted ? viewportHeight : '100vh' }}
            >
                <ShutdownBanner />
                <div className="flex min-h-0 flex-1 overflow-hidden">
                    {/* Desktop sidebar - only visible on desktop */}
                    <div className={`hidden md:block`}>
                        <Sidebar onOpenCommandPalette={openCommandPalette} />
                    </div>

                    {/* Main content */}
                    <main
                        ref={mainRef}
                        className="scrollbar-hide flex-1 overflow-auto"
                        style={{
                            WebkitOverflowScrolling: 'touch',
                            ...(disablePullToRefresh && {
                                overscrollBehavior: 'none',
                                touchAction: 'pan-x pan-y',
                            }),
                        }}
                        onTouchStart={disablePullToRefresh ? undefined : handleTouchStart}
                        onTouchMove={disablePullToRefresh ? undefined : handleTouchMove}
                        onTouchEnd={disablePullToRefresh ? undefined : handleTouchEnd}
                        onTouchCancel={disablePullToRefresh ? undefined : handleTouchEnd} // Also reset on cancel
                    >
                        {/* Pull-to-refresh indicators - only show if not disabled */}
                        {!disablePullToRefresh &&
                            touchStartY !== null &&
                            !isRefreshing &&
                            pullDistance > 0 && (
                                <div
                                    style={{
                                        textAlign: 'center',
                                        padding: '10px',
                                        position: 'absolute',
                                        top: '0',
                                        left: '0',
                                        right: '0',
                                        zIndex: 10,
                                        opacity: Math.min(pullDistance / PULL_THRESHOLD, 1), // Fade in as user pulls
                                    }}
                                >
                                    Pull to refresh
                                </div>
                            )}
                        {!disablePullToRefresh && isRefreshing && (
                            <div
                                style={{
                                    textAlign: 'center',
                                    padding: '10px',
                                    position: 'absolute',
                                    top: '0',
                                    left: '0',
                                    right: '0',
                                    zIndex: 10,
                                }}
                            >
                                Refreshing...
                            </div>
                        )}

                        <div className="h-full w-full px-2 pt-2 pb-20 md:px-2 md:pt-0 md:pb-8">
                            {children}
                        </div>
                    </main>

                    {/* Mobile Navigation */}
                    <MobileNav />
                </div>
            </div>
            {commandPalette}
        </OpenCommandPaletteProvider>
    );
}

function isTypingTarget(element: Element | null) {
    if (!element) return false;
    return (
        element.tagName === 'INPUT' ||
        element.tagName === 'TEXTAREA' ||
        element.hasAttribute('contenteditable')
    );
}
