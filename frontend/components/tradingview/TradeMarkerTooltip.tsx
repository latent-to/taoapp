import { formatTradeTooltip, type TradeMarkerTooltipState } from '@/lib/trade-marks';

interface TradeMarkerTooltipProps {
    tooltip: TradeMarkerTooltipState;
    containerWidth: number;
}

export function TradeMarkerTooltip({ tooltip, containerWidth }: TradeMarkerTooltipProps) {
    const showOnLeft = tooltip.x > 200 || tooltip.x > containerWidth / 2;
    const left = showOnLeft ? tooltip.x - 12 : tooltip.x + 12;

    return (
        <div
            className="pointer-events-none absolute z-20 max-w-[240px] rounded-2xl bg-[#1c1f26] px-3 py-2 text-[13px] leading-5 text-white shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
            style={{
                left,
                top: tooltip.y,
                transform: showOnLeft ? 'translate(-100%, -50%)' : 'translateY(-50%)',
            }}
        >
            {tooltip.prints.map(print => (
                <div key={print.id}>{formatTradeTooltip(print)}</div>
            ))}
        </div>
    );
}
