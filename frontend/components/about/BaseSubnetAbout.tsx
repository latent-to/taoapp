// BaseSubnetAbout.tsx
'use client';

import React, { ReactNode } from 'react';
import { SubnetScreenerItem } from '@/types';
import { FiExternalLink, FiLinkedin } from 'react-icons/fi';
import { FaXTwitter, FaDiscord } from 'react-icons/fa6';
import { ClickableInfoTooltip } from '../ui/clickable-info-tooltip';
import { SubnetLogo } from '../ui/subnet-logo';
import { OwnerEditFooter, type AboutSource } from './OwnerEditFooter';

interface BaseSubnetAboutProps {
    subnetInfo: SubnetScreenerItem;
    title: string;
    subtitle: string;
    problem: ReactNode;
    solution: ReactNode;
    solutionCallouts?: { title: string; description: string }[];
    validators: ReactNode;
    miners: ReactNode;
    future: ReactNode;
    benchmark: ReactNode;
    team: { name: string; description: string; twitter?: string; linkedin?: string }[];
    readMore: { icon: ReactNode; title: string; subtitle: string; url: string }[];
    /** Where this content came from; drives the footer copy. */
    source: AboutSource;
}

export default function BaseSubnetAbout({
    subnetInfo,
    title,
    subtitle,
    problem,
    solution,
    solutionCallouts,
    validators,
    miners,
    future,
    benchmark,
    team,
    readMore,
    source,
}: BaseSubnetAboutProps) {
    return (
        <div className="w-full space-y-4 p-3 sm:space-y-6 sm:p-6 lg:space-y-8">
            {/* Hero Section */}
            <div className="mb-6 text-center sm:mb-8 lg:mb-12">
                <h2 className="flex items-center justify-center text-xl font-bold sm:text-2xl lg:text-3xl xl:text-4xl">
                    <SubnetLogo
                        netuid={subnetInfo.netuid}
                        size="lg"
                        className="mr-3 rounded-full border border-gray-700 bg-black/80 shadow-sm"
                    />
                    {title}
                </h2>
                <p className="text-muted-foreground text-base sm:text-lg lg:text-xl">{subtitle}</p>
            </div>

            {/* Problem & Solution */}
            <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2 lg:gap-8">
                <section>
                    <h3 className="mb-3 text-lg font-semibold sm:text-xl lg:text-2xl">Problem</h3>
                    <div className="bg-muted/20 rounded-lg p-4 sm:p-5">
                        <div className="text-muted-foreground text-xs leading-relaxed sm:text-sm">
                            {problem}
                        </div>
                    </div>
                </section>

                <section>
                    <h3 className="mb-3 text-lg font-semibold sm:text-xl lg:text-2xl">Solution</h3>
                    <div className="bg-muted/20 rounded-lg p-4 sm:p-5">
                        <div className="text-muted-foreground mb-3 text-xs leading-relaxed sm:text-sm">
                            {solution}
                        </div>
                        {solutionCallouts && (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                {solutionCallouts.map((callout, index) => (
                                    <div
                                        key={index}
                                        className="bg-background/50 rounded p-2 sm:p-3"
                                    >
                                        <h4 className="mb-1 text-xs font-medium sm:text-sm">
                                            {callout.title}
                                        </h4>
                                        <p className="text-muted-foreground text-xs">
                                            {callout.description}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </section>
            </div>

            {/* Main Content Grid */}
            <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2 lg:gap-8">
                {/* Left Column */}
                <div className="space-y-4 sm:space-y-5">
                    {/* Incentive Mechanism */}
                    <section>
                        <div className="mb-3 flex items-center space-x-2">
                            <h3 className="text-lg font-semibold sm:text-xl lg:text-2xl">
                                Incentive Mechanism
                            </h3>
                            <ClickableInfoTooltip
                                side="right"
                                content={
                                    <div className="space-y-3">
                                        <p className="text-sm">
                                            Incentive mechanisms are the scoring rules that shape
                                            how miners and validators interact, driving continuous
                                            improvement toward desired outcomes. These mechanisms
                                            must also be designed to prevent exploitation and
                                            gaming.
                                        </p>
                                        <div className="space-y-2">
                                            <p className="text-xs font-medium">Read more:</p>
                                            <div className="space-y-1">
                                                <a
                                                    href="https://learnbittensor.org/explore/concept/incentive-mechanism"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-primary hover:text-primary/80 flex items-center gap-1 text-xs underline"
                                                >
                                                    Learn Bittensor (beginner-friendly)
                                                    <FiExternalLink className="h-3 w-3" />
                                                </a>
                                                <a
                                                    href="https://docs.learnbittensor.org/learn/anatomy-of-incentive-mechanism/"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-primary hover:text-primary/80 flex items-center gap-1 text-xs underline"
                                                >
                                                    Anatomy of Incentive Mechanism (official docs)
                                                    <FiExternalLink className="h-3 w-3" />
                                                </a>
                                                <a
                                                    href="https://bittensor.com/content/the-bittensor-standard"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-primary hover:text-primary/80 flex items-center gap-1 text-xs underline"
                                                >
                                                    The Bittensor Standard (economic framework)
                                                    <FiExternalLink className="h-3 w-3" />
                                                </a>
                                            </div>
                                        </div>
                                    </div>
                                }
                            />
                        </div>
                        <div className="space-y-3">
                            <div className="bg-muted/20 rounded-lg p-4">
                                <h4 className="text-primary mb-2 text-sm font-medium sm:text-base">
                                    Validators
                                </h4>
                                <div className="text-muted-foreground text-xs leading-relaxed sm:text-sm">
                                    {validators}
                                </div>
                            </div>
                            <div className="bg-muted/20 rounded-lg p-4">
                                <h4 className="text-primary mb-2 text-sm font-medium sm:text-base">
                                    Miners
                                </h4>
                                <div className="text-muted-foreground text-xs leading-relaxed sm:text-sm">
                                    {miners}
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* Roadmap */}
                    <section>
                        <h3 className="mb-3 text-lg font-semibold sm:text-xl lg:text-2xl">
                            Roadmap
                        </h3>
                        <div className="bg-muted/20 rounded-lg p-4">{future}</div>
                    </section>
                </div>

                {/* Right Column */}
                <div className="space-y-4 sm:space-y-5">
                    {/* Benchmark */}
                    <section>
                        <div className="mb-3 flex items-center space-x-2">
                            <h3 className="text-lg font-semibold sm:text-xl lg:text-2xl">
                                Benchmark
                            </h3>
                            <ClickableInfoTooltip
                                side="right"
                                content="A great subnet is measured not just by ambition, but by its ability to be held to a clear, quantifiable standard. Benchmarking against objective metrics elevates transparency, inspires trust, and forges a legacy of progress that all can witness and share."
                            />
                        </div>
                        <div className="bg-muted/20 rounded-lg p-4">{benchmark}</div>
                    </section>

                    {/* Team */}
                    <section>
                        <h3 className="mb-3 text-lg font-semibold sm:text-xl lg:text-2xl">Team</h3>
                        <div className="bg-muted/20 rounded-lg p-3">
                            <div className="space-y-4">
                                {team.map((member, index) => (
                                    <div key={index} className="flex items-center justify-between">
                                        <div>
                                            <h4 className="text-sm font-medium">{member.name}</h4>
                                            <p className="text-muted-foreground text-xs">
                                                {member.description}
                                            </p>
                                        </div>
                                        <div className="flex space-x-2">
                                            {member.twitter && (
                                                <a
                                                    href={member.twitter}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-muted-foreground hover:text-primary transition-colors"
                                                >
                                                    <FaXTwitter className="h-4 w-4" />
                                                </a>
                                            )}
                                            {member.linkedin && (
                                                <a
                                                    href={member.linkedin}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-muted-foreground hover:text-primary transition-colors"
                                                >
                                                    <FiLinkedin className="h-4 w-4" />
                                                </a>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </section>

                    {/* Read More */}
                    <section>
                        <h3 className="mb-3 text-lg font-semibold sm:text-xl lg:text-2xl">
                            Read More
                        </h3>
                        <div className="space-y-2">
                            {readMore.map((link, index) => (
                                <a
                                    key={index}
                                    href={link.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="bg-muted/20 hover:bg-muted/30 flex items-center rounded-lg p-2 transition-colors"
                                >
                                    {link.icon}
                                    <div>
                                        <div className="text-xs font-medium">{link.title}</div>
                                        <div className="text-muted-foreground text-xs">
                                            {link.subtitle}
                                        </div>
                                    </div>
                                </a>
                            ))}
                        </div>
                    </section>
                </div>
            </div>

            <OwnerEditFooter
                netuid={subnetInfo.netuid}
                ownerColdkey={subnetInfo.owner_coldkey}
                source={source}
            />
        </div>
    );
}
