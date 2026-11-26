import { describe, expect, it, vi } from 'vitest';
import type { Registry } from '@polkadot/types/types';
import {
    decodeErrorsWithLookup,
    decodeErrorsWithRegistry,
    extractErrorsFromEvents,
    parseErrorHex,
    parseSubtensorError,
    runtimeErrorsToLookup,
} from '../subtensor-extrinsic-errors';

const subtensorErrors = {
    '3': { error: 'HotKeyNotRegisteredInSubNet', description: 'Hotkey is not registered.' },
};

function failed(dispatch: unknown) {
    return { event_name: 'ExtrinsicFailed', item: JSON.stringify({ dispatch_error: dispatch }) };
}

const swapPriceLimit = failed({ Module: { index: 28, error: '0x03000000' } });

// Mainnet metadata slice: pallet 7 SubtensorModule, pallet 28 Swap
function mockRegistry(): Registry {
    const errors: Record<string, { section: string; name: string; docs: string[] }> = {
        '7:3': { section: 'subtensorModule', name: 'HotKeyNotRegisteredInSubNet', docs: [] },
        '28:3': {
            section: 'swap',
            name: 'PriceLimitExceeded',
            docs: ['The operation would exceed the price limit.'],
        },
    };
    const pallets = [
        { index: { toNumber: () => 7 }, name: { toString: () => 'SubtensorModule' } },
        { index: { toNumber: () => 28 }, name: { toString: () => 'Swap' } },
    ];
    return {
        findMetaError: vi.fn((bytes: Uint8Array) => {
            const meta = errors[`${bytes[0]}:${bytes[1]}`];
            if (!meta) throw new Error('findMetaError: Unable to find Error');
            return meta;
        }),
        metadata: { pallets },
    } as unknown as Registry;
}

describe('parseErrorHex', () => {
    it('reads the module error bytes as a little-endian u32', () => {
        expect(parseErrorHex('0x03000000')).toBe(3);
        expect(parseErrorHex('0x0a010000')).toBe(266);
        expect(parseErrorHex([3, 0, 0, 0])).toBe(3);
        expect(parseErrorHex(3)).toBe(3);
    });

    it('rejects anything that is not four bytes', () => {
        expect(parseErrorHex('0x03')).toBeNull();
        expect(parseErrorHex('nope')).toBeNull();
        expect(parseErrorHex(null)).toBeNull();
    });
});

describe('parseSubtensorError', () => {
    it('names SubtensorModule errors from the curated registry', () => {
        expect(
            parseSubtensorError(
                failed({ Module: { index: 7, error: '0x03000000' } }),
                subtensorErrors
            )
        ).toEqual({
            palletIndex: 7,
            pallet: 'SubtensorModule',
            errorCode: 3,
            errorInfo: subtensorErrors['3'],
            rawError: '0x03000000',
            eventName: 'ExtrinsicFailed',
        });
    });

    it('keeps other pallets as pallet + code for the chain metadata to name', () => {
        expect(parseSubtensorError(swapPriceLimit, subtensorErrors)).toEqual({
            palletIndex: 28,
            pallet: null,
            errorCode: 3,
            errorInfo: null,
            rawError: '0x03000000',
            eventName: 'ExtrinsicFailed',
        });
    });

    it('names runtime-level dispatch errors', () => {
        expect(parseSubtensorError(failed('BadOrigin'), subtensorErrors)).toMatchObject({
            palletIndex: null,
            errorCode: null,
            errorInfo: { error: 'BadOrigin' },
        });
        expect(
            parseSubtensorError(failed({ Token: 'FundsUnavailable' }), subtensorErrors)
        ).toMatchObject({
            errorInfo: { error: 'Token.FundsUnavailable' },
            rawError: '{"Token":"FundsUnavailable"}',
        });
        expect(parseSubtensorError(failed({ Other: null }), subtensorErrors)).toMatchObject({
            errorInfo: { error: 'Other', description: '' },
        });
    });

    it('reads batch failures from their own fields', () => {
        const error = { Module: { index: 28, error: '0x03000000' } };
        expect(
            parseSubtensorError(
                { event_name: 'BatchInterrupted', data: JSON.stringify({ index: 1, error }) },
                subtensorErrors
            )
        ).toMatchObject({ palletIndex: 28, errorCode: 3, eventName: 'BatchInterrupted' });
        expect(
            parseSubtensorError(
                { event_name: 'ItemFailed', item: JSON.stringify({ error }) },
                subtensorErrors
            )
        ).toMatchObject({ palletIndex: 28, errorCode: 3, eventName: 'ItemFailed' });
    });

    it('skips events that are not failures or have no usable payload', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(parseSubtensorError({ event_name: 'ExtrinsicSuccess' }, subtensorErrors)).toBeNull();
        expect(
            parseSubtensorError({ event_name: 'ExtrinsicFailed', item: null }, subtensorErrors)
        ).toBeNull();
        expect(
            parseSubtensorError(
                { event_name: 'ExtrinsicFailed', item: '{not json' },
                subtensorErrors
            )
        ).toBeNull();
        expect(
            parseSubtensorError(failed({ Module: { index: 28, error: '0x03' } }), subtensorErrors)
        ).toBeNull();
    });
});

