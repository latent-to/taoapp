import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { DataError } from '../data-error';
import {
    getRelayConfig,
    parseRelayConfig,
    relayAvailable,
    relayConfigQuery,
    relayConfigStaleTime,
    relayFeeCopy,
    RELAY_MAX_FEE_RAO,
    requireRelayPayment,
} from '../relay-client';

describe('parseRelayConfig', () => {
    const valid = {
        fee: 210000,
        fee_recipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
        max_ciphertext_bytes: 8192,
    };

    it('parses a valid payload', () => {
        const config = parseRelayConfig(valid);
        expect(config).toEqual({
            fee: 210000,
            feeRecipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
            maxCiphertextBytes: 8192,
        });
    });

    it('accepts fee_recipient: null', () => {
        const config = parseRelayConfig({ ...valid, fee_recipient: null });
        expect(config.feeRecipient).toBeNull();
    });

    it('rejects missing fee field', () => {
        expect(() => parseRelayConfig({ fee_recipient: null, max_ciphertext_bytes: 8192 })).toThrow(
            DataError
        );
    });

    it('rejects fee: 0', () => {
        expect(() => parseRelayConfig({ ...valid, fee: 0 })).toThrow(DataError);
    });

    it('rejects negative fee', () => {
        expect(() => parseRelayConfig({ ...valid, fee: -1 })).toThrow(DataError);
    });

    it('rejects non-integer fee', () => {
        expect(() => parseRelayConfig({ ...valid, fee: 1.5 })).toThrow(DataError);
    });

    it('rejects a fee above the client safety limit', () => {
        expect(() => parseRelayConfig({ ...valid, fee: RELAY_MAX_FEE_RAO + 1 })).toThrow(DataError);
    });

    it('rejects non-object input', () => {
        expect(() => parseRelayConfig('hello')).toThrow(DataError);
        expect(() => parseRelayConfig(null)).toThrow(DataError);
        expect(() => parseRelayConfig(42)).toThrow(DataError);
    });

    it('rejects missing max_ciphertext_bytes', () => {
        expect(() => parseRelayConfig({ fee: 210000, fee_recipient: null })).toThrow(DataError);
    });

    it('rejects an absent fee_recipient key rather than treating it as null', () => {
        expect(() => parseRelayConfig({ fee: 210000, max_ciphertext_bytes: 8192 })).toThrow(
            DataError
        );
    });

    it('rejects a non-string, non-null fee_recipient', () => {
        expect(() => parseRelayConfig({ ...valid, fee_recipient: 42 })).toThrow(DataError);
    });
});

describe('getRelayConfig', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('throws an http DataError carrying the status when the API rejects the request', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.resolve(new Response('nope', { status: 503 })))
        );

        await expect(getRelayConfig()).rejects.toMatchObject({
            name: 'DataError',
            kind: 'http',
            source: 'relay config',
            status: 503,
        });
    });

    it('returns the parsed config on success', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(() =>
                Promise.resolve(
                    Response.json({
                        fee: 310000,
                        fee_recipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
                        max_ciphertext_bytes: 8192,
                        rate_limit: { requests: 2, window_seconds: 60 },
                    })
                )
            )
        );

        await expect(getRelayConfig()).resolves.toEqual({
            fee: 310000,
            feeRecipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
            maxCiphertextBytes: 8192,
        });
    });

    it('refetches immediately after receiving config without a fee recipient', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                Response.json({
                    fee: 210000,
                    fee_recipient: null,
                    max_ciphertext_bytes: 8192,
                })
            )
            .mockResolvedValueOnce(
                Response.json({
                    fee: 210000,
                    fee_recipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
                    max_ciphertext_bytes: 8192,
                })
            );
        vi.stubGlobal('fetch', fetchMock);
        const queryClient = new QueryClient();

        await queryClient.fetchQuery(relayConfigQuery);
        await queryClient.fetchQuery(relayConfigQuery);

        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});

describe('relayConfigStaleTime', () => {
    it('caches usable config for one hour', () => {
        expect(
            relayConfigStaleTime({
                fee: 210000,
                feeRecipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
                maxCiphertextBytes: 8192,
            })
        ).toBe(60 * 60 * 1000);
    });

    it('marks config without a fee recipient immediately stale', () => {
        expect(
            relayConfigStaleTime({
                fee: 210000,
                feeRecipient: null,
                maxCiphertextBytes: 8192,
            })
        ).toBe(0);
    });
});

describe('relayAvailable', () => {
    it('is available when the config has a fee recipient', () => {
        expect(
            relayAvailable({
                fee: 210000,
                feeRecipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
                maxCiphertextBytes: 8192,
            })
        ).toBe(true);
    });

    it('is unavailable without a fee recipient', () => {
        expect(
            relayAvailable({
                fee: 210000,
                feeRecipient: null,
                maxCiphertextBytes: 8192,
            })
        ).toBe(false);
    });

    it('is unavailable before the config loads', () => {
        expect(relayAvailable(undefined)).toBe(false);
    });
});

describe('requireRelayPayment', () => {
    it('returns dest and amount when feeRecipient is set', () => {
        const result = requireRelayPayment({
            fee: 210000,
            feeRecipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
            maxCiphertextBytes: 8192,
        });
        expect(result).toEqual({
            dest: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
            amount: '210000',
        });
    });

    it('throws when feeRecipient is null', () => {
        expect(() =>
            requireRelayPayment({ fee: 210000, feeRecipient: null, maxCiphertextBytes: 8192 })
        ).toThrow(DataError);
    });
});

describe('relayFeeCopy', () => {
    it('quotes the fee when the relay can be paid', () => {
        expect(
            relayFeeCopy({
                fee: 210000,
                feeRecipient: '5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi',
                maxCiphertextBytes: 8192,
            })
        ).toBe('A τ 0.00021 fee applies to cover transaction costs.');
    });

    it('quotes no amount when the relay has no fee recipient', () => {
        expect(relayFeeCopy({ fee: 210000, feeRecipient: null, maxCiphertextBytes: 8192 })).toBe(
            'The relay service is unavailable right now, so transactions are sent without it.'
        );
    });

    it('quotes no amount when the config has not loaded', () => {
        expect(relayFeeCopy(undefined)).toBe(
            'The relay service is unavailable right now, so transactions are sent without it.'
        );
    });
});
