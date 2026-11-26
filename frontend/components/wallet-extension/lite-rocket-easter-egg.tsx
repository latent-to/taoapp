'use client';

import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiteRocketPerformance } from './lite-rocket-performance';
import { disposeRocketPerformanceSound, prepareRocketPerformanceSound } from './lite-rocket-sound';

type RocketPhase = 'idle' | 'playing' | 'cancelled';
const TRIGGER_SEQUENCE = 'tao';

export function LiteRocketEasterEgg({ children }: { children: ReactNode }) {
    const [phase, setPhase] = useState<RocketPhase>('idle');
    const phaseRef = useRef<RocketPhase>('idle');
    const triggerSequenceRef = useRef('');
    const hasPrimedSoundRef = useRef(false);
    const targetRef = useRef<HTMLDivElement>(null);

    const disposePendingSound = useCallback(() => {
        if (!hasPrimedSoundRef.current) return;
        hasPrimedSoundRef.current = false;
        disposeRocketPerformanceSound();
    }, []);

    const cancelPerformance = useCallback(() => {
        if (phaseRef.current !== 'playing') return;

        disposePendingSound();
        phaseRef.current = 'cancelled';
        setPhase('cancelled');
    }, [disposePendingSound]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                cancelPerformance();
                return;
            }

            if (phaseRef.current !== 'idle' || event.repeat) return;

            const eventTarget = event.target;
            if (
                eventTarget instanceof HTMLElement &&
                (eventTarget.isContentEditable ||
                    eventTarget.closest('[contenteditable="true"]') ||
                    eventTarget instanceof HTMLInputElement ||
                    eventTarget instanceof HTMLTextAreaElement ||
                    eventTarget instanceof HTMLSelectElement)
            ) {
                triggerSequenceRef.current = '';
                return;
            }

            if (
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey ||
                event.key.length !== 1
            ) {
                triggerSequenceRef.current = '';
                return;
            }

            triggerSequenceRef.current =
                `${triggerSequenceRef.current}${event.key.toLowerCase()}`.slice(
                    -TRIGGER_SEQUENCE.length
                );
            if (triggerSequenceRef.current !== TRIGGER_SEQUENCE) return;

            triggerSequenceRef.current = '';
            if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

            phaseRef.current = 'playing';
            setPhase('playing');
            hasPrimedSoundRef.current = true;
            void prepareRocketPerformanceSound().catch(() => undefined);
        };

        const handleVisibilityChange = () => {
            if (document.hidden) cancelPerformance();
        };

        document.addEventListener('keydown', handleKeyDown, { capture: true });
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            document.removeEventListener('keydown', handleKeyDown, { capture: true });
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            disposePendingSound();
        };
    }, [cancelPerformance, disposePendingSound]);

    return (
        <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-10 sm:px-6">
            <div ref={targetRef} className="w-full max-w-md">
                {children}
            </div>
            {phase === 'playing' && <LiteRocketPerformance targetRef={targetRef} />}
        </main>
    );
}
