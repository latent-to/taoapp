'use client';

import React, { Suspense, use, useEffect, useState } from 'react';
import { SubnetScreenerItem, SubnetAboutContent, SubnetIdentityChange, SubnetRead } from '@/types';
import BaseSubnetAbout from './BaseSubnetAbout';
import SubnetInfo from '@/components/SubnetInfo';
import { isValidDiscordUrl } from '@/lib/utils';
import { useSubtensorApi } from '@/hooks';
import { FiGithub, FiMail, FiExternalLink } from 'react-icons/fi';
import { FaDiscord } from 'react-icons/fa';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useOwnerPayload } from '@/hooks/use-owner-payload';
import { OwnerSubnetAbout, hasOwnerAboutContent } from './OwnerSubnetAbout';
import { OwnerEditFooter } from './OwnerEditFooter';
import { SubnetAboutApiAccess } from '@/components/api/SubnetDataApiAccess';
import { EMPTY_IDENTITY_CHANGES, EMPTY_SUBNET_ABOUT } from '@/lib/subnet-decorative';

interface SubnetAboutProps {
    subnetInfo: SubnetScreenerItem | undefined;
    /** Curated about copy. Unwrapped below the stats so it does not block them. */
    aboutContent?: Promise<SubnetRead<SubnetAboutContent | null>>;
    /** Name history. Unwrapped inside the name-history column. */
    identityChanges?: Promise<SubnetRead<SubnetIdentityChange[]>>;
    /** When provided, used instead of fetching registration cost (avoids duplicate fetch) */
    initialRegistrationCost?: number;
}

export function getIconForUrl(url: string): React.ReactNode {
    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        if (
            host === 'github.com' ||
            host === 'github.io' ||
            host.endsWith('.github.com') ||
            host.endsWith('.github.io')
        ) {
            return <FiGithub color="#a259ff" className="text-primary mr-2 h-3 w-3" />;
        }
    } catch (e) {
        // If url is not a valid URL, fall back
        if (url.startsWith('mailto:')) {
            return <FiMail color="#ff9100" className="text-primary mr-2 h-3 w-3" />;
        }
        return <FiExternalLink className="text-primary mr-2 h-3 w-3" />;
    }
    if (url.startsWith('mailto:')) {
        return <FiMail color="#ff9100" className="text-primary mr-2 h-3 w-3" />;
    }
    return <FiExternalLink className="text-primary mr-2 h-3 w-3" />;
}

export function formatFutureItems(future: string[]): React.ReactNode {
    if (future.length === 0) {
        return (
            <p className="text-muted-foreground text-center text-xs italic sm:text-sm">
                Coming soon
            </p>
        );
    }

    if (future.length === 1 && future[0] === 'Coming soon') {
        return (
            <p className="text-muted-foreground text-center text-xs italic sm:text-sm">
                Coming soon
            </p>
        );
    }

    return (
        <div className="space-y-3 text-xs leading-relaxed sm:text-sm">
            {future.map((item, index) => {
                const colonIndex = item.indexOf(':');
                if (colonIndex > 0) {
                    const title = item.substring(0, colonIndex).trim();
                    const description = item.substring(colonIndex + 1).trim();
                    return (
                        <div key={index}>
                            <span className="text-primary font-medium">{title}:</span>
                            <span className="text-muted-foreground ml-1">{description}</span>
                        </div>
                    );
                }
                return (
                    <div key={index} className="text-muted-foreground">
                        {item}
                    </div>
                );
            })}
        </div>
    );
}

