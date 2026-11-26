'use client';

import { FiGithub, FiMail } from 'react-icons/fi';
import { FaDiscord } from 'react-icons/fa';
import BaseSubnetAbout from './BaseSubnetAbout';
import { formatBenchmark, formatFutureItems, getIconForUrl } from './SubnetAbout';
import type { OwnerPayloadAbout } from '@/lib/subnet-identity/schema';
import { isValidDiscordUrl } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

/** True when the owner payload's About block has anything worth a page. */
export function hasOwnerAboutContent(about: OwnerPayloadAbout | undefined | null): boolean {
    if (!about) return false;
    return Boolean(
        about.title ||
        about.subtitle ||
        about.problem ||
        about.solution ||
        about.validators ||
        about.miners ||
        (about.future && about.future.length > 0) ||
        about.benchmark ||
        (about.team && about.team.length > 0) ||
        (about.read_more && about.read_more.length > 0)
    );
}

interface OwnerSubnetAboutProps {
    subnetInfo: SubnetScreenerItem;
    about: OwnerPayloadAbout;
    /** Used as the subtitle when the About block has none. */
    tagline?: string;
    /**
     * `chain` (default) for the published page: attribution line and the owner
     * footer. `preview` for the identity tool's draft: neither.
     */
    source?: 'chain' | 'preview';
}

/**
 * Renders the owner-authored About block from the on-chain TAOAppv1 payload
 * through the same component as the curated rows, so both look identical.
 * GitHub, Discord and contact links from the identity are appended to
 * "Read more" when the owner did not list them.
 */
export function OwnerSubnetAbout({
    subnetInfo,
    about,
    tagline,
    source = 'chain',
}: OwnerSubnetAboutProps) {
    const readMore = (about.read_more ?? []).map(link => ({
        icon: getIconForUrl(link.url),
        title: link.title,
        subtitle: link.subtitle ?? '',
        url: link.url,
    }));
    const listed = new Set(readMore.map(link => link.url));
    if (subnetInfo.github_repo && !listed.has(subnetInfo.github_repo)) {
        readMore.push({
            icon: <FiGithub color="#a259ff" className="text-primary mr-2 h-3 w-3" />,
            title: 'GitHub',
            subtitle: 'Source code',
            url: subnetInfo.github_repo,
        });
    }
    if (isValidDiscordUrl(subnetInfo.discord) && !listed.has(subnetInfo.discord)) {
        readMore.push({
            icon: <FaDiscord color="#5865F2" className="text-primary mr-2 h-3 w-3" />,
            title: 'Discord',
            subtitle: 'Join the community',
            url: subnetInfo.discord,
        });
    }
    if (subnetInfo.subnet_contact) {
        const mailto = `mailto:${subnetInfo.subnet_contact}`;
        if (!listed.has(mailto)) {
            readMore.push({
                icon: <FiMail color="#ff9100" className="text-primary mr-2 h-3 w-3" />,
                title: 'Contact',
                subtitle: subnetInfo.subnet_contact,
                url: mailto,
            });
        }
    }

    return (
        <div>
            {source === 'chain' && (
                <p className="text-muted-foreground px-3 pt-3 text-right text-[11px] sm:px-6">
                    Provided by the subnet owner via on-chain identity
                </p>
            )}
            <BaseSubnetAbout
                subnetInfo={subnetInfo}
                title={about.title ?? subnetInfo.subnet_name ?? `Subnet ${subnetInfo.netuid}`}
                subtitle={about.subtitle ?? tagline ?? ''}
                problem={<>{about.problem ?? ''}</>}
                solution={<>{about.solution ?? ''}</>}
                validators={<>{about.validators ?? ''}</>}
                miners={<>{about.miners ?? ''}</>}
                future={formatFutureItems(about.future ?? [])}
                benchmark={formatBenchmark({
                    benchmark_description: about.benchmark?.benchmark_description ?? null,
                    benchmark_url: about.benchmark?.benchmark_url ?? null,
                    benchmark_button_text: about.benchmark?.benchmark_button_text ?? null,
                    benchmark_subtext: about.benchmark?.benchmark_subtext ?? null,
                })}
                team={(about.team ?? []).map(member => ({
                    name: member.name,
                    description: member.description ?? '',
                    twitter: member.twitter,
                    linkedin: member.linkedin,
                }))}
                readMore={readMore}
                source={source}
            />
        </div>
    );
}
