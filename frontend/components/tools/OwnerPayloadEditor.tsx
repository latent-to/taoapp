'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { FiPlus, FiTrash2 } from 'react-icons/fi';
import { IdentityField } from './IdentityField';
import type { EncodedPayload } from '@/lib/subnet-identity/codec';
import {
    emptyReadMore,
    emptyTeamMember,
    type OwnerPayloadDraft,
    type ReadMoreDraft,
    type TeamMemberDraft,
} from '@/lib/subnet-identity/draft';
import { SUBNET_IDENTITY_LIMITS } from '@/lib/subnet-identity/identity-fields';
import {
    CATEGORY_PRESET_LABELS,
    formatCategoryLabel,
    isCategoryPreset,
} from '@/lib/subnet-identity/categories';
import {
    LIMITS,
    LINK_KEYS,
    SUBNET_CATEGORY_PRESETS,
    type LinkKey,
} from '@/lib/subnet-identity/schema';
import { cn } from '@/lib/utils';

const NO_CATEGORY = '__none__';
const CUSTOM_CATEGORY = '__custom__';

const LINK_LABELS: Record<LinkKey, string> = {
    x: 'X (Twitter)',
    telegram: 'Telegram',
    docs: 'Documentation',
    dashboard: 'Dashboard',
    whitepaper: 'Whitepaper',
    huggingface: 'Hugging Face',
    youtube: 'YouTube',
    linkedin: 'LinkedIn',
    github: 'GitHub (organisation)',
};

interface OwnerPayloadEditorProps {
    draft: OwnerPayloadDraft;
    onChange: (draft: OwnerPayloadDraft) => void;
    /** Field path → message from `validateDraft`. */
    issues: Record<string, string>;
    /** Latest compression result for the draft; `null` while empty or invalid. */
    encoded: EncodedPayload | null;
    encoding: boolean;
    /** `validateDraft(draft).empty`: nothing typed at all. */
    draftEmpty: boolean;
    disabled?: boolean;
}

/**
 * Structured editor for everything that goes into the TAOAppv1 payload. The
 * capacity meter at the top is the number that matters: the payload is
 * compressed into the 1024-byte `additional` field, and prose that does not
 * fit cannot be put on chain.
 */
