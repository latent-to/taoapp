'use client';

/**
 * Floating Savant Chat Bubble
 *
 * A globally accessible floating chat bubble that opens the Savant MCP assistant
 * in a new browser tab. Desktop-only feature with edge-snapping positioning.
 *
 * Features:
 * - Desktop-only visibility (hidden on mobile < 768px)
 * - Edge-snapping drag behavior (snaps to 4 corners + 4 midpoints = 8 positions)
 * - Position persistence (localStorage)
 * - Keyboard shortcuts (Cmd/Ctrl+Shift+S to open Savant)
 * - Auto-hides on the dedicated /savant page
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { FiMessageCircle, FiSend } from 'react-icons/fi';
import { cn } from '@/lib/utils';
import { getSampleQueries } from '@/lib/savant-queries';

// Constants
const BUBBLE_SIZE = 56;
const EDGE_PADDING = 20;
const STORAGE_KEY = 'savant-bubble-edge';
const DRAG_THRESHOLD = 5;
const QUERIES_OFFSET = 12;

// Pages where the bubble should be hidden
const HIDDEN_PAGES = [
    '/savant',
    '/subnets',
    '/metrics',
    '/validators',
    '/blocks',
    '/explorer',
    '/pareto',
    '/tokenomics',
    '/compare',
    '/bridge',
    '/charts',
    '/map',
    '/alerts',
    '/developer/dashboard',
    '/transfer-alpha',
    '/wallet',
];

// Edge positions: 4 corners + 4 midpoints
type EdgePosition =
    | 'top-left'
    | 'top-center'
    | 'top-right'
    | 'right-center'
    | 'bottom-right'
    | 'bottom-center'
    | 'bottom-left'
    | 'left-center';

const DEFAULT_EDGE: EdgePosition = 'bottom-right';

/**
 * Calculate pixel position from edge position
 */
function getPositionFromEdge(edge: EdgePosition): { x: number; y: number } {
    if (typeof window === 'undefined') {
        return { x: EDGE_PADDING, y: EDGE_PADDING };
    }

    const { innerWidth: w, innerHeight: h } = window;
    const centerX = (w - BUBBLE_SIZE) / 2;
    const centerY = (h - BUBBLE_SIZE) / 2;
    const maxX = w - BUBBLE_SIZE - EDGE_PADDING;
    const maxY = h - BUBBLE_SIZE - EDGE_PADDING;

    switch (edge) {
        case 'top-left':
            return { x: EDGE_PADDING, y: EDGE_PADDING };
        case 'top-center':
            return { x: centerX, y: EDGE_PADDING };
        case 'top-right':
            return { x: maxX, y: EDGE_PADDING };
        case 'right-center':
            return { x: maxX, y: centerY };
        case 'bottom-right':
            return { x: maxX, y: maxY };
        case 'bottom-center':
            return { x: centerX, y: maxY };
        case 'bottom-left':
            return { x: EDGE_PADDING, y: maxY };
        case 'left-center':
            return { x: EDGE_PADDING, y: centerY };
        default:
            return { x: maxX, y: maxY };
    }
}

/**
 * Find nearest edge position from pixel coordinates
 */
function getNearestEdge(x: number, y: number): EdgePosition {
    if (typeof window === 'undefined') return DEFAULT_EDGE;

    const { innerWidth: w, innerHeight: h } = window;
    const centerX = (w - BUBBLE_SIZE) / 2;
    const centerY = (h - BUBBLE_SIZE) / 2;

    // Calculate distances to all 8 edge positions
    const edges: Array<{ edge: EdgePosition; distance: number }> = [
        { edge: 'top-left', distance: Math.hypot(x - EDGE_PADDING, y - EDGE_PADDING) },
        { edge: 'top-center', distance: Math.hypot(x - centerX, y - EDGE_PADDING) },
        {
            edge: 'top-right',
            distance: Math.hypot(x - (w - BUBBLE_SIZE - EDGE_PADDING), y - EDGE_PADDING),
        },
        {
            edge: 'right-center',
            distance: Math.hypot(x - (w - BUBBLE_SIZE - EDGE_PADDING), y - centerY),
        },
        {
            edge: 'bottom-right',
            distance: Math.hypot(
                x - (w - BUBBLE_SIZE - EDGE_PADDING),
                y - (h - BUBBLE_SIZE - EDGE_PADDING)
            ),
        },
        {
            edge: 'bottom-center',
            distance: Math.hypot(x - centerX, y - (h - BUBBLE_SIZE - EDGE_PADDING)),
        },
        {
            edge: 'bottom-left',
            distance: Math.hypot(x - EDGE_PADDING, y - (h - BUBBLE_SIZE - EDGE_PADDING)),
        },
        { edge: 'left-center', distance: Math.hypot(x - EDGE_PADDING, y - centerY) },
    ];

    return edges.reduce((nearest, current) =>
        current.distance < nearest.distance ? current : nearest
    ).edge;
}

