import React, { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';

export interface SubnetPrice {
    id: number;
    name: string;
    description?: string;
    open: number;
    high: number;
    low: number;
    close: number;
    change: string;
    isPositive: boolean;
}

interface MarqueeProps {
    items: SubnetPrice[];
    speed?: number;
    pauseOnHover?: boolean;
    direction?: 'left' | 'right';
    className?: string;
}

export function Marquee({
    items,
    speed = 30,
    pauseOnHover = true,
    direction = 'left',
    className,
}: MarqueeProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const scrollerRef = useRef<HTMLDivElement>(null);
    const [isPaused, setIsPaused] = useState(false);
    const scrollPosRef = useRef(0);
    const animationRef = useRef<number | null>(null);

    // Set up animation once
    useEffect(() => {
        if (!containerRef.current || !scrollerRef.current) return;

        const scrollContainer = containerRef.current;
        const scroller = scrollerRef.current;

        // Clone the scroller content to create the infinite scroll effect
        const scrollerContent = Array.from(scroller.children);
        scrollerContent.forEach(item => {
            const clone = item.cloneNode(true);
            scroller.appendChild(clone);
        });

        // Event listeners for pausing on hover
        const handleMouseEnter = () => {
            if (pauseOnHover) {
                setIsPaused(true);
            }
        };

        const handleMouseLeave = () => {
            setIsPaused(false);
        };

        if (pauseOnHover) {
            scrollContainer.addEventListener('mouseenter', handleMouseEnter);
            scrollContainer.addEventListener('mouseleave', handleMouseLeave);
        }

        return () => {
            if (animationRef.current) {
                cancelAnimationFrame(animationRef.current);
            }

            if (pauseOnHover) {
                scrollContainer.removeEventListener('mouseenter', handleMouseEnter);
                scrollContainer.removeEventListener('mouseleave', handleMouseLeave);
            }
        };
    }, [pauseOnHover]); // Only run once for setup and when pauseOnHover changes

    // Separate effect for animation that runs continuously
    useEffect(() => {
        if (!scrollerRef.current) return;

        const scroller = scrollerRef.current;

        const animate = () => {
            if (!isPaused) {
                if (direction === 'left') {
                    scrollPosRef.current += speed / 60;
                    if (scrollPosRef.current >= scroller.scrollWidth / 2) {
                        scrollPosRef.current = 0;
                    }
                } else {
                    scrollPosRef.current -= speed / 60;
                    if (scrollPosRef.current <= 0) {
                        scrollPosRef.current = scroller.scrollWidth / 2;
                    }
                }

                scroller.style.transform = `translateX(${direction === 'left' ? -scrollPosRef.current : scrollPosRef.current}px)`;
            }

            animationRef.current = requestAnimationFrame(animate);
        };

        animationRef.current = requestAnimationFrame(animate);

        return () => {
            if (animationRef.current) {
                cancelAnimationFrame(animationRef.current);
            }
        };
    }, [direction, speed, isPaused]);

    return (
        <TooltipProvider delayDuration={0}>
            <div
                ref={containerRef}
                className={cn(
                    'bg-card border-border w-full overflow-hidden rounded-lg border',
                    className
                )}
            >
                <div ref={scrollerRef} className="inline-flex">
                    {items.map(item => (
                        <div
                            key={item.id}
                            className="border-border flex min-w-[250px] items-center border-r px-6 py-4 last:border-r-0"
                        >
                            <div className="flex flex-col">
                                <div className="flex items-center font-semibold">
                                    {item.name}
                                    {item.description && (
                                        <ClickableInfoTooltip
                                            buttonClassName="ml-1"
                                            content={<p className="max-w-xs">{item.description}</p>}
                                            iconSize={12}
                                        />
                                    )}
                                </div>
                                <div className="text-xl font-bold">{item.close.toFixed(2)}</div>
                                <div
                                    className={cn(
                                        'flex items-center text-sm',
                                        item.isPositive ? 'text-green-500' : 'text-red-500'
                                    )}
                                >
                                    <span>
                                        {item.isPositive ? '▲' : '▼'} {item.change}
                                    </span>
                                </div>
                            </div>
                            <div className="ml-6 text-sm">
                                <div className="flex justify-between space-x-3">
                                    <span className="text-muted-foreground">O:</span>
                                    <span>{item.open.toFixed(2)}</span>
                                </div>
                                <div className="flex justify-between space-x-3">
                                    <span className="text-muted-foreground">H:</span>
                                    <span>{item.high.toFixed(2)}</span>
                                </div>
                                <div className="flex justify-between space-x-3">
                                    <span className="text-muted-foreground">L:</span>
                                    <span>{item.low.toFixed(2)}</span>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </TooltipProvider>
    );
}
