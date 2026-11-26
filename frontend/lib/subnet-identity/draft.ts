/**
 * Editor state for the TAOAppv1 payload.
 *
 * The form works on a flat, all-strings draft (every input is controlled and
 * an empty string means "not set"). `validateDraft` turns it into a strict
 * `OwnerPayload` or a map of field-path → message for inline errors.
 */

import { z } from 'zod';
import { LINK_KEYS, ownerPayloadSchema, type LinkKey, type OwnerPayload } from './schema';

export interface TeamMemberDraft {
    name: string;
    description: string;
    twitter: string;
    linkedin: string;
}

export interface ReadMoreDraft {
    title: string;
    subtitle: string;
    url: string;
}

export interface BenchmarkDraft {
    benchmark_description: string;
    benchmark_url: string;
    benchmark_button_text: string;
    benchmark_subtext: string;
}

export interface AboutDraft {
    title: string;
    subtitle: string;
    problem: string;
    solution: string;
    validators: string;
    miners: string;
    /** One roadmap item per line. */
    future: string;
    benchmark: BenchmarkDraft;
    team: TeamMemberDraft[];
    read_more: ReadMoreDraft[];
}

export interface OwnerPayloadDraft {
    tagline: string;
    category: string;
    /** Comma-separated. */
    tags: string;
    links: Record<LinkKey, string>;
    about: AboutDraft;
}

export function emptyTeamMember(): TeamMemberDraft {
    return { name: '', description: '', twitter: '', linkedin: '' };
}

export function emptyReadMore(): ReadMoreDraft {
    return { title: '', subtitle: '', url: '' };
}

export function emptyDraft(): OwnerPayloadDraft {
    return {
        tagline: '',
        category: '',
        tags: '',
        links: Object.fromEntries(LINK_KEYS.map(key => [key, ''])) as Record<LinkKey, string>,
        about: {
            title: '',
            subtitle: '',
            problem: '',
            solution: '',
            validators: '',
            miners: '',
            future: '',
            benchmark: {
                benchmark_description: '',
                benchmark_url: '',
                benchmark_button_text: '',
                benchmark_subtext: '',
            },
            team: [],
            read_more: [],
        },
    };
}

export function draftFromPayload(payload: OwnerPayload | null | undefined): OwnerPayloadDraft {
    const draft = emptyDraft();
    if (!payload) return draft;
    draft.tagline = payload.tagline ?? '';
    draft.category = payload.category ?? '';
    draft.tags = (payload.tags ?? []).join(', ');
    for (const key of LINK_KEYS) {
        draft.links[key] = payload.links?.[key] ?? '';
    }
    const about = payload.about;
    if (about) {
        draft.about.title = about.title ?? '';
        draft.about.subtitle = about.subtitle ?? '';
        draft.about.problem = about.problem ?? '';
        draft.about.solution = about.solution ?? '';
        draft.about.validators = about.validators ?? '';
        draft.about.miners = about.miners ?? '';
        draft.about.future = (about.future ?? []).join('\n');
        draft.about.benchmark = {
            benchmark_description: about.benchmark?.benchmark_description ?? '',
            benchmark_url: about.benchmark?.benchmark_url ?? '',
            benchmark_button_text: about.benchmark?.benchmark_button_text ?? '',
            benchmark_subtext: about.benchmark?.benchmark_subtext ?? '',
        };
        draft.about.team = (about.team ?? []).map(member => ({
            name: member.name,
            description: member.description ?? '',
            twitter: member.twitter ?? '',
            linkedin: member.linkedin ?? '',
        }));
        draft.about.read_more = (about.read_more ?? []).map(link => ({
            title: link.title,
            subtitle: link.subtitle ?? '',
            url: link.url,
        }));
    }
    return draft;
}

const blank = (value: string) => value.trim() === '';

function compact<T extends object>(obj: T): Partial<T> | undefined {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
        if (value === undefined) continue;
        if (typeof value === 'string' && blank(value)) continue;
        if (Array.isArray(value) && value.length === 0) continue;
        out[key] = value;
    }
    return Object.keys(out).length > 0 ? (out as Partial<T>) : undefined;
}

/**
 * The draft as schema input: empty strings and empty lists removed so the
 * strict schema only sees what the owner actually filled in. Returns
 * `undefined` for a draft with nothing in it.
 */
