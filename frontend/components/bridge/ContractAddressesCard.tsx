'use client';

import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { CHAIN_IDS, CHAIN_INFO, ChainName, TOKEN_ADDRESSES } from '@/evm/constants';
import { FiChevronDown } from 'react-icons/fi';
import { CopyButton } from '../CopyButton';
import { AddToMetamaskButton } from './AddToMetamaskButton';
import Image from 'next/image';
import { HexString } from '@polkadot/util/types';

export function ContractAddressesCard() {
    const [isContractAddressOpen, setIsContractAddressOpen] = useState(false);

    return (
        <Card className="border-border bg-card relative overflow-hidden">
            {/* Animated Water Stream Background */}
            <div className="pointer-events-none absolute inset-0">
                <svg
                    className="absolute inset-0 h-full w-full"
                    viewBox="0 0 400 600"
                    preserveAspectRatio="xMidYMid slice"
                >
                    <defs>
                        <linearGradient
                            id="contractStreamGradient"
                            x1="0%"
                            y1="0%"
                            x2="100%"
                            y2="100%"
                        >
                            <stop offset="0%" stopColor="rgba(59, 130, 246, 0.08)" />
                            <stop offset="50%" stopColor="rgba(147, 51, 234, 0.12)" />
                            <stop offset="100%" stopColor="rgba(59, 130, 246, 0.08)" />
                        </linearGradient>
                        <radialGradient id="contractParticleGlow" cx="50%" cy="50%" r="50%">
                            <stop offset="0%" stopColor="rgba(59, 130, 246, 0.6)" />
                            <stop offset="50%" stopColor="rgba(147, 51, 234, 0.3)" />
                            <stop offset="100%" stopColor="rgba(59, 130, 246, 0)" />
                        </radialGradient>
                        <filter id="contractGlow">
                            <feGaussianBlur stdDeviation="2" result="coloredBlur" />
                            <feMerge>
                                <feMergeNode in="coloredBlur" />
                                <feMergeNode in="SourceGraphic" />
                            </feMerge>
                        </filter>
                    </defs>

                    {/* Subtle flowing streams */}
                    <path
                        d="M-50,80 Q120,120 200,100 T450,110"
                        stroke="url(#contractStreamGradient)"
                        strokeWidth="2"
                        fill="none"
                        opacity="0.4"
                        style={{
                            strokeDasharray: '0 80',
                            strokeDashoffset: '0',
                            animation: 'flow-1 6s ease-in-out infinite',
                        }}
                    />
                    <path
                        d="M-50,150 Q180,180 250,160 T450,170"
                        stroke="url(#contractStreamGradient)"
                        strokeWidth="1.5"
                        fill="none"
                        opacity="0.3"
                        style={{
                            strokeDasharray: '0 60',
                            strokeDashoffset: '0',
                            animation: 'flow-2 8s ease-in-out infinite 1s',
                        }}
                    />

                    {/* Glowing particles */}
                    <circle
                        r="2"
                        fill="url(#contractParticleGlow)"
                        filter="url(#contractGlow)"
                        opacity="0.6"
                    >
                        <animateMotion dur="10s" repeatCount="indefinite">
                            <path d="M-50,80 Q120,120 200,100 T450,110" />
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
                        fill="url(#contractParticleGlow)"
                        filter="url(#contractGlow)"
                        opacity="0.4"
                    >
                        <animateMotion dur="12s" repeatCount="indefinite">
                            <path d="M-50,150 Q180,180 250,160 T450,170" />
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
                    <span>vTAO Contract Addresses</span>
                </CardTitle>
            </CardHeader>

            <CardContent className="relative z-10 space-y-4">
                {/* Contract Addresses Dropdown */}
                <div className="space-y-3">
                    <Button
                        variant="ghost"
                        className="h-auto w-full justify-between p-4"
                        onClick={() => setIsContractAddressOpen(!isContractAddressOpen)}
                    >
                        <div className="flex items-center space-x-2">
                            <span className="text-sm font-medium">View All Networks</span>
                        </div>
                        <FiChevronDown
                            className={`h-4 w-4 transition-transform ${isContractAddressOpen ? 'rotate-180' : ''}`}
                        />
                    </Button>

                    {isContractAddressOpen && (
                        <div className="bg-muted/30 space-y-2 rounded-lg p-3">
                            <p className="text-muted-foreground text-xs">
                                vTAO contract addresses across different networks:
                            </p>
                            <div className="space-y-1.5">
                                {Object.entries(TOKEN_ADDRESSES['vTAO'])
                                    .map(([chain, address]): [ChainName, HexString] => {
                                        const chain_: ChainName = chain as ChainName;
                                        const address_: HexString = address as HexString;
                                        return [chain_, address_];
                                    })
                                    .map(([chain, address]) => {
                                        if (!address) return null;
                                        const chainInfo = CHAIN_INFO[chain];
                                        if (!chainInfo) return null;

                                        return (
                                            <div
                                                key={chain}
                                                className="bg-background/50 flex items-center justify-between rounded-lg p-2.5"
                                            >
                                                <div className="flex items-center space-x-3">
                                                    <div className="relative h-6 w-6">
                                                        <Image
                                                            src={chainInfo.logo}
                                                            alt={chainInfo.name}
                                                            width={24}
                                                            height={24}
                                                            className="rounded-full"
                                                            unoptimized
                                                        />
                                                    </div>
                                                    <div>
                                                        <div className="text-sm font-medium">
                                                            {chainInfo.name}
                                                        </div>
                                                        <div className="text-muted-foreground font-mono text-xs">
                                                            {address.slice(0, 6)}...
                                                            {address.slice(-4)}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-1">
                                                    <CopyButton value={address} />
                                                    <AddToMetamaskButton
                                                        token={{
                                                            address,
                                                            symbol: 'vTAO',
                                                            decimals: 18,
                                                            chainId: CHAIN_IDS[chain]!,
                                                            logo: `${window.location.origin}/other-logos/vtao-solo.png`,
                                                        }}
                                                    />
                                                </div>
                                            </div>
                                        );
                                    })}
                            </div>
                            <div className="text-muted-foreground/80 border-border/50 border-t pt-2 text-xs">
                                Click the copy icon to copy the full contract address.
                            </div>
                        </div>
                    )}
                </div>

                {/* Additional Info */}
                <div className="text-muted-foreground space-y-1 text-xs">
                    <p>• Use these addresses to interact with vTAO contracts directly</p>
                    <p>• Always verify contract addresses before making transactions</p>
                </div>
            </CardContent>
        </Card>
    );
}
