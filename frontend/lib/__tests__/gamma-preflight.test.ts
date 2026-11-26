// @vitest-environment node
import type { ApiPromise } from '@polkadot/api';
import type { ApiDecoration } from '@polkadot/api/types';
import { TypeRegistry } from '@polkadot/types';
import { encodeAddress } from '@polkadot/util-crypto';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GAMMA_U64_MAX } from '../gamma-amounts';
import { checkGammaRouteCapability, readGammaStakeAvailable } from '../gamma-chain';
import type { GammaDeposit } from '../gamma-client';
import type { GammaExecution, GammaIntent, GammaMintIntent } from '../gamma-operations';
import {
    checkGammaFunding,
    checkGammaReviewStillValid,
    prepareGammaReview,
} from '../gamma-preflight';

const A = encodeAddress(new Uint8Array(32).fill(10), 42);
const B = encodeAddress(new Uint8Array(32).fill(20), 42);
const C = encodeAddress(new Uint8Array(32).fill(30), 42);
const ZERO = BigInt(0);
const ONE = BigInt(1);
const NETUID = 594;
const genesisHash = `0x${'12'.repeat(32)}`;
const blockHash = `0x${'34'.repeat(32)}`;
const nextBlockHash = `0x${'56'.repeat(32)}`;
const big = BigInt('9223372036854775811');
const execution: GammaExecution = {
    effectiveAccount: A,
    signer: A,
    genesisHash,
    proxy: null,
    route: 'plain',
};
const mint: GammaMintIntent = {
    kind: 'mint',
    netuid: NETUID,
    hotkey: A,
    source: 'tao',
    amount: BigInt(10_000_000),
    slippageBps: 50,
    terms: { kind: 'new', spender: C, cap: { kind: 'uncapped' } },
};
const deposit: GammaDeposit = {
    netuid: NETUID,
    hotkey: A,
    coldkey: A,
    spender: C,
    daily_spend_cap: '100',
    spendable: '5',
    balance: '200',
};

