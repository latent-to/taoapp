import { describe, expect, it } from 'vitest';
import { parseExtrinsicParam, parseFullTransactionHash } from '../extrinsic-params';

describe('parseExtrinsicParam', () => {
    describe('block-extrinsic identifiers', () => {
        it('parses a "{block}-{index}" string', () => {
            expect(parseExtrinsicParam('600000-1')).toEqual({
                kind: 'blockExtrinsic',
                blockNumber: 600000,
                extrinsicIndex: 1,
            });
        });

        it('parses a zero-padded index', () => {
            expect(parseExtrinsicParam('600000-0001')).toEqual({
                kind: 'blockExtrinsic',
                blockNumber: 600000,
                extrinsicIndex: 1,
            });
        });

        it('accepts a zero block and index', () => {
            expect(parseExtrinsicParam('0-0')).toEqual({
                kind: 'blockExtrinsic',
                blockNumber: 0,
                extrinsicIndex: 0,
            });
        });
    });

    describe('transaction hashes', () => {
        it('parses a 0x-prefixed hash', () => {
            expect(parseExtrinsicParam('0x1234567890abcdef')).toEqual({
                kind: 'hash',
                extrinsicHash: '0x1234567890abcdef',
            });
        });

        it('adds a 0x prefix to a bare hex hash', () => {
            expect(parseExtrinsicParam('1234567890abcdef')).toEqual({
                kind: 'hash',
                extrinsicHash: '0x1234567890abcdef',
            });
        });

        it('accepts uppercase hex', () => {
            expect(parseExtrinsicParam('0xABCDEF')).toEqual({
                kind: 'hash',
                extrinsicHash: '0xABCDEF',
            });
        });

        it('treats a bare run of digits as a hash, not a block-extrinsic', () => {
            expect(parseExtrinsicParam('600000')).toEqual({
                kind: 'hash',
                extrinsicHash: '0x600000',
            });
        });
    });

    describe('parseFullTransactionHash', () => {
        const fullHash = '0x5b5cd60661d279dfa3717c4ab215d1a0a49e3b5e5ad993818056f7a97a918b7a';

        it('parses a 0x-prefixed 32-byte hash', () => {
            expect(parseFullTransactionHash(fullHash)).toBe(fullHash);
        });

        it('adds a 0x prefix to a bare 32-byte hash', () => {
            expect(parseFullTransactionHash(fullHash.slice(2))).toBe(fullHash);
        });

        it('rejects short hex that parseExtrinsicParam still accepts', () => {
            expect(parseFullTransactionHash('0x1234567890abcdef')).toBeNull();
            expect(parseFullTransactionHash('600000')).toBeNull();
        });

        it('rejects non-hex input', () => {
            expect(parseFullTransactionHash('0xghijkl')).toBeNull();
        });
    });

    describe('invalid identifiers', () => {
        it.each([
            ['empty string', ''],
            ['non-hex hash', '0xghijkl'],
            ['trailing hyphen', '600000-'],
            ['leading hyphen', '-1'],
            ['negative number', '-5-1'],
            ['extra segment', '600000-1-2'],
            ['stray characters', 'block/600000'],
        ])('returns null for %s', (_label, input) => {
            expect(parseExtrinsicParam(input)).toBeNull();
        });
    });
});
