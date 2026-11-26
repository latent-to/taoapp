import { describe, expect, it } from 'vitest';
import {
    draftFromPayload,
    draftToInput,
    emptyDraft,
    emptyReadMore,
    emptyTeamMember,
    isDraftEmpty,
    resolveAdditionalField,
    validateDraft,
} from '@/lib/subnet-identity/draft';
import type { OwnerPayload } from '@/lib/subnet-identity/schema';

const PAYLOAD: OwnerPayload = {
    tagline: 'Hello',
    category: 'data',
    tags: ['a', 'b'],
    links: { x: 'https://x.com/a', docs: 'https://d.example/' },
    about: {
        title: 'T',
        problem: 'P',
        future: ['one', 'two'],
        benchmark: { benchmark_url: 'https://b.example/' },
        team: [{ name: 'N', twitter: 'https://x.com/n' }],
        read_more: [{ title: 'R', url: 'https://r.example/' }],
    },
};

describe('draft round trip', () => {
    it('empty draft validates as empty', () => {
        const draft = emptyDraft();
        expect(isDraftEmpty(draft)).toBe(true);
        expect(validateDraft(draft)).toEqual({ payload: null, empty: true, issues: {} });
    });

    it('payload → draft → payload is lossless', () => {
        const draft = draftFromPayload(PAYLOAD);
        expect(draft.tags).toBe('a, b');
        expect(draft.about.future).toBe('one\ntwo');
        expect(draft.about.team[0]).toEqual({
            name: 'N',
            description: '',
            twitter: 'https://x.com/n',
            linkedin: '',
        });
        const result = validateDraft(draft);
        expect(result.issues).toEqual({});
        expect(result.payload).toEqual(PAYLOAD);
    });

    it('drops blank rows, blank lines, and duplicate tags', () => {
        const draft = draftFromPayload({ tagline: 'x' });
        draft.tags = ' a, ,b , a ';
        draft.about.future = '\n one \n\n two \n';
        draft.about.team = [emptyTeamMember(), { ...emptyTeamMember(), name: 'Kept' }];
        draft.about.read_more = [emptyReadMore()];
        expect(draftToInput(draft)).toEqual({
            tagline: 'x',
            tags: ['a', 'b'],
            about: { future: ['one', 'two'], team: [{ name: 'Kept' }] },
        });
    });
});

describe('validateDraft issues', () => {
    it('reports paths for invalid links and over-long text', () => {
        const draft = emptyDraft();
        draft.links.x = 'http://insecure.example/';
        draft.tagline = 'x'.repeat(141);
        const { payload, empty, issues } = validateDraft(draft);
        expect(payload).toBeNull();
        expect(empty).toBe(false);
        expect(Object.keys(issues).sort()).toEqual(['links.x', 'tagline']);
        expect(issues['links.x']).toMatch(/https/);
    });

    it('maps list issues back to the draft row even when blank rows were dropped', () => {
        const draft = emptyDraft();
        draft.about.team = [
            emptyTeamMember(),
            { ...emptyTeamMember(), name: 'Ok' },
            { ...emptyTeamMember(), name: 'Bad', twitter: 'not-a-url' },
        ];
        const { issues } = validateDraft(draft);
        expect(Object.keys(issues)).toEqual(['about.team.2.twitter']);
    });

    it('requires a name on a team row that has other content', () => {
        const draft = emptyDraft();
        draft.about.team = [{ ...emptyTeamMember(), description: 'Role only' }];
        const { issues } = validateDraft(draft);
        expect(Object.keys(issues)).toEqual(['about.team.0.name']);
    });
});

describe('resolveAdditionalField', () => {
    const chain = 'Owner prose already on chain';

    it('keeps the on-chain value when the payload draft is empty', () => {
        expect(
            resolveAdditionalField({
                mode: 'payload',
                rawAdditional: chain,
                draftEmpty: true,
                encoded: null,
                chainAdditional: chain,
            })
        ).toBe(chain);
    });

    it('submits the encoded draft when there is one', () => {
        expect(
            resolveAdditionalField({
                mode: 'payload',
                rawAdditional: chain,
                draftEmpty: false,
                encoded: 'TAOAppv1:abc',
                chainAdditional: chain,
            })
        ).toBe('TAOAppv1:abc');
    });

    it('submits exactly the raw field in raw mode, including empty to clear', () => {
        expect(
            resolveAdditionalField({
                mode: 'raw',
                rawAdditional: '',
                draftEmpty: true,
                encoded: null,
                chainAdditional: chain,
            })
        ).toBe('');
    });

    it('falls back to empty when nothing is known about the chain', () => {
        expect(
            resolveAdditionalField({
                mode: 'payload',
                rawAdditional: '',
                draftEmpty: true,
                encoded: null,
                chainAdditional: null,
            })
        ).toBe('');
    });
});

describe('resolveAdditionalField with an unchanged payload', () => {
    it('submits the chain bytes verbatim instead of a fresh encoding', () => {
        const chain = 'TAOAppv1:bytes-from-zlib';
        expect(
            resolveAdditionalField({
                mode: 'payload',
                rawAdditional: chain,
                draftEmpty: false,
                encoded: 'TAOAppv1:bytes-from-pako',
                chainAdditional: chain,
                payloadUnchanged: true,
            })
        ).toBe(chain);
    });

    it('still submits the fresh encoding when the payload changed', () => {
        expect(
            resolveAdditionalField({
                mode: 'payload',
                rawAdditional: '',
                draftEmpty: false,
                encoded: 'TAOAppv1:new',
                chainAdditional: 'TAOAppv1:old',
                payloadUnchanged: false,
            })
        ).toBe('TAOAppv1:new');
    });
});
