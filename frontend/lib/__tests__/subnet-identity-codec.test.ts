import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    PAYLOAD_COMPRESSED_BUDGET,
    PAYLOAD_ENCODED_BUDGET,
    PAYLOAD_PREFIX,
    base64UrlDecode,
    base64UrlEncode,
    canonicalPayloadJson,
    decodePayload,
    detectPayloadVersion,
    encodePayload,
    parsePlainPayload,
} from '@/lib/subnet-identity/codec';
import { DICTIONARY_V1, DICTIONARY_V1_SHA256 } from '@/lib/subnet-identity/dictionary.v1';
import {
    SUBNET_IDENTITY_LIMITS,
    decodeIdentity,
    emptySubnetIdentity,
    hexToUtf8,
    utf8ByteLength,
    validateColdkeyIdentityFields,
    validateSubnetIdentityFields,
    emptyColdkeyIdentity,
} from '@/lib/subnet-identity/identity-fields';
import { sanitizeOwnerPayload, type OwnerPayload } from '@/lib/subnet-identity/schema';

const FULL_PAYLOAD: OwnerPayload = {
    tagline: 'Confidential Decentralized AI Cloud',
    category: 'compute',
    tags: ['inference', 'gpu', 'confidential'],
    links: {
        x: 'https://x.com/targon',
        docs: 'https://docs.targon.com/',
        dashboard: 'https://targon.com/dashboard',
    },
    about: {
        title: 'Targon',
        subtitle: 'Confidential Decentralized AI Cloud',
        problem:
            'Current AI infrastructure lacks security guarantees for sensitive workloads. Traditional cloud platforms cannot provide verifiable computation or protect proprietary models and data during execution, creating trust and security barriers for enterprise AI deployment.',
        solution:
            'Targon provides a secure AI infrastructure platform leveraging Confidential Compute (CC) and Protected PCIe (PPCIE) technology. Hardware-enforced security enables verifiable and trustworthy operations across the entire decentralized infrastructure.',
        validators:
            'Orchestrate competitive bidding rounds where miners submit price proposals for secure compute resources. Verify hardware attestation and security guarantees while selecting the most cost-effective bids.',
        miners: 'Compete in price bidding auctions to provide secure AI infrastructure using NVIDIA Confidential Compute or PPCIE technology. Submit competitive bids that drive down costs while maintaining hardware-enforced memory encryption.',
        future: ['Coming soon'],
        benchmark: {
            benchmark_description: 'Maximize the number of LLM tokens processed.',
            benchmark_url: 'https://targon.com/stats',
            benchmark_button_text: 'View stats',
        },
        team: [
            {
                name: 'Team Targon',
                description: 'Core contributors',
                twitter: 'https://x.com/targon',
            },
        ],
        read_more: [
            { title: 'Docs', subtitle: 'Getting started', url: 'https://docs.targon.com/' },
        ],
    },
};

describe('dictionary v1', () => {
    it('is frozen: the shipped constant matches the pinned hash and the canonical file', () => {
        const bytes = new TextEncoder().encode(DICTIONARY_V1);
        const hash = createHash('sha256').update(bytes).digest('hex');
        expect(hash).toBe(DICTIONARY_V1_SHA256);
        expect(DICTIONARY_V1_SHA256).toBe(
            'b6b934272c4d315ec32051797f9b024d34e33fa0570cccfafd8cc68acc1d8c6d'
        );

        const file = readFileSync(join(process.cwd(), 'lib/subnet-identity/dictionary.v1.txt'));
        expect(createHash('sha256').update(file).digest('hex')).toBe(DICTIONARY_V1_SHA256);
        expect(bytes.length).toBeLessThanOrEqual(32768);
    });
});

describe('base64url', () => {
    it('round-trips every remainder length without padding', () => {
        for (let len = 0; len <= 10; len++) {
            const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff);
            const text = base64UrlEncode(bytes);
            expect(text).not.toContain('=');
            expect(text).not.toMatch(/[+/]/);
            expect(Array.from(base64UrlDecode(text)!)).toEqual(Array.from(bytes));
        }
    });

    it('rejects characters outside the alphabet and impossible lengths', () => {
        expect(base64UrlDecode('ab$c')).toBeNull();
        expect(base64UrlDecode('abcde')).toBeNull();
    });
});

