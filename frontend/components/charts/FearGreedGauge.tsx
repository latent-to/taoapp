import React from 'react';
import { FearGreedIndex } from '@/types';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { FaXTwitter as XLogo } from 'react-icons/fa6';
import { FiThermometer } from 'react-icons/fi';

interface FearGreedGaugeProps {
    data?: FearGreedIndex | null;
}

export const FearGreedGauge: React.FC<FearGreedGaugeProps> = ({ data }) => {
    const indexValue = data?.fear_greed_index;
    const hasData = data !== null && data !== undefined && typeof indexValue === 'number';

    const getColor = (val: number | undefined) => {
        if (val === undefined) return '#4b5563'; // gray
        if (val < 25) return '#d62828'; // extreme fear
        if (val < 50) return '#ef7b45'; // fear
        if (val < 75) return '#ffd166'; // greed
        if (val < 90) return '#7cb518'; // greed
        return '#00b16a'; // extreme greed
    };

    const statusColor = getColor(hasData ? indexValue : undefined);
    const displayIndex = hasData ? indexValue : 50;
    const angle = Math.PI * (1 - displayIndex / 100);
    const pointerX = 100 + 70 * Math.cos(angle);
    const pointerY = 100 - 70 * Math.sin(angle);

    return (
        <div className="min-w-48 flex-1 rounded bg-[rgb(28,28,28)]/30 p-2 pb-1">
            <div className="mb-1 flex h-5 items-center justify-between">
                <h3 className="flex items-center gap-1 text-xs tracking-wider uppercase">
                    <FiThermometer
                        className={`h-4 w-4 ${hasData ? 'text-blue-400' : 'text-gray-600'}`}
                    />
                    <span>Fear & Greed</span>
                    <ClickableInfoTooltip
                        buttonClassName="ml-1"
                        content={
                            <a
                                href="https://x.com/mcjkula/status/1916813084984803511"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1"
                            >
                                Read more here: <XLogo className="inline-block h-3 w-3" />
                            </a>
                        }
                        iconSize={12}
                    />
                </h3>
            </div>
            <div className="flex justify-center">
                <div className="relative w-44">
                    <svg viewBox="0 0 200 120">
                        <defs>
                            <linearGradient id="gaugeGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                                <stop offset="0%" stopColor={hasData ? '#d62828' : '#374151'} />
                                <stop offset="25%" stopColor={hasData ? '#ef7b45' : '#374151'} />
                                <stop offset="50%" stopColor={hasData ? '#ffd166' : '#374151'} />
                                <stop offset="75%" stopColor={hasData ? '#7cb518' : '#374151'} />
                                <stop offset="100%" stopColor={hasData ? '#00b16a' : '#374151'} />
                            </linearGradient>
                        </defs>

                        {/* Background track */}
                        <path
                            d="M30,100 A70,70 0 0,1 170,100"
                            stroke="rgba(255,255,255,0.05)"
                            strokeWidth="16"
                            fill="none"
                            strokeLinecap="round"
                        />

                        {/* Active Gauge */}
                        <path
                            d="M30,100 A70,70 0 0,1 170,100"
                            stroke="url(#gaugeGradient)"
                            strokeWidth="10"
                            fill="none"
                            strokeLinecap="round"
                            className="transition-all duration-1000 ease-out"
                        />

                        {/* Value Text */}
                        <text
                            x="100"
                            y="80"
                            textAnchor="middle"
                            fill={hasData ? '#FFFFFF' : '#4b5563'}
                            fontSize="28"
                            fontWeight="bold"
                        >
                            {hasData ? indexValue.toFixed(0) : '—'}
                        </text>

                        {/* Sentiment Text */}
                        <text
                            x="100"
                            y="105"
                            textAnchor="middle"
                            fill={statusColor}
                            fontSize="16"
                            className="font-medium"
                        >
                            {hasData ? data?.sentiment : 'No data'}
                        </text>

                        {/* Needle/Indicator */}
                        <circle
                            cx={pointerX}
                            cy={pointerY}
                            r="6"
                            fill={hasData ? '#ffffff' : '#4b5563'}
                            stroke="#000000"
                            strokeWidth="1"
                            className="transition-all duration-1000 ease-out"
                        />
                    </svg>
                </div>
            </div>
        </div>
    );
};