export function draftToInput(draft: OwnerPayloadDraft): Record<string, unknown> | undefined {
    const tags = draft.tags
        .split(',')
        .map(tag => tag.trim())
        .filter(tag => tag.length > 0);
    const uniqueTags = Array.from(new Set(tags));

    const links = compact(draft.links);

    const future = draft.about.future
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0);

    const team = draft.about.team
        .map(member => compact(member))
        .filter((member): member is Partial<TeamMemberDraft> => member !== undefined);

    const readMore = draft.about.read_more
        .map(link => compact(link))
        .filter((link): link is Partial<ReadMoreDraft> => link !== undefined);

    const about = compact({
        title: draft.about.title,
        subtitle: draft.about.subtitle,
        problem: draft.about.problem,
        solution: draft.about.solution,
        validators: draft.about.validators,
        miners: draft.about.miners,
        future,
        benchmark: compact(draft.about.benchmark),
        team,
        read_more: readMore,
    });

    return compact({
        tagline: draft.tagline,
        category: draft.category,
        tags: uniqueTags,
        links,
        about,
    });
}

export function isDraftEmpty(draft: OwnerPayloadDraft): boolean {
    return draftToInput(draft) === undefined;
}

export interface DraftValidation {
    /** Strictly valid payload, or `null` when empty or invalid. */
    payload: OwnerPayload | null;
    /** `true` when the draft has no content at all. */
    empty: boolean;
    /** Field path (e.g. `links.x`, `about.team.0.name`) → first message. */
    issues: Record<string, string>;
}

export function validateDraft(draft: OwnerPayloadDraft): DraftValidation {
    const input = draftToInput(draft);
    if (input === undefined) return { payload: null, empty: true, issues: {} };
    const result = ownerPayloadSchema.safeParse(input);
    if (result.success) return { payload: result.data, empty: false, issues: {} };
    const issues: Record<string, string> = {};
    for (const issue of result.error.issues) {
        const path = issuePath(issue, draft);
        if (!(path in issues)) issues[path] = issue.message;
    }
    return { payload: null, empty: false, issues };
}

/**
 * Zod reports paths against the compacted input, where list indexes may have
 * shifted (blank team rows are dropped). Map array indexes back to the draft
 * row so the error lands on the input the owner is looking at.
 */
function issuePath(issue: z.ZodIssue, draft: OwnerPayloadDraft): string {
    const path = [...issue.path];
    if (path[0] === 'about' && (path[1] === 'team' || path[1] === 'read_more')) {
        const list = path[1] as 'team' | 'read_more';
        const compactedIndex = path[2];
        if (typeof compactedIndex === 'number') {
            const kept = draft.about[list]
                .map((row, index) => ({ row, index }))
                .filter(({ row }) => compact(row) !== undefined);
            const original = kept[compactedIndex]?.index;
            if (original !== undefined) path[2] = original;
        }
    }
    return path.join('.');
}

export interface ResolveAdditionalInput {
    mode: 'payload' | 'raw';
    rawAdditional: string;
    /** `validateDraft(draft).empty` */
    draftEmpty: boolean;
    /** Encoded envelope for the current draft, or null while invalid / encoding. */
    encoded: string | null;
    /** What is on chain right now, or null when unknown. */
    chainAdditional: string | null;
    /**
     * `true` when the draft decodes to exactly the payload on chain. The
     * chain bytes are then submitted as-is: two encoders (pako here, zlib in
     * btcli users' scripts) emit different bytes for the same content, and a
     * fresh envelope must not count as a change or trip the size check.
     */
    payloadUnchanged?: boolean;
}

/**
 * The `additional` value the tool would submit.
 *
 * In payload mode an EMPTY draft keeps whatever is on chain: opening the
 * payload tab must never turn "sign a name change" into "erase the owner's
 * prose or an undecodable payload". Clearing the field is an explicit action
 * in raw mode.
 */
export function resolveAdditionalField({
    mode,
    rawAdditional,
    draftEmpty,
    encoded,
    chainAdditional,
    payloadUnchanged = false,
}: ResolveAdditionalInput): string {
    if (mode === 'raw') return rawAdditional;
    if (draftEmpty) return chainAdditional ?? '';
    if (payloadUnchanged && chainAdditional !== null) return chainAdditional;
    return encoded ?? '';
}