export function OwnerPayloadEditor({
    draft,
    onChange,
    issues,
    encoded,
    encoding,
    draftEmpty,
    disabled,
}: OwnerPayloadEditorProps) {
    const update = (patch: Partial<OwnerPayloadDraft>) => onChange({ ...draft, ...patch });

    // Category: a preset from the list, or "Custom…" which reveals a text
    // field. A non-preset value loaded from chain opens in custom mode. The
    // mode is local UI state; the parent remounts the editor (via `key`)
    // whenever it replaces the draft from outside, which resets it.
    const categoryIsPreset = isCategoryPreset(draft.category);
    const [customCategoryMode, setCustomCategoryMode] = useState(
        draft.category !== '' && !categoryIsPreset
    );
    const showCustomCategory = customCategoryMode || (draft.category !== '' && !categoryIsPreset);
    const categorySelectValue = showCustomCategory
        ? CUSTOM_CATEGORY
        : draft.category === ''
          ? NO_CATEGORY
          : draft.category.trim().toLowerCase();
    const onCategorySelect = (value: string) => {
        if (value === CUSTOM_CATEGORY) {
            setCustomCategoryMode(true);
            if (categoryIsPreset) update({ category: '' });
            return;
        }
        setCustomCategoryMode(false);
        update({ category: value === NO_CATEGORY ? '' : value });
    };
    const updateAbout = (patch: Partial<OwnerPayloadDraft['about']>) =>
        onChange({ ...draft, about: { ...draft.about, ...patch } });
    const updateTeam = (index: number, patch: Partial<TeamMemberDraft>) =>
        updateAbout({
            team: draft.about.team.map((m, i) => (i === index ? { ...m, ...patch } : m)),
        });
    const updateReadMore = (index: number, patch: Partial<ReadMoreDraft>) =>
        updateAbout({
            read_more: draft.about.read_more.map((r, i) => (i === index ? { ...r, ...patch } : r)),
        });

    return (
        <div className="space-y-6">
            <CapacityMeter
                encoded={encoded}
                encoding={encoding}
                draftEmpty={draftEmpty}
                invalid={!draftEmpty && Object.keys(issues).length > 0}
            />

            <Section title="Basics">
                <IdentityField
                    id="payload-tagline"
                    label="Tagline"
                    value={draft.tagline}
                    onChange={tagline => update({ tagline })}
                    maxChars={LIMITS.tagline}
                    placeholder="One line under the subnet name"
                    error={issues.tagline}
                    disabled={disabled}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                        <Label className="text-xs font-medium">Category</Label>
                        <Select
                            value={categorySelectValue}
                            onValueChange={onCategorySelect}
                            disabled={disabled}
                        >
                            <SelectTrigger className="h-9">
                                <SelectValue placeholder="None" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NO_CATEGORY}>None</SelectItem>
                                {SUBNET_CATEGORY_PRESETS.map(category => (
                                    <SelectItem key={category} value={category}>
                                        {CATEGORY_PRESET_LABELS[category]}
                                    </SelectItem>
                                ))}
                                <SelectItem value={CUSTOM_CATEGORY}>Custom…</SelectItem>
                            </SelectContent>
                        </Select>
                        {showCustomCategory && (
                            <IdentityField
                                id="payload-category-custom"
                                label="Custom category"
                                value={draft.category}
                                onChange={category => update({ category })}
                                placeholder="e.g. DeSci"
                                hint={`Up to ${LIMITS.category} characters. Shown as “${
                                    draft.category.trim() === ''
                                        ? '…'
                                        : formatCategoryLabel(draft.category)
                                }”.`}
                                maxChars={LIMITS.category}
                                disabled={disabled}
                            />
                        )}
                        {issues.category && (
                            <p className="text-destructive text-xs">{issues.category}</p>
                        )}
                    </div>
                    <IdentityField
                        id="payload-tags"
                        label="Tags"
                        value={draft.tags}
                        onChange={tags => update({ tags })}
                        placeholder="llm, inference, gpu"
                        hint={`Comma-separated, up to ${LIMITS.tags} tags of ${LIMITS.tag} characters`}
                        error={firstIssueUnder(issues, 'tags')}
                        disabled={disabled}
                    />
                </div>
            </Section>

            <Section
                title="Links"
                description="https:// URLs only. Shown as icons in the subnet header."
            >
                <div className="grid gap-4 sm:grid-cols-2">
                    {LINK_KEYS.map(key => (
                        <IdentityField
                            key={key}
                            id={`payload-link-${key}`}
                            label={LINK_LABELS[key]}
                            value={draft.links[key]}
                            onChange={value => update({ links: { ...draft.links, [key]: value } })}
                            maxChars={LIMITS.linkUrl}
                            placeholder="https://"
                            error={issues[`links.${key}`]}
                            disabled={disabled}
                        />
                    ))}
                </div>
            </Section>

            <Section
                title="About page"
                description="Renders the About tab on tao.app. Every field is optional; keep prose tight, the capacity meter above is the budget."
            >
                <div className="grid gap-4 sm:grid-cols-2">
                    <IdentityField
                        id="about-title"
                        label="Title"
                        value={draft.about.title}
                        onChange={title => updateAbout({ title })}
                        maxChars={LIMITS.aboutTitle}
                        error={issues['about.title']}
                        disabled={disabled}
                    />
                    <IdentityField
                        id="about-subtitle"
                        label="Subtitle"
                        value={draft.about.subtitle}
                        onChange={subtitle => updateAbout({ subtitle })}
                        maxChars={LIMITS.aboutSubtitle}
                        error={issues['about.subtitle']}
                        disabled={disabled}
                    />
                </div>
                {(['problem', 'solution', 'validators', 'miners'] as const).map(key => (
                    <IdentityField
                        key={key}
                        id={`about-${key}`}
                        label={key[0].toUpperCase() + key.slice(1)}
                        value={draft.about[key]}
                        onChange={value => updateAbout({ [key]: value })}
                        multiline
                        rows={4}
                        maxChars={LIMITS.aboutParagraph}
                        error={issues[`about.${key}`]}
                        disabled={disabled}
                    />
                ))}
                <IdentityField
                    id="about-future"
                    label="Roadmap"
                    value={draft.about.future}
                    onChange={future => updateAbout({ future })}
                    multiline
                    rows={4}
                    placeholder={'One item per line, e.g.\nQ4: Mainnet launch\nQ1: Public API'}
                    hint={`Up to ${LIMITS.futureItems} lines. "Title: detail" renders the title in bold.`}
                    error={firstIssueUnder(issues, 'about.future')}
                    disabled={disabled}
                />

                <Subsection title="Benchmark">
                    <div className="grid gap-4 sm:grid-cols-2">
                        <IdentityField
                            id="bench-description"
                            label="Description"
                            value={draft.about.benchmark.benchmark_description}
                            onChange={benchmark_description =>
                                updateAbout({
                                    benchmark: { ...draft.about.benchmark, benchmark_description },
                                })
                            }
                            multiline
                            rows={2}
                            maxChars={LIMITS.benchmarkDescription}
                            error={issues['about.benchmark.benchmark_description']}
                            disabled={disabled}
                            className="sm:col-span-2"
                        />
                        <IdentityField
                            id="bench-url"
                            label="Link"
                            value={draft.about.benchmark.benchmark_url}
                            onChange={benchmark_url =>
                                updateAbout({
                                    benchmark: { ...draft.about.benchmark, benchmark_url },
                                })
                            }
                            maxChars={LIMITS.benchmarkUrl}
                            placeholder="https://"
                            error={issues['about.benchmark.benchmark_url']}
                            disabled={disabled}
                        />
                        <IdentityField
                            id="bench-button"
                            label="Button text"
                            value={draft.about.benchmark.benchmark_button_text}
                            onChange={benchmark_button_text =>
                                updateAbout({
                                    benchmark: { ...draft.about.benchmark, benchmark_button_text },
                                })
                            }
                            maxChars={LIMITS.benchmarkButtonText}
                            error={issues['about.benchmark.benchmark_button_text']}
                            disabled={disabled}
                        />
                        <IdentityField
                            id="bench-subtext"
                            label="Subtext"
                            value={draft.about.benchmark.benchmark_subtext}
                            onChange={benchmark_subtext =>
                                updateAbout({
                                    benchmark: { ...draft.about.benchmark, benchmark_subtext },
                                })
                            }
                            maxChars={LIMITS.benchmarkSubtext}
                            error={issues['about.benchmark.benchmark_subtext']}
                            disabled={disabled}
                            className="sm:col-span-2"
                        />
                    </div>
                </Subsection>

                <Subsection
                    title="Team"
                    action={
                        draft.about.team.length < LIMITS.teamMembers ? (
                            <AddButton
                                label="Add member"
                                disabled={disabled}
                                onClick={() =>
                                    updateAbout({ team: [...draft.about.team, emptyTeamMember()] })
                                }
                            />
                        ) : null
                    }
                >
                    {draft.about.team.length === 0 && <Empty>No team members listed.</Empty>}
                    {draft.about.team.map((member, index) => (
                        <Row
                            key={index}
                            onRemove={() =>
                                updateAbout({
                                    team: draft.about.team.filter((_, i) => i !== index),
                                })
                            }
                            disabled={disabled}
                        >
                            <IdentityField
                                id={`team-${index}-name`}
                                label="Name"
                                value={member.name}
                                onChange={name => updateTeam(index, { name })}
                                maxChars={LIMITS.teamName}
                                error={issues[`about.team.${index}.name`]}
                                disabled={disabled}
                            />
                            <IdentityField
                                id={`team-${index}-description`}
                                label="Role"
                                value={member.description}
                                onChange={description => updateTeam(index, { description })}
                                maxChars={LIMITS.teamDescription}
                                error={issues[`about.team.${index}.description`]}
                                disabled={disabled}
                            />
                            <IdentityField
                                id={`team-${index}-twitter`}
                                label="X profile"
                                value={member.twitter}
                                onChange={twitter => updateTeam(index, { twitter })}
                                maxChars={LIMITS.linkUrl}
                                placeholder="https://x.com/"
                                error={issues[`about.team.${index}.twitter`]}
                                disabled={disabled}
                            />
                            <IdentityField
                                id={`team-${index}-linkedin`}
                                label="LinkedIn"
                                value={member.linkedin}
                                onChange={linkedin => updateTeam(index, { linkedin })}
                                maxChars={LIMITS.linkUrl}
                                placeholder="https://www.linkedin.com/in/"
                                error={issues[`about.team.${index}.linkedin`]}
                                disabled={disabled}
                            />
                        </Row>
                    ))}
                </Subsection>

                <Subsection
                    title="Read more"
                    action={
                        draft.about.read_more.length < LIMITS.readMoreItems ? (
                            <AddButton
                                label="Add link"
                                disabled={disabled}
                                onClick={() =>
                                    updateAbout({
                                        read_more: [...draft.about.read_more, emptyReadMore()],
                                    })
                                }
                            />
                        ) : null
                    }
                >
                    {draft.about.read_more.length === 0 && (
                        <Empty>GitHub, Discord and contact links are added automatically.</Empty>
                    )}
                    {draft.about.read_more.map((link, index) => (
                        <Row
                            key={index}
                            onRemove={() =>
                                updateAbout({
                                    read_more: draft.about.read_more.filter((_, i) => i !== index),
                                })
                            }
                            disabled={disabled}
                        >
                            <IdentityField
                                id={`readmore-${index}-title`}
                                label="Title"
                                value={link.title}
                                onChange={title => updateReadMore(index, { title })}
                                maxChars={LIMITS.readMoreTitle}
                                error={issues[`about.read_more.${index}.title`]}
                                disabled={disabled}
                            />
                            <IdentityField
                                id={`readmore-${index}-subtitle`}
                                label="Subtitle"
                                value={link.subtitle}
                                onChange={subtitle => updateReadMore(index, { subtitle })}
                                maxChars={LIMITS.readMoreSubtitle}
                                error={issues[`about.read_more.${index}.subtitle`]}
                                disabled={disabled}
                            />
                            <IdentityField
                                id={`readmore-${index}-url`}
                                label="URL"
                                value={link.url}
                                onChange={url => updateReadMore(index, { url })}
                                maxChars={LIMITS.readMoreUrl}
                                placeholder="https://"
                                error={issues[`about.read_more.${index}.url`]}
                                disabled={disabled}
                                className="sm:col-span-2"
                            />
                        </Row>
                    ))}
                </Subsection>
            </Section>
        </div>
    );
}