describe('budget constants', () => {
    it('derive from the 1024-byte additional limit', () => {
        expect(PAYLOAD_PREFIX).toBe('TAOAppv1:');
        expect(PAYLOAD_ENCODED_BUDGET).toBe(1024 - 9);
        expect(PAYLOAD_COMPRESSED_BUDGET).toBe(761);
    });
});

describe('encodePayload / decodePayload', () => {
    it('round-trips a full payload and fits a real About page in the field', async () => {
        const encoded = await encodePayload(FULL_PAYLOAD);
        expect(encoded.encoded.startsWith(PAYLOAD_PREFIX)).toBe(true);
        expect(encoded.fits).toBe(true);
        expect(encoded.encodedBytes).toBeLessThanOrEqual(SUBNET_IDENTITY_LIMITS.additional);
        expect(encoded.jsonBytes).toBeGreaterThan(1024); // only fits because of compression

        const decoded = await decodePayload(encoded.encoded);
        expect(decoded).toEqual(FULL_PAYLOAD);
    });

    it('is deterministic', async () => {
        const a = await encodePayload(FULL_PAYLOAD);
        const b = await encodePayload({ ...FULL_PAYLOAD });
        expect(a.encoded).toBe(b.encoded);
    });

    it('canonical JSON drops empty containers and orders keys by schema', () => {
        const json = canonicalPayloadJson({
            about: { title: 'T', future: [] },
            tags: [],
            links: { docs: 'https://d.example/' },
            tagline: 'Hi',
        });
        expect(json).toBe(
            '{"tagline":"Hi","links":{"docs":"https://d.example/"},"about":{"title":"T"}}'
        );
    });

    it('rejects an over-limit payload in strict mode', async () => {
        await expect(encodePayload({ tagline: 'x'.repeat(141) })).rejects.toThrow();
    });

    it('reports when the compressed payload does not fit', async () => {
        // Pseudo-random printable text does not compress; well over the budget.
        let seed = 0x9e3779b9;
        const noise = Array.from({ length: 3000 }, () => {
            seed ^= seed << 13;
            seed ^= seed >>> 17;
            seed ^= seed << 5;
            return String.fromCharCode(33 + ((seed >>> 0) % 90));
        }).join('');
        const encoded = await encodePayload({ about: { problem: noise } });
        expect(encoded.fits).toBe(false);
        expect(encoded.encodedBytes).toBeGreaterThan(SUBNET_IDENTITY_LIMITS.additional);
    });

    it('handles multi-byte text', async () => {
        const payload: OwnerPayload = { tagline: 'τao — 日本語 🚀', tags: ['τ'] };
        const encoded = await encodePayload(payload);
        expect(await decodePayload(encoded.encoded)).toEqual(payload);
    });

    it('tolerates surrounding whitespace on chain', async () => {
        const encoded = await encodePayload({ tagline: 'padded' });
        expect(await decodePayload(`  ${encoded.encoded}\n`)).toEqual({ tagline: 'padded' });
    });

    it('returns null for non-payload text, corrupt data, and empty input', async () => {
        expect(await decodePayload('Just a human sentence.')).toBeNull();
        expect(await decodePayload('')).toBeNull();
        expect(await decodePayload(null)).toBeNull();
        expect(await decodePayload(undefined)).toBeNull();
        expect(await decodePayload('TAOAppv1:')).toBeNull();
        expect(await decodePayload('TAOAppv1:!!!!')).toBeNull();
        expect(await decodePayload('TAOAppv1:AAAAAAAAAAAA')).toBeNull();
    });

    it('ignores payloads from an unknown major version', async () => {
        expect(await decodePayload('TAOAppv2:AAAA')).toBeNull();
        expect(await decodePayload('{"apiVersion":"TAOAppv2","tagline":"x"}')).toBeNull();
    });

    it('accepts the plain JSON form', async () => {
        const decoded = await decodePayload(
            '{"apiVersion":"TAOAppv1","tagline":"Plain","links":{"x":"https://x.com/a"},"extra":1}'
        );
        expect(decoded).toEqual({ tagline: 'Plain', links: { x: 'https://x.com/a' } });
        expect(parsePlainPayload('{"tagline":"no version"}')).toBeNull();
        expect(parsePlainPayload('not json')).toBeNull();
    });
});

