import { RecycleOrBurn } from '@/types';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export interface OwnerIncentiveProps {
    value: number;
    recycleOrBurn?: RecycleOrBurn;
    format?: (value: number) => string;
}

function OwnerIncentive({ value, recycleOrBurn, format }: OwnerIncentiveProps) {
    // add a highlight to the value and a tooltip that says
    // "Owner incentive is burned"
    return (
        <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
                <span
                    className="ml-1 inline-flex cursor-help items-center text-orange-500"
                    aria-label="Owner incentive"
                >
                    {format ? format(value) : value}
                </span>
            </TooltipTrigger>
            <TooltipContent>
                <div className="space-y-1">
                    {recycleOrBurn === RecycleOrBurn.RECYCLE && (
                        <div className="text-muted-foreground text-xs">
                            Owner incentive is recycled
                        </div>
                    )}
                    {recycleOrBurn === RecycleOrBurn.BURN && (
                        <div className="text-muted-foreground text-xs">
                            Owner incentive is burned
                        </div>
                    )}
                </div>
            </TooltipContent>
        </Tooltip>
    );
}

export default OwnerIncentive;
