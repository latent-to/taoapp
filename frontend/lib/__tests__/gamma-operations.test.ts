// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiPromise } from '@polkadot/api';
import { cryptoWaitReady, encodeAddress } from '@polkadot/util-crypto';

import {
    GAMMA_U64_MAX,
    MIN_GAMMA_OUT,
    formatGammaUnits,
    gammaU64Schema,
    minimumGammaOut,
    parseGammaUnits,
} from '../gamma-amounts';
import {
    buildGammaCall,
    createGammaFormKey,
    gammaCapAmount,
    gammaServiceHref,
    isGammaReviewCurrent,
    newGammaSpendReference,
    normalizeGammaExecution,
    type GammaExecution,
    type GammaMintIntent,
} from '../gamma-operations';

const A = encodeAddress(new Uint8Array(32).fill(10), 42);
const B_KEY = new Uint8Array(32).fill(42);
const GENESIS = `0x${'12'.repeat(32)}`;
const execution: GammaExecution = {
    effectiveAccount: A,
    signer: A,
    genesisHash: GENESIS,
    proxy: null,
    route: 'plain',
};
const mint: GammaMintIntent = {
    kind: 'mint',
    hotkey: A,
    netuid: 594,
    source: 'tao',
    amount: BigInt(10_000_000),
    slippageBps: 50,
    terms: { kind: 'new', spender: A, cap: { kind: 'paused' } },
};

beforeAll(async () => {
    await cryptoWaitReady();
});

describe('Gamma exact amounts', () => {
    it('round-trips the u64 ceiling and a single base unit', () => {
        expect(parseGammaUnits('18446744073.709551615')).toBe(GAMMA_U64_MAX);
        expect(formatGammaUnits(GAMMA_U64_MAX)).toBe('18446744073.709551615');
        expect(parseGammaUnits('.000000001')).toBe(BigInt(1));
        expect(() => parseGammaUnits('18446744073.709551616')).toThrow();
    });

    it.each(['0.1234567890', '0.0000000009', '1e-9', '-1', '+1', '0x1', '3,2', ''])(
        'rejects %s before conversion',
        value => expect(() => parseGammaUnits(value)).toThrow()
    );

    it('rejects JSON numbers, malformed values and integer overflow', () => {
        for (const value of [100, '', 'x', '01', '0x1', '18446744073709551616']) {
            expect(gammaU64Schema.safeParse(value).success).toBe(false);
        }
        expect(gammaU64Schema.parse(GAMMA_U64_MAX.toString())).toBe('18446744073709551615');
    });

    it('ceil rounds slippage, enforces the floor and retains u64 precision', () => {
        const quoted = BigInt(1_000_000_001);
        expect(minimumGammaOut(quoted)).toBe(BigInt(995_000_001));
        expect(minimumGammaOut(quoted, 0)).toBe(quoted);
        expect(minimumGammaOut(quoted, 9999)).toBe(MIN_GAMMA_OUT);
        expect(minimumGammaOut(GAMMA_U64_MAX, 0)).toBe(GAMMA_U64_MAX);
        expect(() => minimumGammaOut(MIN_GAMMA_OUT - BigInt(1))).toThrow();
        for (const bps of [-1, 1.5, 10000, NaN]) {
            expect(() => minimumGammaOut(quoted, bps)).toThrow();
        }
    });
});