describe('decodeErrorsWithLookup', () => {
    // Spec 391 slice: Swap had an extra variant before PriceLimitExceeded,
    // and the curated registry's index 3 names another error
    const runtime = runtimeErrorsToLookup([
        {
            pallet_index: 28,
            pallet: 'Swap',
            error_index: 3,
            error: 'PriceLimitExceeded',
            description: 'The operation would exceed the price limit.',
        },
        {
            pallet_index: 7,
            pallet: 'SubtensorModule',
            error_index: 3,
            error: 'HotKeyNotRegisteredInSubNet',
            description: 'On-chain docs.',
        },
        {
            pallet_index: 7,
            pallet: 'SubtensorModule',
            error_index: 4,
            error: 'SomethingElse',
            description: 'Not what the curated registry says.',
        },
    ]);

    it('names any pallet from the block runtime', () => {
        const [error] = decodeErrorsWithLookup(
            extractErrorsFromEvents([swapPriceLimit], subtensorErrors),
            runtime
        );
        expect(error).toMatchObject({
            pallet: 'Swap',
            errorInfo: {
                error: 'PriceLimitExceeded',
                description: 'The operation would exceed the price limit.',
            },
        });
    });

    it('overlays the curated description only when it names the same variant', () => {
        const [same, other] = decodeErrorsWithLookup(
            extractErrorsFromEvents(
                [
                    failed({ Module: { index: 7, error: '0x03000000' } }),
                    failed({ Module: { index: 7, error: '0x04000000' } }),
                ],
                { ...subtensorErrors, '4': { error: 'Stale', description: 'Stale text.' } }
            ),
            runtime,
            { ...subtensorErrors, '4': { error: 'Stale', description: 'Stale text.' } }
        );
        expect(same.errorInfo).toEqual(subtensorErrors['3']);
        expect(other.errorInfo).toEqual({
            error: 'SomethingElse',
            description: 'Not what the curated registry says.',
        });
    });

    it('leaves unknown and runtime-level errors unchanged', () => {
        const parsed = extractErrorsFromEvents(
            [failed({ Module: { index: 99, error: '0x01000000' } }), failed('BadOrigin')],
            subtensorErrors
        );
        expect(decodeErrorsWithLookup(parsed, runtime)).toEqual(parsed);
    });
});

describe('decodeErrorsWithRegistry', () => {
    it('names other pallets from the chain metadata', () => {
        const [error] = decodeErrorsWithRegistry(
            extractErrorsFromEvents([swapPriceLimit], subtensorErrors),
            mockRegistry()
        );
        expect(error).toMatchObject({
            pallet: 'Swap',
            errorInfo: {
                error: 'PriceLimitExceeded',
                description: 'The operation would exceed the price limit.',
            },
        });
    });

    it('keeps the curated SubtensorModule description', () => {
        const [error] = decodeErrorsWithRegistry(
            extractErrorsFromEvents(
                [failed({ Module: { index: 7, error: '0x03000000' } })],
                subtensorErrors
            ),
            mockRegistry()
        );
        expect(error).toMatchObject({ pallet: 'SubtensorModule', errorInfo: subtensorErrors['3'] });
    });

    it('does not override an error the block runtime already named', () => {
        const registry = mockRegistry();
        const named = decodeErrorsWithLookup(
            extractErrorsFromEvents([swapPriceLimit], subtensorErrors),
            runtimeErrorsToLookup([
                {
                    pallet_index: 28,
                    pallet: 'Swap',
                    error_index: 3,
                    error: 'OldName',
                    description: 'Old docs.',
                },
            ])
        );
        expect(decodeErrorsWithRegistry(named, registry)).toEqual(named);
        expect(registry.findMetaError).not.toHaveBeenCalled();
    });

    it('leaves errors the runtime no longer defines, and runtime-level errors, unchanged', () => {
        const parsed = extractErrorsFromEvents(
            [failed({ Module: { index: 99, error: '0x01000000' } }), failed('BadOrigin')],
            subtensorErrors
        );
        expect(decodeErrorsWithRegistry(parsed, mockRegistry())).toEqual(parsed);
    });

    it('looks up the variant by its low byte', () => {
        const registry = mockRegistry();
        decodeErrorsWithRegistry(
            extractErrorsFromEvents([failed({ Module: { index: 28, error: '0x03010000' } })], {}),
            registry
        );
        expect(registry.findMetaError).toHaveBeenCalledWith(new Uint8Array([28, 3]));
    });
});
