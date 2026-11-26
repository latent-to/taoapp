import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePayload, encodePayload } from '@/lib/subnet-identity/codec';
import { DICTIONARY_V1_SHA256 } from '@/lib/subnet-identity/dictionary.v1';
import type { OwnerPayload } from '@/lib/subnet-identity/schema';

/**
 * Cross-implementation fixture shared with tests/etl/test_identity_codec.py (and api/subnet_identity_payload.py via tests/api).
 * `encoded_ts` was produced by this codec, `encoded_py` by Python's zlib with
 * the same dictionary. Each side must decode both, which proves the wire
 * format is implementation-independent before any backend relies on it.
 */
interface FixtureCase {
    name: string;
    payload: OwnerPayload;
    json: string;
    encoded_ts: string;
    encoded_py: string;
}

interface Fixture {
    dictionary_sha256: string;
    cases: FixtureCase[];
}

const fixture: Fixture = JSON.parse(
    readFileSync(join(process.cwd(), 'lib/__tests__/fixtures/taoapp-v1-payloads.json'), 'utf8')
);

describe('TAOAppv1 cross-implementation fixture', () => {
    it('was generated with the shipped dictionary', () => {
        expect(fixture.dictionary_sha256).toBe(DICTIONARY_V1_SHA256);
        expect(fixture.cases.length).toBeGreaterThan(0);
    });

    for (const testCase of fixture.cases) {
        it(`decodes "${testCase.name}" from both encoders and re-encodes identically`, async () => {
            expect(await decodePayload(testCase.encoded_ts)).toEqual(testCase.payload);
            expect(await decodePayload(testCase.encoded_py)).toEqual(testCase.payload);
            expect((await encodePayload(testCase.payload)).encoded).toBe(testCase.encoded_ts);
        });
    }
});
