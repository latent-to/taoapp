/**
 * TAOAppv1 owner payload schema.
 *
 * This is the JSON that lives (compressed) inside a subnet identity's
 * `additional` field. Every key is optional. Unknown keys are ignored so a v1
 * reader survives additive changes. `about` mirrors `SubnetAboutContent` so
 * the About tab renders owner content through the same component as the
 * curated rows.
 *
 * Two entry points:
 *   - `ownerPayloadSchema.safeParse(input)`: strict, for the editor. Errors
 *     tell the owner exactly what to fix.
 *   - `sanitizeOwnerPayload(raw)`: lenient, for on-chain data. Drops anything
 *     invalid and keeps the rest, because one bad link must not blank a page.
 */

import { z } from 'zod';

export const PAYLOAD_API_VERSION = 'TAOAppv1';

/**
 * Preset categories the editor offers. They are suggestions so most subnets
 * land on a shared vocabulary, not an enum: any trimmed string up to
 * `LIMITS.category` characters is a valid `category` on chain.
 */
export const SUBNET_CATEGORY_PRESETS = [
    'inference',
    'training',
    'compute',
    'data',
    'storage',
    'agents',
    'finance',
    'media',
    'science',
    'other',
] as const;
export type SubnetCategoryPreset = (typeof SUBNET_CATEGORY_PRESETS)[number];

export const LINK_KEYS = [
    'x',
    'telegram',
    'docs',
    'dashboard',
    'whitepaper',
    'huggingface',
    'youtube',
    'linkedin',
    'github',
] as const;
export type LinkKey = (typeof LINK_KEYS)[number];

export const LIMITS = {
    tagline: 140,
    category: 32,
    tag: 24,
    tags: 8,
    linkUrl: 200,
    aboutTitle: 120,
    aboutSubtitle: 200,
    aboutParagraph: 3000,
    futureItem: 300,
    futureItems: 12,
    benchmarkDescription: 600,
    benchmarkUrl: 300,
    benchmarkButtonText: 60,
    benchmarkSubtext: 200,
    teamMembers: 10,
    teamName: 80,
    teamDescription: 200,
    readMoreItems: 10,
    readMoreTitle: 80,
    readMoreSubtitle: 200,
    readMoreUrl: 300,
} as const;

function isHttpsUrl(value: string): boolean {
    try {
        return new URL(value).protocol === 'https:';
    } catch {
        return false;
    }
}

const httpsUrl = (max: number) =>
    z.string().trim().max(max).refine(isHttpsUrl, { message: 'Must be an https:// URL' });

const text = (max: number) => z.string().trim().min(1).max(max);

const linksSchema = z.object(
    Object.fromEntries(LINK_KEYS.map(key => [key, httpsUrl(LIMITS.linkUrl).optional()])) as Record<
        LinkKey,
        z.ZodOptional<ReturnType<typeof httpsUrl>>
    >
);

export const benchmarkSchema = z.object({
    benchmark_description: text(LIMITS.benchmarkDescription).optional(),
    benchmark_url: httpsUrl(LIMITS.benchmarkUrl).optional(),
    benchmark_button_text: text(LIMITS.benchmarkButtonText).optional(),
    benchmark_subtext: text(LIMITS.benchmarkSubtext).optional(),
});

export const teamMemberSchema = z.object({
    name: text(LIMITS.teamName),
    description: text(LIMITS.teamDescription).optional(),
    twitter: httpsUrl(LIMITS.linkUrl).optional(),
    linkedin: httpsUrl(LIMITS.linkUrl).optional(),
});

export const readMoreSchema = z.object({
    title: text(LIMITS.readMoreTitle),
    subtitle: text(LIMITS.readMoreSubtitle).optional(),
    url: httpsUrl(LIMITS.readMoreUrl),
});

export const aboutSchema = z.object({
    title: text(LIMITS.aboutTitle).optional(),
    subtitle: text(LIMITS.aboutSubtitle).optional(),
    problem: text(LIMITS.aboutParagraph).optional(),
    solution: text(LIMITS.aboutParagraph).optional(),
    validators: text(LIMITS.aboutParagraph).optional(),
    miners: text(LIMITS.aboutParagraph).optional(),
    future: z.array(text(LIMITS.futureItem)).max(LIMITS.futureItems).optional(),
    benchmark: benchmarkSchema.optional(),
    team: z.array(teamMemberSchema).max(LIMITS.teamMembers).optional(),
    read_more: z.array(readMoreSchema).max(LIMITS.readMoreItems).optional(),
});

export const ownerPayloadSchema = z.object({
    tagline: text(LIMITS.tagline).optional(),
    category: text(LIMITS.category).optional(),
    tags: z.array(text(LIMITS.tag)).max(LIMITS.tags).optional(),
    links: linksSchema.optional(),
    about: aboutSchema.optional(),
});

export type OwnerPayload = z.infer<typeof ownerPayloadSchema>;
export type OwnerPayloadAbout = z.infer<typeof aboutSchema>;
export type OwnerPayloadLinks = z.infer<typeof linksSchema>;

// ---------------------------------------------------------------------------
// Lenient sanitizer for on-chain data
// ---------------------------------------------------------------------------

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function keepIf<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
    const result = schema.safeParse(value);
    return result.success ? result.data : undefined;
}

