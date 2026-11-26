'use client';

import React, { useState, useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import { gsap } from 'gsap';

interface HalvingCountdownProps {
    estimatedDate: Date;
    isMobile?: boolean;
}

interface TimeRemaining {
    years: number;
    months: number;
    days: number;
    hours: number;
    minutes: number;
    seconds: number;
    total: number;
    totalDays: number;
}

interface FlipCardProps {
    value: number;
    isMobile: boolean;
}

function FlipCard({ value, isMobile }: FlipCardProps) {
    const [displayValue, setDisplayValue] = useState(value);
    const cardRef = useRef<HTMLDivElement>(null);
    const numberRef = useRef<HTMLDivElement>(null);
    const glowRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (value !== displayValue && numberRef.current) {
            const tl = gsap.timeline();

            // Create slot machine rolling effect
            tl.to(numberRef.current, {
                y: -20,
                opacity: 0,
                duration: 0.2,
                ease: 'power2.in',
            })
                .call(() => {
                    setDisplayValue(value);
                })
                .fromTo(
                    numberRef.current,
                    {
                        y: 20,
                        opacity: 0,
                    },
                    {
                        y: 0,
                        opacity: 1,
                        duration: 0.3,
                        ease: 'back.out(1.7)',
                    }
                );

            // Add glow pulse effect
            if (glowRef.current) {
                gsap.fromTo(
                    glowRef.current,
                    {
                        opacity: 0,
                        scale: 0.8,
                    },
                    {
                        opacity: 1,
                        scale: 1.2,
                        duration: 0.4,
                        ease: 'power2.out',
                        repeat: 1,
                        yoyo: true,
                    }
                );
            }

            // Add card shake for extra attention
            const shakeTl = gsap.timeline();
            shakeTl
                .to(cardRef.current, { x: -2, duration: 0.05 })
                .to(cardRef.current, { x: 2, duration: 0.05 })
                .to(cardRef.current, { x: -2, duration: 0.05 })
                .to(cardRef.current, { x: 2, duration: 0.05 })
                .to(cardRef.current, { x: 0, duration: 0.05 });
        }
    }, [value, displayValue]);

    const formattedValue = displayValue.toString().padStart(2, '0');

    return (
        <div ref={cardRef} className="relative">
            {/* Glow effect */}
            <div
                ref={glowRef}
                className="pointer-events-none absolute inset-0 rounded-lg opacity-0"
                style={{
                    background:
                        'radial-gradient(circle, rgba(139, 92, 246, 0.4) 0%, transparent 70%)',
                    filter: 'blur(10px)',
                }}
            />

            {/* Card container */}
            <div
                className={cn(
                    'from-card to-muted border-border relative flex items-center justify-center overflow-hidden rounded-lg border bg-gradient-to-b shadow-lg',
                    isMobile ? 'h-12 w-10' : 'h-16 w-14'
                )}
            >
                {/* Animated number */}
                <div
                    ref={numberRef}
                    className={cn(
                        'leading-none font-bold tabular-nums',
                        isMobile ? 'text-2xl' : 'text-4xl'
                    )}
                >
                    {formattedValue}
                </div>

                {/* Shine effect overlay */}
                <div
                    className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/10 via-transparent to-transparent"
                    style={{
                        clipPath: 'polygon(0 0, 100% 0, 100% 50%, 0 100%)',
                    }}
                />
            </div>
        </div>
    );
}

export function HalvingCountdown({ estimatedDate, isMobile = false }: HalvingCountdownProps) {
    const [timeRemaining, setTimeRemaining] = useState<TimeRemaining>({
        years: 0,
        months: 0,
        days: 0,
        hours: 0,
        minutes: 0,
        seconds: 0,
        total: 0,
        totalDays: 0,
    });

    useEffect(() => {
        function calculateTimeRemaining(): TimeRemaining {
            const now = Date.now();
            const target = estimatedDate.getTime();
            const difference = target - now;

            if (difference <= 0) {
                return {
                    years: 0,
                    months: 0,
                    days: 0,
                    hours: 0,
                    minutes: 0,
                    seconds: 0,
                    total: 0,
                    totalDays: 0,
                };
            }

            const totalDays = Math.floor(difference / 1000 / 60 / 60 / 24);
            const seconds = Math.floor((difference / 1000) % 60);
            const minutes = Math.floor((difference / 1000 / 60) % 60);
            const hours = Math.floor((difference / 1000 / 60 / 60) % 24);

            // For long durations, calculate years, months, days
            // Use 30 days/month to avoid months >= 12
            const totalMonths = Math.floor(totalDays / 30);
            const years = Math.floor(totalMonths / 12);
            const months = totalMonths % 12;
            const days = totalDays % 30;

            return { years, months, days, hours, minutes, seconds, total: difference, totalDays };
        }

        // Initial calculation
        setTimeRemaining(calculateTimeRemaining());

        // Update every second
        const interval = setInterval(() => {
            setTimeRemaining(calculateTimeRemaining());
        }, 1000);

        return () => clearInterval(interval);
    }, [estimatedDate]);

    // If 100+ days, show all 6 units; otherwise show 4 units
    const timeUnits =
        timeRemaining.totalDays >= 100
            ? [
                  { label: 'Years', value: timeRemaining.years },
                  { label: 'Months', value: timeRemaining.months },
                  { label: 'Days', value: timeRemaining.days },
                  { label: 'Hours', value: timeRemaining.hours },
                  { label: 'Minutes', value: timeRemaining.minutes },
                  { label: 'Seconds', value: timeRemaining.seconds },
              ]
            : [
                  { label: 'Days', value: timeRemaining.totalDays },
                  { label: 'Hours', value: timeRemaining.hours },
                  { label: 'Minutes', value: timeRemaining.minutes },
                  { label: 'Seconds', value: timeRemaining.seconds },
              ];

    return (
        <div className="bg-card border-border rounded-lg border p-4">
            <div className="mb-4 flex items-center gap-2">
                <h3
                    className={cn('leading-none font-semibold', isMobile ? 'text-sm' : 'text-base')}
                >
                    Halving Countdown
                </h3>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
                {timeUnits.map(({ label, value }) => (
                    <div key={label} className="flex flex-col items-center justify-center gap-3">
                        <FlipCard value={value} isMobile={isMobile} />
                        <div
                            className={cn(
                                'text-muted-foreground leading-none font-medium',
                                isMobile ? 'text-[10px]' : 'text-xs'
                            )}
                        >
                            {label}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
