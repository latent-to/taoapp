import * as React from 'react';
import { FiInfo } from 'react-icons/fi';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface ClickableInfoTooltipProps {
    content: React.ReactNode;
    iconSize?: number;
    buttonClassName?: string;
    /** Use this to control sizing (e.g., max-w-sm, max-w-md, max-w-xl) */
    contentClassName?: string;
    side?: 'top' | 'bottom' | 'left' | 'right';
    align?: 'start' | 'center' | 'end';
    ariaLabel?: string;
    icon?: React.ReactNode;
}

export function ClickableInfoTooltip({
    content,
    iconSize = 12,
    buttonClassName,
    contentClassName,
    side = 'top',
    align = 'center',
    ariaLabel = 'More information',
    icon = <FiInfo size={iconSize} />,
}: ClickableInfoTooltipProps) {
    return (
        <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
                <Button
                    variant="ghost"
                    className={cn(
                        'text-muted-foreground hover:text-foreground h-auto w-auto p-0 transition-colors focus-visible:ring-0 focus-visible:ring-offset-0',
                        buttonClassName
                    )}
                    aria-label={ariaLabel}
                >
                    {icon}
                </Button>
            </TooltipTrigger>
            <TooltipContent
                side={side}
                align={align}
                className={cn('max-w-sm', contentClassName)}
                onClick={e => e.stopPropagation()}
            >
                {content}
            </TooltipContent>
        </Tooltip>
    );
}
