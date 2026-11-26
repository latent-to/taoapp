import { useEffect, useRef } from 'react';
import { gsap } from 'gsap';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';
import { cn } from '@/lib/utils';

// Register GSAP plugin
gsap.registerPlugin(ScrambleTextPlugin);

interface ScrambleTextProps {
    text: string;
    className?: string;
    /** Animation mode: 'loop' repeats the scramble effect, 'once' plays once then stops */
    mode?: 'loop' | 'once';
    /** Characters to use for scrambling effect */
    scrambleChars?: 'upperAndLowerCase' | 'lowerCase' | 'upperCase' | 'numbers' | string;
    /** Duration of the scramble animation in seconds */
    duration?: number;
    /** Speed of character reveals (0-1, higher is faster) */
    speed?: number;
    /** Delay between character reveals */
    revealDelay?: number;
    /** Delay between loop iterations (only applies to 'loop' mode) */
    repeatDelay?: number;
    /** Placeholder text to show initially and between loops */
    placeholder?: string;
    /** Callback fired when animation completes (for 'once' mode) */
    onComplete?: () => void;
}

export function ScrambleText({
    text,
    className,
    mode = 'once',
    scrambleChars = 'upperAndLowerCase',
    duration = 0.8,
    speed = 0.6,
    revealDelay = 0.2,
    repeatDelay = 0.5,
    placeholder = '...',
    onComplete,
}: ScrambleTextProps) {
    const textRef = useRef<HTMLSpanElement>(null);
    const timelineRef = useRef<gsap.core.Timeline | null>(null);

    useEffect(() => {
        if (!textRef.current) return;

        // Kill any existing timeline
        if (timelineRef.current) {
            timelineRef.current.kill();
        }

        if (mode === 'once') {
            // Single scramble animation
            timelineRef.current = gsap.timeline({
                onComplete: onComplete,
            });

            timelineRef.current.to(textRef.current, {
                duration,
                scrambleText: {
                    text,
                    chars: scrambleChars,
                    revealDelay,
                    speed,
                },
                ease: 'power2.out',
            });
        } else {
            // Looping scramble animation (similar to loading spinner)
            timelineRef.current = gsap.timeline({
                repeat: -1,
                repeatDelay,
            });

            // Scramble to target text
            timelineRef.current.to(textRef.current, {
                duration,
                scrambleText: {
                    text,
                    chars: scrambleChars,
                    revealDelay,
                    speed,
                },
                ease: 'power2.out',
            });

            // Pause showing the complete text
            timelineRef.current.to(textRef.current, {
                duration: 1.5,
            });

            // Scramble back to placeholder
            timelineRef.current.to(textRef.current, {
                duration: duration * 0.75,
                scrambleText: {
                    text: placeholder,
                    chars:
                        typeof scrambleChars === 'string' && scrambleChars.length > 10
                            ? scrambleChars
                            : '•·∙',
                    revealDelay: revealDelay * 0.5,
                    speed,
                },
                ease: 'power2.in',
            });
        }

        return () => {
            if (timelineRef.current) {
                timelineRef.current.kill();
            }
        };
    }, [
        text,
        mode,
        scrambleChars,
        duration,
        speed,
        revealDelay,
        repeatDelay,
        placeholder,
        onComplete,
    ]);

    return (
        <span ref={textRef} className={cn('font-mono', className)}>
            {mode === 'once' ? text : placeholder}
        </span>
    );
}
