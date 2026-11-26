import type { ApiPromise } from '@polkadot/api';
import type { ApiDecoration, SubmittableExtrinsic } from '@polkadot/api/types';
import type { Codec } from '@polkadot/types/types';
import { hexToString, u8aToHex } from '@polkadot/util';
import { z } from 'zod';

import { gammaNetuidSchema, gammaU64Schema, normalizeGammaAddress } from '@/lib/gamma-amounts';
import type { GammaExecution } from '@/lib/gamma-operations';

type State = ApiDecoration<'promise'>;

const chainAddress = z.string().transform(normalizeGammaAddress);
const chainU64 = gammaU64Schema.transform(BigInt);
const codecBytes = z.instanceof(Uint8Array);
// SCALE structs and BTreeMaps are Map subclasses in Polkadot.js. Keep the
// integer codecs intact until conversion to decimal, avoiding numeric JSON.
const codecMap = z.instanceof(Map<unknown, unknown>);
const codecText = z
    .custom<Codec>(
        value =>
            typeof value === 'object' &&
            value !== null &&
            'toU8a' in value &&
            typeof value.toU8a === 'function'
    )
    .transform(value => value.toString());

function record(value: unknown): Map<unknown, unknown> {
    return codecMap.parse(value);
}

function uint(value: unknown): bigint {
    return chainU64.parse(codecText.parse(value));
}

function optional(value: Codec): unknown {
    const codec = z
        .object({
            isNone: z.boolean(),
            value: z.unknown(),
        })
        .parse(value);
    return codec.isNone ? null : codec.value;
}

function codecBool(value: Codec): boolean {
    return z.boolean().parse(value.toJSON());
}

function min(left: bigint, right: bigint): bigint {
    return left < right ? left : right;
}

function sub(left: bigint, right: bigint): bigint {
    return left > right ? left - right : BigInt(0);
}

export async function readGammaTaoAvailable(at: State, address: string): Promise<bigint> {
    const account = record(await at.query.system.account(address));
    const data = record(account.get('data'));
    const free = uint(data.get('free'));
    // Freezes apply to the total balance, so held (reserved) funds count toward
    // them: pallet_balances uses `untouchable = frozen.saturating_sub(reserved)`.
    const frozen = sub(uint(data.get('frozen')), uint(data.get('reserved')));
    const ed = uint(at.consts.balances.existentialDeposit);
    // Balances reducible_balance(Preserve, Polite). Both the Mint transfer
    // and protocol fee withdrawal preserve the paying account.
    return sub(free, frozen > ed ? frozen : ed);
}

export async function readGammaHotkeyOwner(at: State, hotkey: string): Promise<string | null> {
    const owner = at.query.subtensorModule.owner;
    const [size, account] = await Promise.all([owner.size(hotkey), owner(hotkey)]);
    // Owner is ValueQuery. A missing key and a stored all-zero AccountId
    // have the same decoded value and different dispatch semantics.
    return size.isZero() ? null : chainAddress.parse(account.toJSON());
}

export async function readGammaDepositCount(at: State, netuid: number, coldkey: string) {
    const list = await at.query.subtensorModule.coldkeyGammaHotkeys(netuid, coldkey);
    return z.array(chainAddress).parse(list.toJSON()).length;
}

export async function readGammaMintFlags(at: State, netuid: number, block: bigint) {
    const m = at.query.subtensorModule;
    const [subtoken, price, gammaEnabled, subnetGammaEnabled] = await Promise.all([
        m.subtokenEnabled(netuid),
        m.taoUsdPrice(),
        m.gammaEnabled(),
        m.subnetGammaEnabled(netuid),
    ]);
    const present = optional(price);
    const oracleFresh =
        present !== null && sub(block, uint(record(present).get('fedAt'))) <= BigInt(300);
    return {
        subtoken: codecBool(subtoken),
        gammaEnabled: codecBool(gammaEnabled),
        subnetGammaEnabled: codecBool(subnetGammaEnabled),
        oracleFresh,
    };
}

