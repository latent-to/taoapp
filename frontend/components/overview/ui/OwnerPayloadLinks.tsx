'use client';

import type { ReactNode } from 'react';
import { FaTelegram, FaXTwitter, FaYoutube } from 'react-icons/fa6';
import { FiBarChart2, FiBookOpen, FiFileText, FiGithub, FiLinkedin } from 'react-icons/fi';
import { SiHuggingface } from 'react-icons/si';
import { Badge } from '@/components/ui/badge';
import { formatCategoryLabel } from '@/lib/subnet-identity/categories';
import { LINK_KEYS, type LinkKey, type OwnerPayload } from '@/lib/subnet-identity/schema';

const LINK_META: Record<LinkKey, { label: string; icon: ReactNode }> = {
    x: { label: 'X', icon: <FaXTwitter size={15} className="mr-1" /> },
    telegram: {
        label: 'Telegram',
        icon: <FaTelegram size={15} className="mr-1" color="#26A5E4" />,
    },
    docs: { label: 'Docs', icon: <FiBookOpen size={16} className="mr-1" color="#22c55e" /> },
    dashboard: {
        label: 'Dashboard',
        icon: <FiBarChart2 size={16} className="mr-1" color="#f59e0b" />,
    },
    whitepaper: {
        label: 'Whitepaper',
        icon: <FiFileText size={16} className="mr-1" color="#94a3b8" />,
    },
    huggingface: {
        label: 'Hugging Face',
        icon: <SiHuggingface size={15} className="mr-1" color="#FFD21E" />,
    },
    youtube: { label: 'YouTube', icon: <FaYoutube size={15} className="mr-1" color="#FF0000" /> },
    linkedin: {
        label: 'LinkedIn',
        icon: <FiLinkedin size={16} className="mr-1" color="#0A66C2" />,
    },
    github: { label: 'GitHub org', icon: <FiGithub size={16} className="mr-1" color="#a259ff" /> },
};

interface OwnerPayloadLinksProps {
    links: OwnerPayload['links'] | undefined;
    /** URLs already rendered elsewhere in the header (github_repo etc.), skipped here. */
    exclude?: (string | undefined | null)[];
    iconsOnly?: boolean;
}

/** Icon links from the owner payload, styled like the header's GitHub/Discord links. */
export function OwnerPayloadLinks({
    links,
    exclude = [],
    iconsOnly = false,
}: OwnerPayloadLinksProps) {
    if (!links) return null;
    const skip = new Set(exclude.filter((value): value is string => Boolean(value)));
    const entries = LINK_KEYS.filter(key => links[key] && !skip.has(links[key]!));
    if (entries.length === 0) return null;
    return (
        <>
            {entries.map(key => (
                <a
                    key={key}
                    href={links[key]}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={LINK_META[key].label}
                    className="text-muted-foreground hover:text-foreground flex items-center hover:underline"
                >
                    {LINK_META[key].icon}
                    {!iconsOnly && <span>{LINK_META[key].label}</span>}
                </a>
            ))}
        </>
    );
}

/** Category and tag chips from the owner payload. */
export function OwnerPayloadChips({ payload }: { payload: OwnerPayload | null }) {
    if (!payload || (!payload.category && !payload.tags?.length)) return null;
    return (
        <div className="flex flex-wrap items-center gap-1.5">
            {payload.category && (
                <Badge variant="secondary">{formatCategoryLabel(payload.category)}</Badge>
            )}
            {payload.tags?.map(tag => (
                <Badge key={tag} variant="outline">
                    {tag}
                </Badge>
            ))}
        </div>
    );
}