const registry = new TypeRegistry();
registry.register({
    TestAccount: { data: 'TestBalance' },
    TestBalance: { free: 'u64', reserved: 'u64', frozen: 'u64' },
    TestPrice: { fedAt: 'u64' },
    TestPosition: {
        hotkey: 'AccountId32',
        coldkey: 'AccountId32',
        netuid: 'Compact<u16>',
        stake: 'Compact<u64>',
    },
    TestAvailability: { total: 'Compact<u64>', locked: 'Compact<u64>', available: 'Compact<u64>' },
    TestBond: { locked: 'u64' },
    TestService: { url: 'Bytes', spender: 'AccountId32' },
});
const accountId = (value: string) => registry.createType('AccountId32', value);
const bool = (value: boolean) => registry.createType('bool', value);
const u64 = (value: bigint | number) => registry.createType('u64', value);
const codec = (json: unknown) => ({ toJSON: () => json });
const rpc = <T>(value: T) => vi.fn(async () => value);
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function fixture({
    vacantOwner = null,
    count = 0,
    free = GAMMA_U64_MAX,
    frozen = ZERO,
    reserved = ZERO,
    mevKeyBytes = 1184,
    available = big,
    held = big + BigInt(11),
    collateral = BigInt(10),
    hash = blockHash,
    height = 1000,
    lastFeed = height,
    lastUpdate = 0,
    pendingEpoch = 0,
    subnetOwner = A,
    registered = true,
    validator = true,
    serviceSpender = null,
    subtoken = true,
    globalEnabled = true,
    subnetEnabled = true,
    runtimeSpec = 490,
    liveSpec = runtimeSpec,
    transactionVersion = 1,
    proxyType = 'NonCritical',
    grantDelay = 0,
    secondGrantDelay,
    allowedCalls = [],
    realAuthority = false,
}: {
    vacantOwner?: string | null;
    count?: number;
    free?: bigint;
    frozen?: bigint;
    reserved?: bigint;
    mevKeyBytes?: number;
    available?: bigint;
    held?: bigint;
    collateral?: bigint;
    hash?: string;
    height?: number;
    lastFeed?: number | null;
    lastUpdate?: number;
    pendingEpoch?: number;
    subnetOwner?: string;
    registered?: boolean;
    validator?: boolean;
    serviceSpender?: string | null;
    subtoken?: boolean;
    globalEnabled?: boolean;
    subnetEnabled?: boolean;
    runtimeSpec?: number;
    liveSpec?: number;
    transactionVersion?: number;
    proxyType?: string;
    grantDelay?: number;
    secondGrantDelay?: number;
    allowedCalls?: Array<[number, number]>;
    realAuthority?: boolean;
} = {}) {
    const hotkeyOwner = (address: string) => (address === C ? A : vacantOwner);
    const owner = Object.assign(
        vi.fn(async (address: string) => accountId(hotkeyOwner(address) ?? B)),
        { size: vi.fn(async (address: string) => u64(hotkeyOwner(address) ? 32 : 0)) }
    );
    const m = {
        owner,
        networksAdded: rpc(bool(true)),
        coldkeyGammaHotkeys: rpc(
            registry.createType(
                'Vec<AccountId32>',
                Array.from({ length: count }, () => B)
            )
        ),
        subtokenEnabled: rpc(bool(subtoken)),
        gammaEnabled: rpc(bool(globalEnabled)),
        subnetGammaEnabled: rpc(bool(subnetEnabled)),
        taoUsdPrice: rpc(
            registry.createType('Option<TestPrice>', lastFeed === null ? null : { fedAt: lastFeed })
        ),
        minerCollateral: rpc(
            registry.createType('Option<TestBond>', { locked: collateral.toString() })
        ),
        subnetAlphaOut: rpc(u64(GAMMA_U64_MAX)),
        subnetOwner: rpc(accountId(subnetOwner)),
        subnetOwnerHotkey: rpc(accountId(B)),
        uids: rpc(registry.createType('Option<u16>', registered ? 2 : null)),
        validatorPermit: rpc(registry.createType('Vec<bool>', [false, false, validator])),
        adminFreezeWindow: rpc(u64(5)),
        tempo: rpc(u64(360)),
        lastEpochBlock: rpc(u64(720)),
        pendingEpochAt: rpc(u64(pendingEpoch)),
        ownerHyperparamRateLimit: rpc(u64(2)),
        lastRateLimitedBlock: rpc(u64(lastUpdate)),
        services: rpc(
            registry.createType(
                'Option<TestService>',
                serviceSpender
                    ? { url: '0x68747470733a2f2f6578616d706c652e636f6d', spender: serviceSpender }
                    : null
            )
        ),
    };
    const position = rpc(
        registry.createType('Option<TestPosition>', {
            hotkey: C,
            coldkey: A,
            netuid: NETUID,
            stake: held.toString(),
        })
    );
    const stakeAvailability = rpc(
        registry.createType('BTreeMap<AccountId32,BTreeMap<u16,TestAvailability>>', {
            [A]: {
                [NETUID]: {
                    total: GAMMA_U64_MAX.toString(),
                    locked: '3',
                    available: available.toString(),
                },
            },
        })
    );
    const version = (specVersion: number) => ({
        specVersion: registry.createType('u32', specVersion),
        transactionVersion: registry.createType('u32', transactionVersion),
    });
    const at = {
        query: {
            subtensorModule: m,
            system: {
                account: rpc(
                    registry.createType('TestAccount', {
                        data: {
                            free: free.toString(),
                            reserved: reserved.toString(),
                            frozen: frozen.toString(),
                        },
                    })
                ),
            },
            mevShield: {
                nextKey: rpc(registry.createType('Option<Bytes>', `0x${'12'.repeat(mevKeyBytes)}`)),
            },
            proxy: {
                proxies: rpc(
                    codec([
                        [
                            { delegate: B, proxyType, delay: grantDelay },
                            ...(secondGrantDelay === undefined
                                ? []
                                : [{ delegate: B, proxyType, delay: secondGrantDelay }]),
                        ],
                        0,
                    ])
                ),
            },
            hashedAccounts: {
                accounts: {
                    size: vi.fn(async address => u64(address === A && realAuthority ? 1 : 0)),
                },
                mlDsaAccounts: { size: rpc(u64(0)) },
                derivedAuthorities: { size: rpc(u64(0)) },
            },
        },
        call: {
            stakeInfoRuntimeApi: {
                getStakeInfoForHotkeyColdkeyNetuid: position,
                getStakeAvailabilityForColdkeys: stakeAvailability,
            },
            proxyFilterRuntimeApi: {
                getProxyFilters: rpc(
                    codec([
                        {
                            proxyType: 1,
                            deprecated: false,
                            name: `0x${Buffer.from(proxyType).toString('hex')}`,
                            filterMode: {
                                allow: allowedCalls.map(([palletIndex, callIndex]) => ({
                                    palletIndex,
                                    callIndex,
                                    constraint: null,
                                })),
                            },
                        },
                    ])
                ),
            },
        },
        consts: { balances: { existentialDeposit: u64(500) } },
    } as unknown as ApiDecoration<'promise'>;
    const build = (callIndex: number, palletIndex = 7) =>
        vi.fn(() => ({
            method: { callIndex: Uint8Array.of(palletIndex, callIndex) },
        }));
    const api = {
        at: rpc(at),
        genesisHash: { toHex: () => genesisHash },
        runtimeVersion: version(liveSpec),
        rpc: {
            chain: {
                getFinalizedHead: rpc({ toHex: () => hash }),
                getHeader: rpc({ number: registry.createType('u32', height) }),
            },
            state: { getRuntimeVersion: rpc(version(runtimeSpec)) },
        },
        tx: {
            subtensorModule: {
                mintGamma: build(158),
                mintGammaWithStake: build(159),
                moveGamma: build(160),
                closeGammaDeposit: build(161),
                setGammaDepositSpender: build(162),
                setGammaDepositDailySpendCap: build(163),
                spendGamma: build(164),
                setService: build(165),
            },
            adminUtils: { sudoSetSubnetGammaEnabled: build(117, 19) },
            mevShield: { submitEncrypted: build(1, 41) },
        },
    } as unknown as ApiPromise;
    return { api, at, m, position, stakeAvailability };
}

