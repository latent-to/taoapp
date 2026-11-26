import { FiLoader } from 'react-icons/fi';
import { cn } from '@/lib/utils';
import { useEffect, useRef } from 'react';
import { gsap } from 'gsap';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';

// Register GSAP plugin
gsap.registerPlugin(ScrambleTextPlugin);

interface LoadingSpinnerProps {
    message?: string;
    size?: 'sm' | 'md' | 'lg';
    className?: string;
}

export function LoadingSpinner({
    message = 'Loading...',
    size = 'md',
    className,
}: LoadingSpinnerProps) {
    const messageRef = useRef<HTMLSpanElement>(null);

    const sizeClasses = {
        sm: 'h-4 w-4',
        md: 'h-6 w-6',
        lg: 'h-8 w-8',
    };

    const textSizeClasses = {
        sm: 'text-sm',
        md: 'text-base',
        lg: 'text-lg',
    };

    useEffect(() => {
        if (!messageRef.current) return;

        // Create a timeline for the scrambling effect
        const tl = gsap.timeline({ repeat: -1, repeatDelay: 0.5 });

        // Initial scramble effect
        tl.to(messageRef.current, {
            duration: 0.8,
            scrambleText: {
                text: message,
                chars: 'upperAndLowerCase',
                revealDelay: 0.2,
                speed: 0.6,
            },
            ease: 'power2.out',
        });

        // Brief pause showing the complete message
        tl.to(messageRef.current, {
            duration: 1.5,
            // Just a pause, no animation
        });

        // Scramble back to dots
        tl.to(messageRef.current, {
            duration: 0.6,
            scrambleText: {
                text: '...',
                chars: '•·∙',
                revealDelay: 0.1,
                speed: 0.6,
            },
            ease: 'power2.in',
        });

        return () => {
            tl.kill();
        };
    }, [message]);

    return (
        <div className={cn('flex items-center justify-center', className)}>
            <div className="text-muted-foreground flex items-center space-x-3">
                <FiLoader className={cn('animate-spin', sizeClasses[size])} />
                <span ref={messageRef} className={cn(textSizeClasses[size], 'font-mono')}>
                    {message}
                </span>
            </div>
        </div>
    );
}