describe('detectPayloadVersion', () => {
    it('reads the version from either form without decoding', () => {
        expect(detectPayloadVersion('TAOAppv1:abc')).toBe(1);
        expect(detectPayloadVersion('TAOAppv7:abc')).toBe(7);
        expect(detectPayloadVersion('{"apiVersion": "TAOAppv1"}')).toBe(1);
        expect(detectPayloadVersion('{"apiVersion":"TAOAppv3","a":1}')).toBe(3);
        expect(detectPayloadVersion('hello')).toBeNull();
        expect(detectPayloadVersion('{"tagline":"x"}')).toBeNull();
        expect(detectPayloadVersion('')).toBeNull();
        expect(detectPayloadVersion(undefined)).toBeNull();
    });
});

describe('sanitizeOwnerPayload', () => {
    it('drops invalid values but keeps the rest', () => {
        const result = sanitizeOwnerPayload({
            tagline: 'ok',
            category: 'not-a-category',
            tags: ['fine', 42, '', 'x'.repeat(25), 'fine'],
            links: {
                x: 'http://insecure.example/',
                docs: 'https://docs.example/',
                unknown: 'https://ignored.example/',
            },
            about: {
                title: 'T',
                future: ['a', 3, 'b'],
                team: [{ name: 'A' }, { noName: true }],
                read_more: [
                    { title: 'R', url: 'ftp://nope' },
                    { title: 'S', url: 'https://ok.example/' },
                ],
                benchmark: { benchmark_url: 'not a url' },
            },
            junk: true,
        });
        expect(result).toEqual({
            tagline: 'ok',
            category: 'not-a-category',
            tags: ['fine'],
            links: { docs: 'https://docs.example/' },
            about: {
                title: 'T',
                future: ['a', 'b'],
                team: [{ name: 'A' }],
                read_more: [{ title: 'S', url: 'https://ok.example/' }],
            },
        });
    });

    it('returns null when nothing usable remains', () => {
        expect(sanitizeOwnerPayload({ junk: 1 })).toBeNull();
        expect(sanitizeOwnerPayload('string')).toBeNull();
        expect(sanitizeOwnerPayload({ links: { x: 'bad' } })).toBeNull();
    });
});

describe('identity fields', () => {
    it('counts bytes, not characters', () => {
        expect(utf8ByteLength('abc')).toBe(3);
        expect(utf8ByteLength('τ')).toBe(2);
        expect(utf8ByteLength('🚀')).toBe(4);
    });

    it('flags fields over the chain limits', () => {
        const fields = { ...emptySubnetIdentity(), subnetName: 'τ'.repeat(129), discord: 'd' };
        expect(validateSubnetIdentityFields(fields)).toEqual([
            { field: 'subnetName', bytes: 258, limit: 256 },
        ]);
        expect(validateSubnetIdentityFields(emptySubnetIdentity())).toEqual([]);

        const cold = { ...emptyColdkeyIdentity(), url: 'u'.repeat(257) };
        expect(validateColdkeyIdentityFields(cold)).toEqual([
            { field: 'url', bytes: 257, limit: 256 },
        ]);
    });

    it('decodes hex safely', () => {
        expect(hexToUtf8('0x6869')).toBe('hi');
        expect(hexToUtf8('6869')).toBe('hi');
        expect(hexToUtf8('0x')).toBeUndefined();
        expect(hexToUtf8('0xzz')).toBeUndefined();
        expect(hexToUtf8('0x123')).toBeUndefined();
        expect(hexToUtf8(5)).toBeUndefined();
        expect(decodeIdentity({ subnetName: '0x2020746573742020', additional: '0x' })).toEqual({
            subnetName: 'test',
            additional: undefined,
            githubRepo: undefined,
            subnetContact: undefined,
            subnetUrl: undefined,
            discord: undefined,
            description: undefined,
            logoUrl: undefined,
        });
    });
});