/** First issue whose path starts with `prefix` (for list fields like tags). */
function firstIssueUnder(issues: Record<string, string>, prefix: string): string | undefined {
    for (const [path, message] of Object.entries(issues)) {
        if (path === prefix || path.startsWith(`${prefix}.`)) return message;
    }
    return undefined;
}

function CapacityMeter({
    encoded,
    encoding,
    draftEmpty,
    invalid,
}: {
    encoded: EncodedPayload | null;
    encoding: boolean;
    draftEmpty: boolean;
    invalid: boolean;
}) {
    const limit = SUBNET_IDENTITY_LIMITS.additional;
    const used = encoded?.encodedBytes ?? 0;
    const pct = Math.min(100, Math.round((used / limit) * 100));
    const over = encoded ? !encoded.fits : false;
    return (
        <div className="bg-background border-border rounded-lg border p-3">
            <div className="flex items-baseline justify-between">
                <span className="text-xs font-medium">On-chain size</span>
                <span
                    className={cn(
                        'font-sans text-xs tabular-nums',
                        over ? 'text-destructive' : 'text-muted-foreground'
                    )}
                >
                    {encoding
                        ? 'measuring…'
                        : `${used.toLocaleString()} / ${limit.toLocaleString()} bytes`}
                </span>
            </div>
            <div className="bg-muted mt-2 h-1.5 w-full overflow-hidden rounded-full">
                <div
                    className={cn(
                        'h-full transition-all',
                        over ? 'bg-destructive' : pct > 85 ? 'bg-warning' : 'bg-primary'
                    )}
                    style={{ width: `${pct}%` }}
                />
            </div>
            <p className="text-muted-foreground mt-2 text-xs">
                {encoded
                    ? `${encoded.jsonBytes.toLocaleString()} bytes of content compress to ${encoded.compressedBytes.toLocaleString()} bytes. `
                    : draftEmpty
                      ? 'Draft is empty: signing keeps the current on-chain value. To clear it, switch to Raw text and empty the field. '
                      : invalid
                        ? 'Fix the highlighted fields to measure the payload; it cannot be signed until they are valid. '
                        : ''}
                {over
                    ? 'Over the limit: shorten the About text until the bar turns green.'
                    : 'The payload is compressed with a shared dictionary, so plain English packs well.'}
            </p>
        </div>
    );
}