export async function readGammaStakeAvailable(
    at: State,
    coldkey: string,
    hotkey: string,
    netuid: number
): Promise<bigint> {
    const m = at.query.subtensorModule;
    const stake = at.call.stakeInfoRuntimeApi;
    const [position, availability, collateral, alphaOut, owner] = await Promise.all([
        stake.getStakeInfoForHotkeyColdkeyNetuid(hotkey, coldkey, netuid),
        stake.getStakeAvailabilityForColdkeys([coldkey], [netuid]),
        m.minerCollateral(netuid, hotkey, coldkey),
        m.subnetAlphaOut(netuid),
        readGammaHotkeyOwner(at, hotkey),
    ]);
    const positionValue = optional(position);
    // Only the hotkey's existence matters, not who owns it: do_burn_alpha
    // rejects a hotkey without an Owner entry (HotKeyAccountNotExists).
    if (positionValue === null || owner === null) return BigInt(0);
    const row = record(positionValue);
    if (
        chainAddress.parse(codecText.parse(row.get('coldkey'))) !== coldkey ||
        chainAddress.parse(codecText.parse(row.get('hotkey'))) !== hotkey ||
        gammaNetuidSchema.parse(Number(codecText.parse(row.get('netuid')))) !== netuid
    ) {
        throw new Error('Stake position does not match the requested accounts.');
    }
    const subnetRows = Array.from(record(availability)).filter(
        ([account]) => chainAddress.parse(codecText.parse(account)) === coldkey
    );
    if (subnetRows.length !== 1)
        throw new Error('Stake availability is missing the requested account.');
    const subnet = Array.from(record(subnetRows[0][1])).find(
        ([id]) => gammaNetuidSchema.parse(Number(codecText.parse(id))) === netuid
    );
    if (!subnet) return BigInt(0);
    const bond = optional(collateral);
    const held = uint(row.get('stake'));
    const freePosition = sub(held, bond === null ? BigInt(0) : uint(record(bond).get('locked')));
    return min(min(freePosition, uint(record(subnet[1]).get('available'))), uint(alphaOut));
}

const chainIndex = z.number().int().min(0).max(255);
const proxyGrants = z.tuple([
    z.array(
        z.object({
            delegate: chainAddress,
            proxyType: z.string(),
            delay: z.number().int().nonnegative(),
        })
    ),
    z.unknown(),
]);
const proxyFilters = z.array(
    z.object({
        proxyType: chainIndex,
        name: z
            .string()
            .regex(/^0x(?:[0-9a-f]{2})+$/i)
            .transform(hexToString),
        deprecated: z.boolean(),
        filterMode: z.union([
            z.object({ allowAll: z.null() }),
            z.object({
                allow: z.array(
                    z.object({
                        palletIndex: chainIndex,
                        callIndex: chainIndex,
                        constraint: z.unknown().refine(value => value !== undefined),
                    })
                ),
            }),
        ]),
    })
);

async function authorityLevel(at: State, address: string): Promise<number> {
    const pallet = at.query.hashedAccounts;
    const [hashed, mldsa, derived] = await Promise.all([
        pallet.accounts.size(address),
        pallet.mlDsaAccounts.size(address),
        pallet.derivedAuthorities.size(address),
    ]);
    if (!hashed.isZero()) return 1;
    if (!mldsa.isZero() || !derived.isZero()) return 2;
    return 0;
}

export async function checkGammaProxyPermission(
    at: State,
    execution: GammaExecution,
    call: SubmittableExtrinsic<'promise'>
): Promise<void> {
    const { effectiveAccount, signer, proxy } = execution;
    if (!proxy) return;
    const [grantsResult, filtersResult, realLevel] = await Promise.all([
        at.query.proxy.proxies(effectiveAccount),
        at.call.proxyFilterRuntimeApi.getProxyFilters(null),
        authorityLevel(at, effectiveAccount),
    ]);
    const [grants] = proxyGrants.parse(grantsResult.toJSON());
    // find_proxy chooses the first stored match for the forced proxy type.
    const grant = grants.find(row => row.delegate === signer && row.proxyType === proxy.proxyType);
    if (!grant || grant.delay !== proxy.delay)
        throw new Error('The selected proxy grant has changed.');
    if (realLevel > 0 && (await authorityLevel(at, signer)) < realLevel) {
        throw new Error('This signer does not meet the account’s proxy security requirements.');
    }
    const filter = proxyFilters
        .parse(filtersResult.toJSON())
        .find(row => row.name === proxy.proxyType);
    const [palletIndex, callIndex] = call.method.callIndex;
    if (
        !filter ||
        filter.deprecated ||
        ('allow' in filter.filterMode &&
            !filter.filterMode.allow.some(
                row =>
                    row.palletIndex === palletIndex &&
                    row.callIndex === callIndex &&
                    row.constraint === null
            ))
    ) {
        throw new Error('The selected proxy cannot perform this Gamma operation.');
    }
}