describe('Gamma call encoding', () => {
    function apiWithBuilders() {
        const m = {
            mintGamma: vi.fn(),
            mintGammaWithStake: vi.fn(),
            setGammaDepositSpender: vi.fn(),
            setGammaDepositDailySpendCap: vi.fn(),
            moveGamma: vi.fn(),
            closeGammaDeposit: vi.fn(),
            spendGamma: vi.fn(),
            setService: vi.fn(),
        };
        const admin = { sudoSetSubnetGammaEnabled: vi.fn() };
        const api = { tx: { subtensorModule: m, adminUtils: admin } } as unknown as Pick<
            ApiPromise,
            'tx'
        >;
        return { api, m, admin };
    }

    it('passes explicit Some spender whether A=A or minting alpha to public B', () => {
        const { api, m } = apiWithBuilders();
        const b = encodeAddress(B_KEY, 42);
        const amounts = { amount: GAMMA_U64_MAX, minGammaOut: MIN_GAMMA_OUT };
        buildGammaCall(api, {
            kind: 'mint',
            netuid: 594,
            hotkey: A,
            source: 'tao',
            spender: A,
            dailySpendCap: BigInt(0),
            ...amounts,
        });
        buildGammaCall(api, {
            kind: 'mint',
            netuid: 594,
            hotkey: b,
            source: 'stake',
            sourceStakeHotkey: A,
            spender: b,
            dailySpendCap: null,
            ...amounts,
        });
        expect(m.mintGamma).toHaveBeenCalledWith(
            A,
            594,
            GAMMA_U64_MAX.toString(),
            '100000000',
            A,
            '0'
        );
        expect(m.mintGammaWithStake).toHaveBeenCalledWith(
            A,
            b,
            594,
            GAMMA_U64_MAX.toString(),
            '100000000',
            b,
            null
        );
    });

    it('encodes management calls and one spend entry using exact options', () => {
        const { api, m, admin } = apiWithBuilders();
        const b = encodeAddress(B_KEY, 42);
        const slot = { netuid: 594, hotkey: A };
        const reference = newGammaSpendReference();
        const amount = BigInt('9223372036854775808');
        buildGammaCall(api, { kind: 'setSpender', ...slot, spender: b });
        buildGammaCall(api, { kind: 'setCap', ...slot, cap: { kind: 'finite', amount } });
        buildGammaCall(api, { kind: 'setCap', ...slot, cap: { kind: 'uncapped' } });
        buildGammaCall(api, { kind: 'move', ...slot, destinationHotkey: b, amount });
        buildGammaCall(api, { kind: 'close', ...slot });
        buildGammaCall(api, { kind: 'spend', ...slot, amount, reference });
        buildGammaCall(api, { kind: 'setEnabled', netuid: 594, enabled: true });
        expect(m.setGammaDepositSpender).toHaveBeenCalledWith(A, 594, b);
        expect(m.setGammaDepositDailySpendCap).toHaveBeenNthCalledWith(
            1,
            A,
            594,
            amount.toString()
        );
        expect(m.setGammaDepositDailySpendCap).toHaveBeenNthCalledWith(2, A, 594, null);
        expect(m.moveGamma).toHaveBeenCalledWith(A, b, 594, amount.toString());
        expect(m.closeGammaDeposit).toHaveBeenCalledWith(A, 594);
        expect(reference).toMatch(/^0x[0-9a-f]{64}$/);
        expect(m.spendGamma).toHaveBeenCalledWith(594, [[A, amount.toString(), reference]]);
        expect(admin.sudoSetSubnetGammaEnabled).toHaveBeenCalledWith(594, true);
        expect(() => gammaCapAmount({ kind: 'finite', amount: BigInt(0) })).toThrow();
    });

    it('byte-limits service URL publications and uses an empty URL for removal', () => {
        const { api, m } = apiWithBuilders();
        const slot = { netuid: 594, hotkey: A, spender: A };
        const url = 'https://example.org/é';
        buildGammaCall(api, { kind: 'publishService', ...slot, url });
        buildGammaCall(api, { kind: 'updateService', ...slot, url });
        buildGammaCall(api, { kind: 'removeService', ...slot });
        expect(m.setService).toHaveBeenNthCalledWith(
            1,
            594,
            A,
            `0x${Buffer.from(url).toString('hex')}`,
            A
        );
        expect(m.setService).toHaveBeenNthCalledWith(
            2,
            594,
            A,
            `0x${Buffer.from(url).toString('hex')}`,
            A
        );
        expect(m.setService).toHaveBeenNthCalledWith(3, 594, A, '0x', A);
        expect(() =>
            buildGammaCall(api, { kind: 'updateService', ...slot, url: url + 'é'.repeat(120) })
        ).toThrow(/256 bytes/);
        expect(gammaServiceHref('javascript:alert(1)')).toBeNull();
        expect(gammaServiceHref('https://user:password@example.org')).toBeNull();
    });

    it('binds form responses to actual AccountId, exact fields, and the selected route', () => {
        const b = encodeAddress(B_KEY, 42);
        const key = createGammaFormKey(execution, mint);
        const review = { formKey: key };
        expect(isGammaReviewCurrent(review, execution, mint)).toBe(true);
        expect(isGammaReviewCurrent(review, execution, mint, true)).toBe(false);
        expect(isGammaReviewCurrent(review, execution, { ...mint, hotkey: b })).toBe(false);
        expect(
            isGammaReviewCurrent(review, execution, { ...mint, amount: mint.amount + BigInt(1) })
        ).toBe(false);
        expect(
            isGammaReviewCurrent(review, execution, {
                ...mint,
                source: 'stake',
                sourceStakeHotkey: b,
            })
        ).toBe(false);
        expect(isGammaReviewCurrent(review, { ...execution, route: 'mev' }, mint)).toBe(false);
        const alternate = encodeAddress(B_KEY, 0);
        expect(createGammaFormKey(execution, { ...mint, hotkey: alternate })).toBe(
            createGammaFormKey(execution, { ...mint, hotkey: b })
        );
        expect(() =>
            normalizeGammaExecution({
                ...execution,
                signer: b,
                proxy: { proxyType: 'Any', delay: 10 },
                route: 'mev',
            })
        ).toThrow(/delayed proxy/);
    });
});