function keepArray<T>(schema: z.ZodType<T>, value: unknown, max: number): T[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const kept: T[] = [];
    for (const item of value) {
        const parsed = schema.safeParse(item);
        if (parsed.success) kept.push(parsed.data);
        if (kept.length === max) break;
    }
    return kept.length > 0 ? kept : undefined;
}

function sanitizeObject<S extends z.ZodRawShape>(
    shape: S,
    value: unknown
): z.infer<z.ZodObject<S>> | undefined {
    if (!isRecord(value)) return undefined;
    const out: Raw = {};
    for (const [key, schema] of Object.entries(shape)) {
        const kept = keepIf(schema as z.ZodType<unknown>, value[key]);
        if (kept !== undefined) out[key] = kept;
    }
    return Object.keys(out).length > 0 ? (out as z.infer<z.ZodObject<S>>) : undefined;
}

/**
 * Best-effort reading of a payload from chain data. Drops invalid values and
 * unknown keys, keeps everything else. Returns `null` when nothing usable
 * remains.
 */
export function sanitizeOwnerPayload(raw: unknown): OwnerPayload | null {
    if (!isRecord(raw)) return null;
    const payload: OwnerPayload = {};

    const tagline = keepIf(ownerPayloadSchema.shape.tagline, raw.tagline);
    if (tagline !== undefined) payload.tagline = tagline;

    const category = keepIf(ownerPayloadSchema.shape.category, raw.category);
    if (category !== undefined) payload.category = category;

    const tags = keepArray(text(LIMITS.tag), raw.tags, LIMITS.tags);
    if (tags) payload.tags = Array.from(new Set(tags));

    const links = sanitizeObject(linksSchema.shape, raw.links);
    if (links) payload.links = links;

    if (isRecord(raw.about)) {
        const about: OwnerPayloadAbout = {};
        const scalarKeys = [
            'title',
            'subtitle',
            'problem',
            'solution',
            'validators',
            'miners',
        ] as const;
        for (const key of scalarKeys) {
            const kept = keepIf(aboutSchema.shape[key], raw.about[key]);
            if (kept !== undefined) about[key] = kept;
        }
        const future = keepArray(text(LIMITS.futureItem), raw.about.future, LIMITS.futureItems);
        if (future) about.future = future;
        const benchmark = sanitizeObject(benchmarkSchema.shape, raw.about.benchmark);
        if (benchmark) about.benchmark = benchmark;
        const team = keepArray(teamMemberSchema, raw.about.team, LIMITS.teamMembers);
        if (team) about.team = team;
        const readMore = keepArray(readMoreSchema, raw.about.read_more, LIMITS.readMoreItems);
        if (readMore) about.read_more = readMore;
        if (Object.keys(about).length > 0) payload.about = about;
    }

    return Object.keys(payload).length > 0 ? payload : null;
}

// ---------------------------------------------------------------------------
// Canonical form
// ---------------------------------------------------------------------------

/**
 * Rebuilds a parsed payload with keys in schema order and without empty
 * containers, so `JSON.stringify` is deterministic: the same content always
 * compresses to the same bytes, and a diff against chain state is meaningful.
 */
export function canonicalizeOwnerPayload(payload: OwnerPayload): OwnerPayload {
    const out: OwnerPayload = {};
    if (payload.tagline) out.tagline = payload.tagline;
    if (payload.category) out.category = payload.category;
    if (payload.tags && payload.tags.length > 0) out.tags = [...payload.tags];
    if (payload.links) {
        const links: OwnerPayloadLinks = {};
        for (const key of LINK_KEYS) {
            if (payload.links[key]) links[key] = payload.links[key];
        }
        if (Object.keys(links).length > 0) out.links = links;
    }
    if (payload.about) {
        const a = payload.about;
        const about: OwnerPayloadAbout = {};
        if (a.title) about.title = a.title;
        if (a.subtitle) about.subtitle = a.subtitle;
        if (a.problem) about.problem = a.problem;
        if (a.solution) about.solution = a.solution;
        if (a.validators) about.validators = a.validators;
        if (a.miners) about.miners = a.miners;
        if (a.future && a.future.length > 0) about.future = [...a.future];
        if (a.benchmark) {
            const b = a.benchmark;
            const benchmark: NonNullable<OwnerPayloadAbout['benchmark']> = {};
            if (b.benchmark_description) benchmark.benchmark_description = b.benchmark_description;
            if (b.benchmark_url) benchmark.benchmark_url = b.benchmark_url;
            if (b.benchmark_button_text) benchmark.benchmark_button_text = b.benchmark_button_text;
            if (b.benchmark_subtext) benchmark.benchmark_subtext = b.benchmark_subtext;
            if (Object.keys(benchmark).length > 0) about.benchmark = benchmark;
        }
        if (a.team && a.team.length > 0) {
            about.team = a.team.map(m => {
                const member: (typeof a.team)[number] = { name: m.name };
                if (m.description) member.description = m.description;
                if (m.twitter) member.twitter = m.twitter;
                if (m.linkedin) member.linkedin = m.linkedin;
                return member;
            });
        }
        if (a.read_more && a.read_more.length > 0) {
            about.read_more = a.read_more.map(r =>
                r.subtitle
                    ? { title: r.title, subtitle: r.subtitle, url: r.url }
                    : { title: r.title, url: r.url }
            );
        }
        if (Object.keys(about).length > 0) out.about = about;
    }
    return out;
}