function apiReads({
    slots = {},
    gammaOut = '1000000001',
    valuation = '18446744073709551615',
    hash = blockHash,
    height = 1000,
}: {
    slots?: Record<string, GammaDeposit>;
    gammaOut?: string;
    valuation?: string;
    hash?: string;
    height?: number;
} = {}) {
    const fetchMock = vi.fn(async (url: string) => {
        const { pathname, searchParams: q } = new URL(url, 'http://localhost');
        expect(q.get('genesis_hash')).toBe(genesisHash);
        expect(q.get('block_hash')).toBe(hash);
        const snapshot = {
            genesis_hash: genesisHash,
            block_hash: hash,
            block_number: height,
            network: 'Bittensor',
        };
        if (pathname.endsWith('/deposit')) {
            return Response.json({ snapshot, deposit: slots[q.get('hotkey') ?? ''] ?? null });
        }
        if (pathname.endsWith('/quote')) {
            return Response.json({
                snapshot,
                netuid: Number(q.get('netuid')),
                source: q.get('source'),
                amount: q.get('amount'),
                alpha_burned: '999',
                valuation_rao: valuation,
                gamma_out: gammaOut,
            });
        }
        throw new Error(`Unexpected read ${pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

async function review(api: ApiPromise, intent: GammaIntent = mint, route = execution) {
    const queryClient = client();
    try {
        return await prepareGammaReview(api, queryClient, route, intent);
    } finally {
        queryClient.clear();
    }
}

afterEach(() => vi.unstubAllGlobals());

describe('Gamma preflight', () => {
    it('values a self-address Mint separately from its TAO debit and actual payer fees', async () => {
        apiReads();
        const { api, m } = fixture({
            free: mint.amount + BigInt(505),
            frozen: BigInt(10000),
            reserved: BigInt(10000),
        });
        const prepared = await review(api);
        expect(prepared.call).toMatchObject({
            hotkey: A,
            spender: C,
            dailySpendCap: null,
            minGammaOut: BigInt(995_000_001),
        });
        expect(prepared.details).toMatchObject({
            maxTaoDebitRao: mint.amount,
            quote: { valuation_rao: GAMMA_U64_MAX.toString() },
        });
        expect(prepared.runtime).toEqual({ specVersion: 490, transactionVersion: 1 });
        expect(m.owner.size).toHaveBeenCalledWith(A);
        expect(() =>
            checkGammaFunding(prepared, [{ payer: A, amountRao: BigInt(5) }])
        ).not.toThrow();
        expect(() =>
            checkGammaFunding(prepared, [
                { payer: A, amountRao: BigInt(3) },
                { payer: A, amountRao: BigInt(3) },
            ])
        ).toThrow(/available TAO/);
    });

    it('checks distinct public deposit and source-stake hotkeys against exact locks and collateral', async () => {
        const intent = {
            ...mint,
            hotkey: B,
            source: 'stake' as const,
            sourceStakeHotkey: C,
            amount: big,
        };
        apiReads();
        const { api, at, m, position } = fixture();
        expect(await readGammaStakeAvailable(at, A, C, NETUID)).toBe(big);
        const prepared = await review(api, intent);
        expect(prepared.call).toMatchObject({ hotkey: B, sourceStakeHotkey: C, amount: big });
        expect(prepared.details).toMatchObject({ maxTaoDebitRao: ZERO, sourceStakeAvailable: big });
        expect(position).toHaveBeenCalledWith(C, A, NETUID);
        expect(m.minerCollateral).toHaveBeenCalledWith(NETUID, C, A);
        await expect(review(api, { ...intent, amount: big + ONE })).rejects.toThrow(
            /unlocked alpha/
        );
        await expect(review(fixture({ held: big, collateral: ONE }).api, intent)).rejects.toThrow(
            /unlocked alpha/
        );
    });

    it('uses owner association only for opening while protecting an existing deposit’s explicit terms', async () => {
        apiReads();
        await expect(review(fixture({ vacantOwner: B }).api)).rejects.toThrow(/associated/);
        await expect(review(fixture({ count: 64 }).api)).rejects.toThrow(/deposit limit/);

        const existing = {
            ...mint,
            terms: { kind: 'existing' as const, spender: C, dailySpendCap: BigInt(100) },
        };
        apiReads({ slots: { [A]: { ...deposit, coldkey: B } } });
        await expect(review(fixture().api, existing)).rejects.toThrow(/belongs to another/);

        apiReads({ slots: { [A]: deposit } });
        const prepared = await review(fixture({ vacantOwner: B }).api, existing);
        expect(prepared.call).toMatchObject({ spender: C, dailySpendCap: BigInt(100) });
        expect(prepared.details).toMatchObject({ existingCapUnguarded: false });
        await expect(review(fixture().api, mint)).rejects.toThrow(/terms changed/);
        await expect(
            review(fixture().api, {
                ...existing,
                terms: { ...existing.terms, dailySpendCap: BigInt(99) },
            })
        ).rejects.toThrow(/terms changed/);

        apiReads({ slots: { [A]: { ...deposit, daily_spend_cap: null } } });
        const uncapped = await review(fixture().api, {
            ...existing,
            terms: { ...existing.terms, dailySpendCap: null },
        });
        expect(uncapped.call).toMatchObject({ dailySpendCap: null });
        expect(uncapped.details).toMatchObject({ existingCapUnguarded: true });
    });

    it.each([
        [{ globalEnabled: false }, /disabled on this network/],
        [{ subnetEnabled: false }, /unavailable on this subnet/],
        [{ subtoken: false }, /unavailable on this subnet/],
        [{ lastFeed: null }, /price feed/],
        [{ lastFeed: 699 }, /price feed/],
    ] as const)(
        'fails safely before asking for a quote with ineligible chain state %j',
        async (input, error) => {
            const fetchMock = apiReads();
            await expect(review(fixture(input).api)).rejects.toThrow(error);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock.mock.calls[0][0]).toContain('/deposit?');
        }
    );

    it('enforces quote minimum, overflow and network identity', async () => {
        apiReads({ gammaOut: '99999999' });
        await expect(review(fixture().api)).rejects.toThrow(/outside/);
        apiReads({ slots: { [A]: { ...deposit, balance: GAMMA_U64_MAX.toString() } } });
        await expect(
            review(fixture().api, {
                ...mint,
                terms: { kind: 'existing', spender: C, dailySpendCap: BigInt(100) },
            })
        ).rejects.toThrow(/maximum balance/);
        const wrongNetwork = { ...execution, genesisHash: blockHash };
        await expect(review(fixture().api, mint, wrongNetwork)).rejects.toThrow(/network changed/);
        apiReads({ height: 999 });
        await expect(review(fixture().api)).rejects.toThrow(/finalized block/);
    });

    it('allows up-to Move at the slot limit when it closes the origin and blocks nonempty Close', async () => {
        apiReads({ slots: { [A]: deposit } });
        const move = {
            kind: 'move' as const,
            netuid: NETUID,
            hotkey: A,
            destinationHotkey: B,
            amount: BigInt(300),
        };
        const prepared = await review(fixture({ count: 64 }).api, move);
        expect(prepared.call).toMatchObject({ amount: BigInt(300) });
        expect(prepared.details).toMatchObject({
            estimatedAmount: BigInt(200),
            estimatedOriginCloses: true,
            destination: null,
            destinationTerms: { spender: C, dailySpendCap: BigInt(100) },
        });
        await expect(
            review(fixture({ count: 64 }).api, { ...move, amount: BigInt(199) })
        ).rejects.toThrow(/deposit limit/);
        await expect(
            review(fixture().api, { kind: 'close', netuid: NETUID, hotkey: A })
        ).rejects.toThrow(/empty/);
    });

    it('authorizes the named spender and enforces runtime spendable rather than balance or cap', async () => {
        apiReads({ slots: { [A]: deposit } });
        const spend = {
            kind: 'spend' as const,
            netuid: NETUID,
            hotkey: A,
            amount: BigInt(6),
            reference: blockHash,
        };
        const spender = { ...execution, effectiveAccount: C, signer: C };
        await expect(review(fixture().api, spend)).rejects.toThrow(/named spender/);
        await expect(review(fixture().api, spend, spender)).rejects.toThrow(/spend now/);
        await expect(
            review(fixture().api, { ...spend, amount: BigInt(5) }, spender)
        ).resolves.toMatchObject({
            call: { reference: blockHash },
            details: { kind: 'deposit', deposit },
        });
    });

    it('checks the selected grant’s first match, per-call permission and security floor', async () => {
        apiReads();
        const proxy = { ...execution, signer: B, proxy: { proxyType: 'NonCritical', delay: 0 } };
        await expect(
            review(fixture({ allowedCalls: [[7, 158]] }).api, mint, proxy)
        ).resolves.toBeDefined();
        await expect(
            review(fixture({ allowedCalls: [[19, 117]] }).api, mint, proxy)
        ).rejects.toThrow(/cannot perform/);
        await expect(
            review(
                fixture({ grantDelay: 0, secondGrantDelay: 1, allowedCalls: [[7, 158]] }).api,
                mint,
                { ...proxy, proxy: { ...proxy.proxy, delay: 1 } }
            )
        ).rejects.toThrow(/grant has changed/);
        await expect(
            review(fixture({ allowedCalls: [[7, 158]], realAuthority: true }).api, mint, proxy)
        ).rejects.toThrow(/security requirements/);
    });

    it('allows an authorized lease account for Admin Enable and enforces its independent limits', async () => {
        const enable = { kind: 'setEnabled' as const, netuid: NETUID, enabled: true };
        const lease = {
            ...execution,
            signer: B,
            proxy: { proxyType: 'SubnetLeaseBeneficiary', delay: 0 },
        };
        const params = {
            proxyType: lease.proxy.proxyType,
            allowedCalls: [[19, 117]] as Array<[number, number]>,
        };
        const { api, m } = fixture(params);
        await expect(review(api, enable, lease)).resolves.toMatchObject({ call: enable });
        expect(m.lastRateLimitedBlock).toHaveBeenCalledWith({
            OwnerHyperparamUpdate: [NETUID, 'SubnetGammaEnabled'],
        });
        await expect(
            review(fixture({ ...params, lastUpdate: 500 }).api, enable, lease)
        ).rejects.toThrow(/cooldown/);
        await expect(
            review(fixture({ ...params, pendingEpoch: 1001 }).api, enable, lease)
        ).rejects.toThrow(/weights window/);
        await expect(
            review(fixture({ ...params, subnetOwner: B }).api, enable, lease)
        ).rejects.toThrow(/owner account/);
        await expect(review(api, { ...enable, netuid: 0 }, lease)).rejects.toThrow(/root subnet/);
    });

    it('allows registered validator service publication without a subnet-owner guard and removal after deregistration', async () => {
        const publish = {
            kind: 'publishService' as const,
            netuid: NETUID,
            hotkey: C,
            spender: B,
            url: 'https://example.com',
        };
        await expect(review(fixture({ subnetOwner: B }).api, publish)).resolves.toMatchObject({
            call: publish,
        });
        await expect(
            review(fixture({ subnetOwner: B, validator: false }).api, publish)
        ).rejects.toThrow(/validator permit/);
        await expect(review(fixture({ registered: false }).api, publish)).rejects.toThrow(
            /registered/
        );
        const remove = { kind: 'removeService' as const, netuid: NETUID, hotkey: C };
        await expect(
            review(fixture({ registered: false, serviceSpender: B }).api, remove)
        ).resolves.toMatchObject({
            call: { ...remove, spender: B },
        });
    });

    it('requires a usable on-chain MEV key for shielded routes', async () => {
        const { api, at } = fixture({ mevKeyBytes: 1 });
        await expect(
            checkGammaRouteCapability(api, at, { ...execution, route: 'mev' })
        ).rejects.toThrow(/unavailable/);
        await expect(checkGammaRouteCapability(api, at, execution)).resolves.toBeUndefined();
    });

    it('charges the owner, actual signer and relay transfer independently at their exact limits', async () => {
        apiReads();
        const relay = {
            ...execution,
            signer: B,
            proxy: { proxyType: 'NonCritical', delay: 0 },
            route: 'relay' as const,
            relay: { recipient: C, amountRao: BigInt(20) },
        };
        const prepared = await review(fixture({ allowedCalls: [[7, 158]] }).api, mint, relay);
        const balances = {
            ...prepared,
            taoAvailableByPayer: new Map([
                [A, mint.amount + ONE],
                [B, BigInt(25)],
            ]),
        };
        expect(() =>
            checkGammaFunding(balances, [
                { payer: A, amountRao: ONE },
                { payer: B, amountRao: BigInt(5) },
            ])
        ).not.toThrow();
        expect(() => checkGammaFunding(balances, [{ payer: B, amountRao: BigInt(6) }])).toThrow(
            /available TAO/
        );
        expect(() => checkGammaFunding(balances, [{ payer: A, amountRao: BigInt(2) }])).toThrow(
            /available TAO/
        );
    });
});

describe('Gamma review freshness', () => {
    it('keeps the original signed limit across newer blocks and refuses insufficient fresh quotes or changed runtimes', async () => {
        apiReads();
        const reviewed = await review(fixture().api);
        const next = { hash: nextBlockHash, height: 1001 };
        apiReads({ ...next, gammaOut: '999000000' });
        const fresh = await review(fixture(next).api);
        expect(fresh.call).not.toEqual(reviewed.call);
        expect(() => checkGammaReviewStillValid(reviewed, fresh)).not.toThrow();
        apiReads({ ...next, gammaOut: '994000000' });
        const low = await review(fixture(next).api);
        expect(() => checkGammaReviewStillValid(reviewed, low)).toThrow(/Review/);
        const upgrade = await review(fixture({ ...next, runtimeSpec: 491 }).api);
        expect(() => checkGammaReviewStillValid(reviewed, upgrade)).toThrow(/Review/);
        await expect(review(fixture({ ...next, liveSpec: 491 }).api)).rejects.toThrow(
            /runtime changed/
        );
    });

    it('requires another Review when the Move destination terms change or the funding source changes', async () => {
        const move = {
            kind: 'move' as const,
            netuid: NETUID,
            hotkey: A,
            destinationHotkey: B,
            amount: BigInt(50),
        };
        apiReads({ slots: { [A]: deposit, [B]: { ...deposit, hotkey: B } } });
        const reviewed = await review(fixture().api, move);
        apiReads({ slots: { [A]: deposit, [B]: { ...deposit, hotkey: B, spender: A } } });
        const changed = await review(fixture().api, move);
        expect(() => checkGammaReviewStillValid(reviewed, changed)).toThrow(/Review/);

        apiReads();
        const tao = await review(fixture().api);
        const stake = await review(fixture().api, {
            ...mint,
            source: 'stake',
            sourceStakeHotkey: C,
        });
        expect(() => checkGammaReviewStillValid(tao, stake)).toThrow(/Review/);
    });
});
