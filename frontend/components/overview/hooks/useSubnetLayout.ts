import { useState, useEffect, useCallback, useRef } from 'react';

interface UseSubnetLayoutParams {
    isMounted: boolean;
    rightSplitRatio: number;
    setRightSplitRatio: (ratio: number) => void;
}

interface UseSubnetLayoutResult {
    isMobile: boolean;
    isDraggingRight: boolean;
    handleRightMouseDown: (e: React.MouseEvent) => void;
    handleRightMouseMove: (e: MouseEvent) => void;
    handleRightMouseUp: () => void;
    containerRef: React.RefObject<HTMLDivElement | null>;
    scrollRef: React.RefObject<number>;
    handleTabChange: (newTab: string) => void;
}

export function useSubnetLayout({
    isMounted,
    rightSplitRatio,
    setRightSplitRatio,
}: UseSubnetLayoutParams): UseSubnetLayoutResult {
    const [isMobile, setIsMobile] = useState(false);
    const [isDraggingRight, setIsDraggingRight] = useState<boolean>(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<number>(0);

    // Mobile detection with debounced resize handler
    useEffect(() => {
        let timeoutId: NodeJS.Timeout;

        const checkIsMobile = () => {
            clearTimeout(timeoutId);
            timeoutId = setTimeout(() => {
                setIsMobile(window.innerWidth < 768);
            }, 150);
        };

        // Initial check
        setIsMobile(window.innerWidth < 768);

        window.addEventListener('resize', checkIsMobile);
        return () => {
            window.removeEventListener('resize', checkIsMobile);
            clearTimeout(timeoutId);
        };
    }, []);

    // Drag handlers for the right splitter
    const handleRightMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        setIsDraggingRight(true);
    }, []);

    const handleRightMouseMove = useCallback(
        (e: MouseEvent) => {
            if (!isDraggingRight || !containerRef.current) return;

            const container = containerRef.current;
            const rect = container.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const newRatio = Math.max(0.3, Math.min(0.8, x / rect.width));
            setRightSplitRatio(newRatio);
        },
        [isDraggingRight, setRightSplitRatio]
    );

    const handleRightMouseUp = useCallback(() => {
        setIsDraggingRight(false);
    }, []);

    // Add event listeners for mouse events
    useEffect(() => {
        if (isDraggingRight) {
            document.addEventListener('mousemove', handleRightMouseMove);
            document.addEventListener('mouseup', handleRightMouseUp);
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
        } else {
            document.removeEventListener('mousemove', handleRightMouseMove);
            document.removeEventListener('mouseup', handleRightMouseUp);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        }

        return () => {
            document.removeEventListener('mousemove', handleRightMouseMove);
            document.removeEventListener('mouseup', handleRightMouseUp);
        };
    }, [isDraggingRight, handleRightMouseMove, handleRightMouseUp]);

    // Tab change handler with scroll position preservation
    const handleTabChange = useCallback((newTab: string) => {
        scrollRef.current = window.scrollY;
    }, []);

    return {
        isMobile,
        isDraggingRight,
        handleRightMouseDown,
        handleRightMouseMove,
        handleRightMouseUp,
        containerRef,
        scrollRef,
        handleTabChange,
    };
}
