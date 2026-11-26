import { useState, useEffect, ReactNode } from 'react';

// Typewriter speed in milliseconds (lower = faster)
export const TYPEWRITER_SPEED = 7;

export interface TypewriterTextProps {
    text: string;
    speed?: number;
    onComplete?: () => void;
    renderContent?: (displayedText: string) => ReactNode;
}

export function TypewriterText({
    text,
    speed = TYPEWRITER_SPEED,
    onComplete,
    renderContent,
}: TypewriterTextProps) {
    const [displayedText, setDisplayedText] = useState('');
    const [isComplete, setIsComplete] = useState(false);

    useEffect(() => {
        if (text.length === 0) {
            setIsComplete(true);
            onComplete?.();
            return;
        }

        let currentIndex = 0;
        setDisplayedText('');
        setIsComplete(false);

        const timer = setInterval(() => {
            if (currentIndex < text.length) {
                setDisplayedText(text.slice(0, currentIndex + 1));
                currentIndex++;
            } else {
                setIsComplete(true);
                onComplete?.();
                clearInterval(timer);
            }
        }, speed);

        return () => clearInterval(timer);
    }, [text, speed, onComplete]);

    // If a custom render function is provided, use it
    if (renderContent) {
        return (
            <>
                {renderContent(displayedText)}
                {!isComplete && (
                    <span className="bg-primary ml-0.5 inline-block h-4 w-1 animate-pulse" />
                )}
            </>
        );
    }

    return (
        <>
            <span className="whitespace-pre-wrap">{displayedText}</span>
            {!isComplete && (
                <span className="bg-primary ml-0.5 inline-block h-4 w-1 animate-pulse" />
            )}
        </>
    );
}