export async function checkGammaRouteCapability(
    api: Pick<ApiPromise, 'tx'>,
    at: State,
    execution: GammaExecution
) {
    if (execution.route === 'plain') return;
    if (!api.tx.mevShield?.submitEncrypted || !at.query.mevShield?.nextKey) {
        throw new Error('MEV Shield is unavailable on this network.');
    }
    const key = codecBytes.safeParse(optional(await at.query.mevShield.nextKey()));
    if (!key.success || key.data.length !== 1184) {
        throw new Error('MEV Shield is temporarily unavailable.');
    }
}

export async function checkGammaSubnetEnable(
    at: State,
    netuid: number,
    effectiveAccount: string,
    block: bigint
) {
    if (netuid === 0) throw new Error('Gamma settings cannot be changed on the root subnet.');
    const m = at.query.subtensorModule;
    const [owner, rawTempo, pending, lastEpoch, window, epochs, lastUpdate] = await Promise.all([
        m.subnetOwner(netuid),
        m.tempo(netuid),
        m.pendingEpochAt(netuid),
        m.lastEpochBlock(netuid),
        m.adminFreezeWindow(),
        m.ownerHyperparamRateLimit(),
        m.lastRateLimitedBlock({ OwnerHyperparamUpdate: [netuid, 'SubnetGammaEnabled'] }),
    ]);
    // A lease beneficiary executes with the lease coldkey as the effective
    // owner through its on-chain grant, checked independently of this rule.
    if (chainAddress.parse(owner.toJSON()) !== effectiveAccount) {
        throw new Error('Use the subnet owner account or an authorized proxy for it.');
    }
    const tempo = uint(rawTempo);
    if (
        tempo > BigInt(0) &&
        (uint(pending) > block || sub(uint(lastEpoch) + tempo, block) < uint(window))
    ) {
        throw new Error('Subnet admin changes are paused during the weights window.');
    }
    const last = uint(lastUpdate);
    if (last > BigInt(0) && sub(block, last) < tempo * uint(epochs)) {
        throw new Error('The subnet Gamma setting is still on cooldown.');
    }
}

export async function checkGammaServiceAuthority(
    at: State,
    netuid: number,
    hotkey: string,
    effectiveAccount: string,
    removing: boolean
) {
    const m = at.query.subtensorModule;
    if ((await readGammaHotkeyOwner(at, hotkey)) !== effectiveAccount) {
        throw new Error(
            'Use the account that owns this service hotkey or an authorized proxy for it.'
        );
    }
    if (removing) return;
    const [uid, subnetOwner, subnetOwnerHotkey, permits] = await Promise.all([
        m.uids(netuid, hotkey),
        m.subnetOwner(netuid),
        m.subnetOwnerHotkey(netuid),
        m.validatorPermit(netuid),
    ]);
    const index = z.number().int().nonnegative().nullable().parse(uid.toJSON());
    if (index === null) throw new Error('The service hotkey must be registered on this subnet.');
    const ownerHotkey =
        chainAddress.parse(subnetOwner.toJSON()) === effectiveAccount &&
        chainAddress.parse(subnetOwnerHotkey.toJSON()) === hotkey;
    if (!ownerHotkey && z.array(z.boolean()).parse(permits.toJSON())[index] !== true) {
        throw new Error('This hotkey needs a validator permit to publish a service.');
    }
}

export async function readGammaService(at: State, netuid: number, hotkey: string) {
    const service = optional(await at.query.subtensorModule.services(netuid, hotkey));
    if (service === null) return null;
    const row = record(service);
    return {
        spender: chainAddress.parse(codecText.parse(row.get('spender'))),
        urlHex: u8aToHex(codecBytes.parse(row.get('url'))),
    };
}
