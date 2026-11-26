'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Options for the horizontal drag-to-scroll hook.
 */
interface UseHorizontalDragScrollOptions {
    /**
     * Allow drag-to-scroll from interactive elements (button, a) with
     * automatic click suppression when movement exceeds the dead-zone.
     *
     * - `false` (default): interactive elements are hard-skipped; drag
     *   never starts from them.
     * - `true`: ALL interactive elements inside the container become
     *   drag-scroll sources (good for tag bars where everything is a button).
     * - `string` (CSS selector, e.g. `'thead'`): only interactive elements
     *   that are descendants of matching ancestors become drag-scroll sources.
     *   Others are still hard-skipped.
     */
    dragFromInteractive?: boolean | string;
}

/** Dead-zone in px before a pointer-down is promoted to a drag. */
const DEAD_ZONE_NORMAL = 4;
/** Larger dead-zone for interactive elements to avoid accidental drags. */
const DEAD_ZONE_INTERACTIVE = 6;

/**
 * Hook that enables horizontal drag-to-scroll on a container element.
 * Also tracks whether the container content overflows horizontally.
 *
 * Coexists with dnd-kit column reordering by always hard-skipping
 * `[data-dnd-kit-drag-handle]`, `input`, `select`, and `textarea`.
 */
export function useHorizontalDragScroll<T extends HTMLElement = HTMLDivElement>(
    options: UseHorizontalDragScrollOptions = {}
) {
    const { dragFromInteractive = false } = options;
    const ref = useRef<T>(null);
    const [isOverflowing, setIsOverflowing] = useState(false);

    const checkOverflow = useCallback(() => {
        const el = ref.current;
        if (!el) return;
        setIsOverflowing(el.scrollWidth > el.clientWidth + 1);
    }, []);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;

        // Initial check
        checkOverflow();

        // Re-check on resize (container and its first child / table)
        const ro = new ResizeObserver(checkOverflow);
        ro.observe(el);
        const firstChild = el.firstElementChild;
        if (firstChild) ro.observe(firstChild);

        // ── Drag-to-scroll state ──────────────────────────────────
        let isDown = false;
        let startX = 0;
        let scrollLeft = 0;
        let hasMoved = false;
        /** Whether the current drag started from a soft-skip element */
        let fromInteractive = false;
        /** Flag checked by the capture-phase click handler */
        let clickSuppressed = false;

        // ── Skip classification ───────────────────────────────────

        /** Always skip — never start drag-scroll */
        const isHardSkip = (target: HTMLElement): boolean => {
            if (target.closest('[data-dnd-kit-drag-handle]')) return true;
            if (target.closest('input, select, textarea')) return true;
            return false;
        };

        /**
         * Soft-skip: the element is interactive (button/a) but we allow
         * drag-scroll from it when `dragFromInteractive` is enabled.
         * Returns `true` when the target IS interactive AND should be
         * treated as a soft-skip (drag OR click, decided by movement).
         */
        const isSoftSkip = (target: HTMLElement): boolean => {
            const interactive = target.closest('button, a');
            if (!interactive) return false;

            if (dragFromInteractive === true) return true;
            if (typeof dragFromInteractive === 'string') {
                return !!target.closest(dragFromInteractive);
            }
            return false; // dragFromInteractive is false → not soft, will be hard-skipped below
        };

        /**
         * Legacy hard-skip for interactive elements when
         * `dragFromInteractive` doesn't cover them.
         */
        const isInteractiveHardSkip = (target: HTMLElement): boolean => {
            if (target.closest('button, a')) return true;
            return false;
        };

        // ── Capture-phase click handler (suppresses click after drag) ─
        const onClickCapture = (e: MouseEvent) => {
            if (clickSuppressed) {
                e.preventDefault();
                e.stopPropagation();
                clickSuppressed = false;
            }
        };
        if (dragFromInteractive) {
            el.addEventListener('click', onClickCapture, true);
        }

        // ── Pointer handlers ──────────────────────────────────────

        const onPointerDown = (e: PointerEvent) => {
            if (e.button !== 0) return;

            const target = e.target as HTMLElement;

            // Always skip dnd handles, inputs, etc.
            if (isHardSkip(target)) return;

            const soft = isSoftSkip(target);

            if (soft) {
                // Only mouse can trigger drag from interactive elements;
                // touch/pen use native scroll which already works fine.
                if (e.pointerType !== 'mouse') return;

                // Do NOT preventDefault — the click must still be able to fire
                // if the user doesn't drag.
                isDown = true;
                hasMoved = false;
                fromInteractive = true;
                startX = e.clientX;
                scrollLeft = el.scrollLeft;
                el.style.userSelect = 'none';
                return;
            }

            // Not soft-skip — check if it's an uncovered interactive element
            if (isInteractiveHardSkip(target)) return;

            // Normal (non-interactive) area — always start drag
            e.preventDefault();
            isDown = true;
            hasMoved = false;
            fromInteractive = false;
            startX = e.clientX;
            scrollLeft = el.scrollLeft;
            el.style.userSelect = 'none';
        };

        const onPointerMove = (e: PointerEvent) => {
            if (!isDown) return;
            const dx = e.clientX - startX;
            const deadZone = fromInteractive ? DEAD_ZONE_INTERACTIVE : DEAD_ZONE_NORMAL;
            if (!hasMoved && Math.abs(dx) < deadZone) return;
            if (!hasMoved) {
                hasMoved = true;
                el.style.cursor = 'grabbing';
                window.getSelection()?.removeAllRanges();
            }
            e.preventDefault();
            el.scrollLeft = scrollLeft - dx;
        };

        const onPointerUp = () => {
            if (!isDown) return;
            isDown = false;
            el.style.cursor = '';
            el.style.userSelect = '';

            if (hasMoved && fromInteractive) {
                // Suppress the click that will fire after this pointerup
                clickSuppressed = true;
                // Safety fallback: reset if click never fires (e.g. pointer
                // released outside the original element)
                requestAnimationFrame(() => {
                    clickSuppressed = false;
                });
            }
        };

        el.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('pointermove', onPointerMove);
        document.addEventListener('pointerup', onPointerUp);
        document.addEventListener('pointercancel', onPointerUp);

        return () => {
            ro.disconnect();
            if (dragFromInteractive) {
                el.removeEventListener('click', onClickCapture, true);
            }
            el.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('pointermove', onPointerMove);
            document.removeEventListener('pointerup', onPointerUp);
            document.removeEventListener('pointercancel', onPointerUp);
        };
    }, [checkOverflow, dragFromInteractive]);

    return { ref, isOverflowing };
}