export function formatBenchmark(benchmark: SubnetAboutContent['benchmark']): React.ReactNode {
    if (!benchmark?.benchmark_description || benchmark.benchmark_description === 'Coming soon') {
        return (
            <p className="text-muted-foreground text-center text-xs italic sm:text-sm">
                Coming soon
            </p>
        );
    }

    return (
        <>
            <p className="text-muted-foreground mb-4 text-xs leading-relaxed sm:text-sm">
                {benchmark.benchmark_description}
            </p>
            {benchmark.benchmark_url && benchmark.benchmark_button_text && (
                <>
                    <a
                        href={benchmark.benchmark_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex w-full items-center justify-center rounded-md px-4 py-3 text-sm font-medium transition-colors"
                    >
                        <FiExternalLink className="mr-2 h-4 w-4" />
                        {benchmark.benchmark_button_text}
                    </a>
                    {benchmark.benchmark_subtext && (
                        <p className="text-muted-foreground mt-2 text-xs">
                            {benchmark.benchmark_subtext}
                        </p>
                    )}
                </>
            )}
        </>
    );
}

function CuratedSubnetAbout({
    subnetInfo,
    aboutContent,
}: {
    subnetInfo: SubnetScreenerItem;
    aboutContent: Promise<SubnetRead<SubnetAboutContent | null>>;
}) {
    const loaded = use(aboutContent);
    if (loaded.status === 'error') {
        return (
            <div className="space-y-4 p-3 sm:space-y-6 sm:p-6">
                <p className="text-muted-foreground text-center text-sm">{loaded.message}</p>
            </div>
        );
    }
    const about = loaded.data;
    const readMoreLinks = about?.read_more
        ? [
              ...about.read_more.map(link => ({
                  icon: getIconForUrl(link.url),
                  title: link.title,
                  subtitle: link.subtitle,
                  url: link.url,
              })),
              ...(subnetInfo.github_repo &&
              !about.read_more.some(link => link.url === subnetInfo.github_repo)
                  ? [
                        {
                            icon: (
                                <FiGithub color="#a259ff" className="text-primary mr-2 h-3 w-3" />
                            ),
                            title: 'GitHub',
                            subtitle: 'Source code',
                            url: subnetInfo.github_repo,
                        },
                    ]
                  : []),
              ...(isValidDiscordUrl(subnetInfo.discord) &&
              !about.read_more.some(link => link.url === subnetInfo.discord)
                  ? [
                        {
                            icon: (
                                <FaDiscord color="#5865F2" className="text-primary mr-2 h-3 w-3" />
                            ),
                            title: 'Discord',
                            subtitle: 'Join the community',
                            url: subnetInfo.discord,
                        },
                    ]
                  : []),
              ...(subnetInfo.subnet_contact &&
              !about.read_more.some(link => link.url === `mailto:${subnetInfo.subnet_contact}`)
                  ? [
                        {
                            icon: <FiMail color="#ff9100" className="text-primary mr-2 h-3 w-3" />,
                            title: 'Contact',
                            subtitle: subnetInfo.subnet_contact,
                            url: `mailto:${subnetInfo.subnet_contact}`,
                        },
                    ]
                  : []),
          ]
        : [];

    if (!about?.title) {
        return (
            <div className="space-y-4 p-3 sm:space-y-6 sm:p-6">
                <div className="text-center">
                    <h3 className="mb-2 text-lg font-semibold sm:text-xl lg:text-2xl">
                        About Subnet {subnetInfo.netuid}
                    </h3>
                    {subnetInfo.subnet_name && (
                        <h4 className="text-muted-foreground mb-4 text-base font-medium sm:text-lg">
                            {subnetInfo.subnet_name}
                        </h4>
                    )}
                    <p className="text-muted-foreground mb-6 text-sm italic">
                        Detailed information about this subnet will be available soon. Stay tuned!
                    </p>
                    <div className="flex flex-col items-center justify-center gap-3 sm:flex-row sm:gap-4">
                        {subnetInfo.subnet_url && (
                            <a
                                href={
                                    subnetInfo.subnet_url.startsWith('http://') ||
                                    subnetInfo.subnet_url.startsWith('https://')
                                        ? subnetInfo.subnet_url
                                        : `https://${subnetInfo.subnet_url}`
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                                className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex items-center justify-center rounded-md px-4 py-2 text-sm font-medium transition-colors sm:px-6 sm:py-3 sm:text-base"
                            >
                                Visit Website
                            </a>
                        )}
                        {subnetInfo.github_repo && (
                            <a
                                href={subnetInfo.github_repo}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="bg-muted text-muted-foreground hover:bg-muted/80 inline-flex items-center justify-center rounded-md px-4 py-2 text-sm font-medium transition-colors sm:px-6 sm:py-3 sm:text-base"
                            >
                                <FiGithub color="#a259ff" className="mr-2 h-4 w-4" />
                                GitHub
                            </a>
                        )}
                    </div>

                    <OwnerEditFooter
                        netuid={subnetInfo.netuid}
                        ownerColdkey={subnetInfo.owner_coldkey}
                        source="none"
                    />
                </div>
            </div>
        );
    }

    return (
        <BaseSubnetAbout
            subnetInfo={subnetInfo}
            title={about.title}
            subtitle={about.subtitle}
            problem={<>{about.problem}</>}
            solution={<>{about.solution}</>}
            validators={<>{about.validators}</>}
            miners={<>{about.miners}</>}
            future={formatFutureItems(about.future ?? [])}
            benchmark={formatBenchmark(about.benchmark)}
            team={about.team.map(member => ({
                name: member.name,
                description: member.description,
                twitter: member.twitter || undefined,
                linkedin: member.linkedin || undefined,
            }))}
            readMore={readMoreLinks}
            source="curated"
        />
    );
}

export default function SubnetAbout({
    subnetInfo,
    aboutContent = EMPTY_SUBNET_ABOUT,
    identityChanges = EMPTY_IDENTITY_CHANGES,
    initialRegistrationCost,
}: SubnetAboutProps) {
    const [registrationCost, setRegistrationCost] = useState<number>(initialRegistrationCost ?? 0);
    const { api } = useSubtensorApi();
    const { payload: ownerPayload, settled: ownerSettled } = useOwnerPayload(subnetInfo?.netuid);
    const ownerAbout = hasOwnerAboutContent(ownerPayload?.about) ? ownerPayload?.about : null;

    const useInitialRegistrationCost = initialRegistrationCost !== undefined;

    // Sync initial registration cost when provided from parent (useSubnetDataFetching)
    useEffect(() => {
        if (useInitialRegistrationCost && initialRegistrationCost !== undefined)
            setRegistrationCost(initialRegistrationCost);
    }, [useInitialRegistrationCost, initialRegistrationCost]);

    // Fetch registration cost only when not provided by parent
    useEffect(() => {
        if (
            useInitialRegistrationCost ||
            !api?.isConnected ||
            !subnetInfo ||
            subnetInfo.netuid === 0
        ) {
            if (!useInitialRegistrationCost) setRegistrationCost(0);
            return;
        }

        async function loadRegistrationCost() {
            if (!api || !subnetInfo) return;
            try {
                const cost = (await api.query.subtensorModule.burn(
                    subnetInfo.netuid
                )) as any as number;
                setRegistrationCost(cost);

                const unsubscribe = (await api.query.subtensorModule.burn(
                    subnetInfo.netuid,
                    (cost: any) => {
                        setRegistrationCost(cost);
                    }
                )) as unknown as () => void;

                return unsubscribe;
            } catch (err) {
                console.error('[SubnetAbout] Error fetching registration cost:', err);
            }
        }

        loadRegistrationCost();
    }, [useInitialRegistrationCost, api, subnetInfo?.netuid]);

    // Root network fallback
    if (!subnetInfo) {
        return (
            <div className="mx-auto w-full max-w-4xl space-y-4 p-3 sm:space-y-6 sm:p-6">
                <div className="text-center">
                    <h3 className="mb-4 text-lg font-semibold sm:text-xl lg:text-2xl">
                        About Root Subnet
                    </h3>
                    <div className="bg-muted/20 rounded-lg p-6 sm:p-8">
                        <a
                            href="https://learnbittensor.org/subnets/root"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary hover:text-primary/80 inline-flex items-center gap-2 text-sm font-medium transition-colors sm:text-base lg:text-lg"
                        >
                            <FiExternalLink className="h-4 w-4 sm:h-5 sm:w-5" />
                            Learn more about the Root Subnet on learnbittensor.org
                        </a>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="mx-auto w-full max-w-[1664px] space-y-6">
            {/* SubnetInfo Panel - Always displayed on top */}
            <SubnetInfo
                subnetInfo={subnetInfo}
                registration_cost={registrationCost}
                identityChanges={identityChanges}
            />

            <div className="flex items-center justify-between gap-3 px-3 sm:px-6">
                <span className="text-sm font-medium text-zinc-400">About this subnet</span>
                <SubnetAboutApiAccess netuid={subnetInfo.netuid} ownerAuthored={!!ownerAbout} />
            </div>
            {/* About Content: owner-authored on-chain content wins over the curated row */}
            {ownerAbout ? (
                <OwnerSubnetAbout
                    subnetInfo={subnetInfo}
                    about={ownerAbout}
                    tagline={ownerPayload?.tagline}
                />
            ) : !ownerSettled ? (
                <div className="space-y-4 p-3 sm:space-y-6 sm:p-6">
                    <LoadingSpinner message="Loading about content..." size="md" />
                </div>
            ) : (
                <Suspense
                    fallback={
                        <div className="space-y-4 p-3 sm:space-y-6 sm:p-6">
                            <LoadingSpinner message="Loading about content..." size="md" />
                        </div>
                    }
                >
                    <CuratedSubnetAbout subnetInfo={subnetInfo} aboutContent={aboutContent} />
                </Suspense>
            )}
        </div>
    );
}