/**
 * Load saved edge position from localStorage
 */
function loadEdge(): EdgePosition {
    if (typeof window === 'undefined') return DEFAULT_EDGE;

    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved && isValidEdge(saved)) {
            return saved as EdgePosition;
        }
    } catch (error) {
        console.error('[FloatingSavantBubble] Error loading edge:', error);
    }

    return DEFAULT_EDGE;
}

/**
 * Save edge position to localStorage
 */
function saveEdge(edge: EdgePosition): void {
    try {
        localStorage.setItem(STORAGE_KEY, edge);
    } catch (error) {
        console.error('[FloatingSavantBubble] Error saving edge:', error);
    }
}

/**
 * Type guard for EdgePosition
 */
function isValidEdge(value: string): value is EdgePosition {
    return [
        'top-left',
        'top-center',
        'top-right',
        'right-center',
        'bottom-right',
        'bottom-center',
        'bottom-left',
        'left-center',
    ].includes(value);
}

/**
 * Open Savant in a new browser tab
 */
function openSavant(query?: string) {
    const url = query ? `/savant?q=${encodeURIComponent(query)}` : '/savant';
    // Open in new tab (browsers default to tab when no window features are specified)
    window.open(url, '_blank');
}

export function FloatingSavantBubble() {
    const pathname = usePathname();
    const [isDragging, setIsDragging] = useState(false);
    const [isHovered, setIsHovered] = useState(false);
    const [edge, setEdge] = useState<EdgePosition>(DEFAULT_EDGE);
    const [isDesktop, setIsDesktop] = useState(false);
    const [windowDimensions, setWindowDimensions] = useState({ width: 0, height: 0 });
    const [dragPosition, setDragPosition] = useState<{ x: number; y: number } | null>(null);
    const [customQuery, setCustomQuery] = useState('');

    const dragStartRef = useRef<{ mouseX: number; mouseY: number; hasMoved: boolean } | null>(null);
    const dragPositionRef = useRef<{ x: number; y: number } | null>(null);

    // Compute pixel position from edge (memoized)
    const edgePosition = useMemo(() => getPositionFromEdge(edge), [edge, windowDimensions]);

    // Use drag position when dragging, otherwise use edge position
    const position = dragPosition || edgePosition;

    // Get sample queries dynamically based on pathname
    const sampleQueries = useMemo(() => getSampleQueries(pathname), [pathname]);

    // Compute queries popup position based on edge
    const queriesStyle = useMemo(() => {
        const baseStyle = { position: 'fixed' as const };

        // Guard against SSR - use windowDimensions from state instead of direct window access
        if (windowDimensions.width === 0 || windowDimensions.height === 0) {
            return {
                ...baseStyle,
                left: '0px',
                top: '0px',
            };
        }

        const { width: w, height: h } = windowDimensions;

        // For right-side positions (top-right, right-center, bottom-right)
        // Place queries to the LEFT of the bubble
        if (edge.includes('right')) {
            if (edge === 'top-right') {
                // Top-right: place queries below and to the left
                return {
                    ...baseStyle,
                    right: `${w - position.x - QUERIES_OFFSET}px`,
                    top: `${position.y + BUBBLE_SIZE + QUERIES_OFFSET}px`,
                };
            }
            if (edge === 'bottom-right') {
                // Bottom-right: place queries above and to the left
                return {
                    ...baseStyle,
                    right: `${w - position.x - QUERIES_OFFSET}px`,
                    bottom: `${h - position.y - QUERIES_OFFSET}px`,
                };
            }
            // right-center: place queries to the left, vertically centered
            return {
                ...baseStyle,
                right: `${w - position.x - QUERIES_OFFSET}px`,
                top: `${position.y}px`,
            };
        }

        // For left-side positions (top-left, left-center, bottom-left)
        // Place queries to the RIGHT of the bubble
        if (edge.includes('left')) {
            if (edge === 'top-left') {
                // Top-left: place queries below and to the right
                return {
                    ...baseStyle,
                    left: `${position.x + BUBBLE_SIZE + QUERIES_OFFSET}px`,
                    top: `${position.y + BUBBLE_SIZE + QUERIES_OFFSET}px`,
                };
            }
            if (edge === 'bottom-left') {
                // Bottom-left: place queries above and to the right
                return {
                    ...baseStyle,
                    left: `${position.x + BUBBLE_SIZE + QUERIES_OFFSET}px`,
                    bottom: `${h - position.y - QUERIES_OFFSET}px`,
                };
            }
            // left-center: place queries to the right, vertically centered
            return {
                ...baseStyle,
                left: `${position.x + BUBBLE_SIZE + QUERIES_OFFSET}px`,
                top: `${position.y}px`,
            };
        }

        // For center positions (top-center, bottom-center)
        if (edge === 'top-center') {
            // Top-center: place queries below and centered
            return {
                ...baseStyle,
                left: `${position.x}px`,
                top: `${position.y + BUBBLE_SIZE + QUERIES_OFFSET}px`,
            };
        }

        // bottom-center: place queries above and centered
        return {
            ...baseStyle,
            left: `${position.x}px`,
            bottom: `${h - position.y - QUERIES_OFFSET}px`,
        };
    }, [edge, position, windowDimensions]);

    // Check if we're on desktop (viewport >= 768px) and track window dimensions
    useEffect(() => {
        const handleResize = () => {
            setIsDesktop(window.innerWidth >= 768);
            setWindowDimensions({ width: window.innerWidth, height: window.innerHeight });
        };

        handleResize();
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    // Load saved edge on mount
    useEffect(() => {
        setEdge(loadEdge());
    }, []);

    // Keyboard shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Cmd/Ctrl + Shift + S to open Savant
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'S') {
                e.preventDefault();
                openSavant();
            }
        };

        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, []);

    // Hover handlers
    const handleMouseEnter = useCallback(() => {
        if (!isDragging) {
            setIsHovered(true);
        }
    }, [isDragging]);

    const handleMouseLeave = useCallback(() => {
        setIsHovered(false);
    }, []);

    // Drag handlers
    const handleMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        setIsHovered(false); // Hide queries when starting to drag

        dragStartRef.current = {
            mouseX: e.clientX,
            mouseY: e.clientY,
            hasMoved: false,
        };

        setIsDragging(true);
    }, []);

    const handleMouseMove = useCallback(
        (e: MouseEvent) => {
            if (!isDragging || !dragStartRef.current) return;

            const deltaX = e.clientX - dragStartRef.current.mouseX;
            const deltaY = e.clientY - dragStartRef.current.mouseY;
            const distance = Math.hypot(deltaX, deltaY);

            // Mark as moved if we've exceeded the threshold
            if (distance > DRAG_THRESHOLD) {
                dragStartRef.current.hasMoved = true;
            }

            // Update drag position to follow cursor smoothly
            const newX = e.clientX - BUBBLE_SIZE / 2;
            const newY = e.clientY - BUBBLE_SIZE / 2;

            // Constrain to viewport bounds
            const maxX = window.innerWidth - BUBBLE_SIZE;
            const maxY = window.innerHeight - BUBBLE_SIZE;
            const constrainedX = Math.max(0, Math.min(newX, maxX));
            const constrainedY = Math.max(0, Math.min(newY, maxY));

            const newPosition = { x: constrainedX, y: constrainedY };
            dragPositionRef.current = newPosition;
            setDragPosition(newPosition);
        },
        [isDragging]
    );

    const handleMouseUp = useCallback(() => {
        if (isDragging) {
            const wasDrag = dragStartRef.current?.hasMoved ?? false;

            setIsDragging(false);

            if (wasDrag && dragPositionRef.current) {
                // Snap to nearest edge on release
                const nearestEdge = getNearestEdge(
                    dragPositionRef.current.x,
                    dragPositionRef.current.y
                );
                setEdge(nearestEdge);
                saveEdge(nearestEdge);
            } else if (!wasDrag) {
                // Click (not drag) - open Savant
                openSavant();
            }

            // Clear drag position
            dragPositionRef.current = null;
            setDragPosition(null);
            dragStartRef.current = null;
        }
    }, [isDragging]);

    // Handle query click
    const handleQueryClick = useCallback((query: string) => {
        openSavant(query);
        setIsHovered(false); // Hide queries after clicking
        setCustomQuery(''); // Clear custom query input
    }, []);

    // Handle custom query submission
    const handleCustomQuerySubmit = useCallback(
        (e: React.FormEvent) => {
            e.preventDefault();
            if (customQuery.trim()) {
                openSavant(customQuery.trim());
                setIsHovered(false);
                setCustomQuery('');
            }
        },
        [customQuery]
    );

    // Attach global mouse event listeners for dragging
    useEffect(() => {
        if (isDragging) {
            window.addEventListener('mousemove', handleMouseMove);
            window.addEventListener('mouseup', handleMouseUp);
            return () => {
                window.removeEventListener('mousemove', handleMouseMove);
                window.removeEventListener('mouseup', handleMouseUp);
            };
        }
    }, [isDragging, handleMouseMove, handleMouseUp]);

    // Auto-hide on certain pages or mobile
    if (HIDDEN_PAGES.includes(pathname) || !isDesktop) {
        return null;
    }

    return (
        <>
            {/* Floating Bubble Button */}
            <button
                onMouseDown={handleMouseDown}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                className={cn(
                    'fixed z-[9999] flex items-center justify-center',
                    'h-14 w-14 rounded-full shadow-lg',
                    'bg-primary text-primary-foreground',
                    'transition-all',
                    'group',
                    isDragging
                        ? 'scale-110 cursor-grabbing duration-75'
                        : 'cursor-grab duration-200 hover:scale-110 active:scale-95'
                )}
                style={{
                    left: `${position.x}px`,
                    top: `${position.y}px`,
                    transition: isDragging ? 'none' : 'all 0.2s ease',
                }}
                aria-label="Open Savant Chat"
            >
                <FiMessageCircle className="size-icon-xl transition-transform group-hover:rotate-12" />

                {/* Pulse animation when not dragging */}
                {!isDragging && (
                    <span className="bg-primary absolute inset-0 animate-ping rounded-full opacity-20" />
                )}
            </button>

            {/* Sample Queries Popup */}
            {isHovered && !isDragging && (
                <div
                    onMouseEnter={handleMouseEnter}
                    onMouseLeave={handleMouseLeave}
                    className={cn(
                        'z-[9999] rounded-md border border-[#334155] bg-[#0c101c] shadow-lg',
                        'animate-in fade-in zoom-in-95 duration-200',
                        'w-96 overflow-hidden'
                    )}
                    style={queriesStyle}
                >
                    {/* Custom Query Input */}
                    <form
                        onSubmit={handleCustomQuerySubmit}
                        className="border-b border-[#334155] p-2"
                    >
                        <div className="relative">
                            <input
                                type="text"
                                value={customQuery}
                                onChange={e => setCustomQuery(e.target.value)}
                                placeholder="Ask anything..."
                                maxLength={1000}
                                className={cn(
                                    'w-full rounded-md border border-[#334155] bg-[#1e293b] px-3 py-2 pr-10 text-sm',
                                    'text-white placeholder:text-white/40',
                                    'focus:border-[#475569] focus:ring-1 focus:ring-[#475569] focus:outline-none'
                                )}
                            />
                            <button
                                type="submit"
                                disabled={!customQuery.trim()}
                                className={cn(
                                    'absolute top-1/2 right-1 -translate-y-1/2',
                                    'rounded p-1.5 transition-colors',
                                    customQuery.trim()
                                        ? 'text-white/70 hover:bg-[#334155] hover:text-white'
                                        : 'cursor-not-allowed text-white/30'
                                )}
                            >
                                <FiSend className="size-icon-md" />
                            </button>
                        </div>
                    </form>

                    {/* Sample Queries */}
                    {sampleQueries.length > 0 && (
                        <div className="flex flex-col gap-1 p-2">
                            {sampleQueries.map((query, index) => (
                                <button
                                    key={index}
                                    onClick={() => handleQueryClick(query)}
                                    className={cn(
                                        'rounded-md px-3 py-2.5 text-left text-sm',
                                        'hover:bg-interactive-hover transition-colors',
                                        'text-foreground/90 hover:text-foreground'
                                    )}
                                >
                                    {query}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </>
    );
}