function Section({
    title,
    description,
    children,
}: {
    title: string;
    description?: string;
    children: React.ReactNode;
}) {
    return (
        <section className="bg-background border-border space-y-4 rounded-lg border p-4">
            <div>
                <h4 className="text-sm font-semibold">{title}</h4>
                {description && <p className="text-muted-foreground text-xs">{description}</p>}
            </div>
            {children}
        </section>
    );
}

function Subsection({
    title,
    action,
    children,
}: {
    title: string;
    action?: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <div className="space-y-3 border-t pt-4">
            <div className="flex items-center justify-between">
                <h5 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                    {title}
                </h5>
                {action}
            </div>
            {children}
        </div>
    );
}

function Row({
    children,
    onRemove,
    disabled,
}: {
    children: React.ReactNode;
    onRemove: () => void;
    disabled?: boolean;
}) {
    return (
        <div className="bg-card relative grid gap-3 rounded-md border p-3 pr-10 sm:grid-cols-2">
            {children}
            <button
                type="button"
                onClick={onRemove}
                disabled={disabled}
                className="text-muted-foreground hover:text-destructive absolute top-2 right-2 rounded p-1 transition disabled:opacity-50"
                title="Remove"
            >
                <FiTrash2 className="size-icon-md" />
            </button>
        </div>
    );
}

function AddButton({
    label,
    onClick,
    disabled,
}: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
}) {
    return (
        <Button type="button" variant="outline" size="sm" onClick={onClick} disabled={disabled}>
            <FiPlus className="size-icon-md mr-1" />
            {label}
        </Button>
    );
}

function Empty({ children }: { children: React.ReactNode }) {
    return <p className="text-muted-foreground text-xs italic">{children}</p>;
}
