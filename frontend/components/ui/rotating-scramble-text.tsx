import { useEffect, useRef } from 'react';
import { gsap } from 'gsap';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';
import { cn } from '@/lib/utils';

// Register GSAP plugin
gsap.registerPlugin(ScrambleTextPlugin);

interface RotatingScrambleTextProps {
    queries: string[];
    className?: string;
    scrambleDuration?: number;
    displayDuration?: number;
    scrambleChars?: string;
    onQueryChange?: (query: string, index: number) => void;
}

export function RotatingScrambleText({
    queries,
    className,
    scrambleDuration = 1.2,
    displayDuration = 3.5,
    scrambleChars = 'upperAndLowerCase',
    onQueryChange,
}: RotatingScrambleTextProps) {
    const textRef = useRef<HTMLSpanElement>(null);
    const currentIndexRef = useRef(0);

    useEffect(() => {
        if (!textRef.current || queries.length === 0) return;

        // Create a timeline for rotating through queries
        const tl = gsap.timeline({ repeat: -1 });

        queries.forEach((query, index) => {
            // Scramble to the current query
            tl.to(textRef.current, {
                duration: scrambleDuration,
                scrambleText: {
                    text: query,
                    chars: scrambleChars,
                    revealDelay: 0.3,
                    speed: 0.5,
                },
                ease: 'power2.out',
                onStart: () => {
                    currentIndexRef.current = index;
                    onQueryChange?.(query, index);
                },
            });

            // Hold the text visible
            tl.to(textRef.current, {
                duration: displayDuration,
                // Just a pause, no animation
            });

            // Scramble out to ellipsis (except for last iteration before loop)
            if (index < queries.length - 1) {
                tl.to(textRef.current, {
                    duration: scrambleDuration * 0.6,
                    scrambleText: {
                        text: '...',
                        chars: '•·∙',
                        revealDelay: 0.1,
                        speed: 0.7,
                    },
                    ease: 'power2.in',
                });
            }
        });

        return () => {
            tl.kill();
        };
    }, [queries, scrambleDuration, displayDuration, scrambleChars, onQueryChange]);

    return (
        <span ref={textRef} className={cn('inline whitespace-nowrap', className)}>
            {queries[0] || '...'}
        </span>
    );
}
