import { describe, expect, it, vi } from 'vitest';
import { verifyInnerTransaction } from '../subtensor-utils';

function createMockApi({
    extrinsics = [] as Array<{ hash: { toHex: () => string } }>,
    events = [] as Array<{ phase: any; event: any }>,
    rpcError,
}: {
    extrinsics?: Array<{ hash: { toHex: () => string } }>;
    events?: Array<{ phase: any; event: any }>;
    rpcError?: Error;
}) {
    const api = {
        rpc: {
            chain: {
                getBlock: rpcError
                    ? vi.fn().mockRejectedValue(rpcError)
                    : vi.fn().mockResolvedValue({
                          block: { extrinsics },
                      }),
            },
        },
        query: {
            system: {
                events: {
                    at: rpcError
                        ? vi.fn().mockRejectedValue(rpcError)
                        : vi.fn().mockResolvedValue(events),
                },
            },
        },
        events: {
            system: {
                ExtrinsicFailed: {
                    is: vi.fn((event: any) => event._type === 'ExtrinsicFailed'),
                },
            },
        },
        registry: {
            findMetaError: vi.fn().mockReturnValue({
                section: 'subtensorModule',
                method: 'SlippageTooHigh',
                docs: ['Slippage tolerance exceeded'],
            }),
        },
    };
    return api as any;
}

function mockExtrinsic(hash: string) {
    return { hash: { toHex: () => hash } };
}

function mockPhase(extIndex: number) {
    return {
        isApplyExtrinsic: true,
        asApplyExtrinsic: { eq: (idx: number) => idx === extIndex },
    };
}

describe('verifyInnerTransaction', () => {
    const BLOCK_HASH = '0xabc123';
    const INNER_TX_HASH = '0xdef456';

    it('returns success when inner tx found and no ExtrinsicFailed', async () => {
        const api = createMockApi({
            extrinsics: [mockExtrinsic('0xother'), mockExtrinsic(INNER_TX_HASH)],
            events: [
                {
                    phase: mockPhase(1),
                    event: { _type: 'ExtrinsicSuccess' },
                },
            ],
        });

        const result = await verifyInnerTransaction(api, BLOCK_HASH, INNER_TX_HASH);

        expect(result).toEqual({ found: true, success: true, blockHash: BLOCK_HASH });
    });

    it('returns error with parsed dispatch error when ExtrinsicFailed', async () => {
        const dispatchError = { isModule: true, asModule: {} };
        const api = createMockApi({
            extrinsics: [mockExtrinsic(INNER_TX_HASH)],
            events: [
                {
                    phase: mockPhase(0),
                    event: {
                        _type: 'ExtrinsicFailed',
                        data: [dispatchError],
                    },
                },
            ],
        });

        const result = await verifyInnerTransaction(api, BLOCK_HASH, INNER_TX_HASH);

        expect(result).toEqual({
            found: true,
            success: false,
            error: 'subtensorModule.SlippageTooHigh: Slippage tolerance exceeded',
            blockHash: BLOCK_HASH,
        });
    });

    it('returns not found when tx hash not in block', async () => {
        const api = createMockApi({
            extrinsics: [mockExtrinsic('0xunrelated1'), mockExtrinsic('0xunrelated2')],
            events: [],
        });

        const result = await verifyInnerTransaction(api, BLOCK_HASH, INNER_TX_HASH);

        expect(result).toEqual({
            found: false,
            success: false,
            error: 'Shielded transaction was not included by validator',
        });
    });

    it('returns verification failed when RPC throws', async () => {
        const api = createMockApi({
            rpcError: new Error('WebSocket disconnected'),
        });

        const result = await verifyInnerTransaction(api, BLOCK_HASH, INNER_TX_HASH);

        expect(result).toEqual({
            found: false,
            success: false,
            error: 'Verification failed: WebSocket disconnected',
        });
    });
});
