'use client';

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ScrambleText } from '@/components/ui/scramble-text';
import { useReadContract } from 'wagmi';
import { vTAOAbi } from '@/evm/abi/vTAO';
import { TOKEN_ADDRESSES, CHAIN_IDS } from '@/evm/constants';
import Image from 'next/image';
import { RAO_PER_TAO } from '@/lib/subtensor-utils';

const REFECTH_INTERVAL = 500; // refetch this data every 0.5 seconds

export function VTAOMetrics() {
    const { data: vTAOExchangeRate } = useReadContract({
        address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
        abi: vTAOAbi,
        functionName: 'vTAOtoTAO',
        args: [BigInt(1e18)],
        chainId: CHAIN_IDS['btevm']!,
        query: {
            refetchInterval: REFECTH_INTERVAL,
        },
    });

    const { data: currentvTAOStake } = useReadContract({
        address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
        abi: vTAOAbi,
        functionName: 'getCurrentStake',
        args: [0],
        chainId: CHAIN_IDS['btevm']!,
        query: {
            refetchInterval: REFECTH_INTERVAL,
        },
    });

    const { data: currentvTAOSupply } = useReadContract({
        address: TOKEN_ADDRESSES['vTAO']['btevm'] as `0x${string}`,
        abi: vTAOAbi,
        functionName: 'totalSupply',
        chainId: CHAIN_IDS['btevm']!,
        query: {
            refetchInterval: REFECTH_INTERVAL,
        },
    });

    // Format large numbers
    const formatNumber = (value: bigint | undefined, denom: number, places: number = 2) => {
        if (!value) return '0';
        const num = Number(value) / denom;
        if (num >= 1000000) {
            return (num / 1000000).toFixed(places) + 'M';
        } else if (num >= 1000) {
            return (num / 1000).toFixed(places) + 'K';
        }
        return num.toFixed(places);
    };

    return (
        <Card className="border-border bg-card relative overflow-hidden">
            {/* Animated Water Stream Background - similar to main bridge */}
            <div className="pointer-events-none absolute inset-0">
                <svg
                    className="absolute inset-0 h-full w-full"
                    viewBox="0 0 300 400"
                    preserveAspectRatio="xMidYMid slice"
                >
                    <defs>
                        <linearGradient
                            id="metricsStreamGradient"
                            x1="0%"
                            y1="0%"
                            x2="100%"
                            y2="100%"
                        >
                            <stop offset="0%" stopColor="rgba(59, 130, 246, 0.08)" />
                            <stop offset="50%" stopColor="rgba(147, 51, 234, 0.12)" />
                            <stop offset="100%" stopColor="rgba(59, 130, 246, 0.08)" />
                        </linearGradient>
                        <radialGradient id="metricsParticleGlow" cx="50%" cy="50%" r="50%">
                            <stop offset="0%" stopColor="rgba(59, 130, 246, 0.6)" />
                            <stop offset="50%" stopColor="rgba(147, 51, 234, 0.3)" />
                            <stop offset="100%" stopColor="rgba(59, 130, 246, 0)" />
                        </radialGradient>
                        <filter id="metricsGlow">
                            <feGaussianBlur stdDeviation="2" result="coloredBlur" />
                            <feMerge>
                                <feMergeNode in="coloredBlur" />
                                <feMergeNode in="SourceGraphic" />
                            </feMerge>
                        </filter>
                    </defs>

                    {/* Subtle flowing streams */}
                    <path
                        d="M-30,80 Q80,120 150,100 T330,110"
                        stroke="url(#metricsStreamGradient)"
                        strokeWidth="2"
                        fill="none"
                        opacity="0.4"
                        style={{
                            strokeDasharray: '0 60',
                            strokeDashoffset: '0',
                            animation: 'flow-1 6s ease-in-out infinite',
                        }}
                    />
                    <path
                        d="M-30,180 Q100,220 170,200 T330,210"
                        stroke="url(#metricsStreamGradient)"
                        strokeWidth="1.5"
                        fill="none"
                        opacity="0.3"
                        style={{
                            strokeDasharray: '0 50',
                            strokeDashoffset: '0',
                            animation: 'flow-2 8s ease-in-out infinite 1s',
                        }}
                    />

                    {/* Glowing particles */}
                    <circle
                        r="2"
                        fill="url(#metricsParticleGlow)"
                        filter="url(#metricsGlow)"
                        opacity="0.6"
                    >
                        <animateMotion dur="10s" repeatCount="indefinite">
                            <path d="M-30,80 Q80,120 150,100 T330,110" />
                        </animateMotion>
                        <animate
                            attributeName="opacity"
                            values="0.2;0.6;0.2"
                            dur="3s"
                            repeatCount="indefinite"
                        />
                    </circle>
                    <circle
                        r="1.5"
                        fill="url(#metricsParticleGlow)"
                        filter="url(#metricsGlow)"
                        opacity="0.4"
                    >
                        <animateMotion dur="12s" repeatCount="indefinite">
                            <path d="M-30,180 Q100,220 170,200 T330,210" />
                        </animateMotion>
                        <animate
                            attributeName="opacity"
                            values="0.1;0.4;0.1"
                            dur="4s"
                            repeatCount="indefinite"
                        />
                    </circle>
                </svg>
            </div>

            <CardHeader className="relative z-10 pb-4">
                <CardTitle className="flex items-center space-x-2">
                    <div className="relative h-8 w-8">
                        <Image
                            src="/other-logos/vtao.png"
                            alt="vTAO"
                            width={32}
                            height={32}
                            className="rounded-full"
                            unoptimized
                        />
                        <div className="absolute -right-1 -bottom-1 h-4 w-4">
                            <Image
                                src="/other-logos/vtao-chain.png"
                                alt="Chain"
                                width={14}
                                height={14}
                                className="rounded-full"
                                unoptimized
                            />
                        </div>
                    </div>
                    <span>vTAO Metrics</span>
                </CardTitle>
            </CardHeader>

            <CardContent className="relative z-10 space-y-3">
                {/* Exchange Rate */}
                <div className="bg-muted/50 space-y-1.5 rounded-lg p-3">
                    <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-sm">Exchange Rate</span>
                        <span className="text-muted-foreground text-xs">TAO per vTAO</span>
                    </div>
                    <div className="text-2xl font-bold">
                        <ScrambleText
                            text={formatNumber(vTAOExchangeRate, RAO_PER_TAO, 9)}
                            mode="once"
                            duration={1.2}
                            scrambleChars="numbers"
                        />
                    </div>
                </div>

                {/* Current Stake */}
                <div className="bg-muted/50 space-y-1.5 rounded-lg p-3">
                    <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-sm">Total Staked</span>
                        <span className="text-muted-foreground text-xs">TAO</span>
                    </div>
                    <div className="text-2xl font-bold">
                        <ScrambleText
                            text={formatNumber(currentvTAOStake, RAO_PER_TAO, 9)}
                            mode="once"
                            duration={1.2}
                            scrambleChars="numbers"
                        />
                    </div>
                </div>

                {/* Total Supply */}
                <div className="bg-muted/50 space-y-1.5 rounded-lg p-3">
                    <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-sm">Total Supply</span>
                        <span className="text-muted-foreground text-xs">vTAO</span>
                    </div>
                    <div className="text-2xl font-bold">
                        <ScrambleText
                            text={formatNumber(currentvTAOSupply, 1e18, 9)}
                            mode="once"
                            duration={1.2}
                            scrambleChars="numbers"
                        />
                    </div>
                </div>

                {/* Additional Info */}
                <div className="text-muted-foreground space-y-1 text-xs">
                    <p>• vTAO represents liquid staked TAO</p>
                    <p>• Exchange rate updates with staking rewards</p>
                </div>
            </CardContent>
        </Card>
    );
}
