import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';

import { DataError, toDataError } from '@/lib/data-error';
import {
    gammaAddressSchema,
    gammaHashSchema,
    gammaNetuidSchema,
    gammaU64Schema,
    normalizeGammaAddress,
    requireGammaU64,
} from '@/lib/gamma-amounts';
import { fetchWithTimeout } from '@/lib/request-timeout';

const heightSchema = z.number().int().nonnegative();
const capSchema = gammaU64Schema.nullable();
const mintSourceSchema = z.enum(['tao', 'stake']);

const snapshotSchema = z.object({
    genesis_hash: gammaHashSchema,
    network: z.string(),
    block_hash: gammaHashSchema,
    block_number: heightSchema,
});
const subnetSchema = z.object({
    netuid: gammaNetuidSchema,
    subnet_gamma_enabled: z.boolean(),
});
const serviceSchema = subnetSchema.extend({
    hotkey: gammaAddressSchema,
    spender: gammaAddressSchema,
    url: z.string().nullable(),
});
const depositSchema = z
    .object({
        netuid: gammaNetuidSchema,
        hotkey: gammaAddressSchema,
        coldkey: gammaAddressSchema,
        spender: gammaAddressSchema,
        balance: gammaU64Schema,
        daily_spend_cap: capSchema,
        spendable: gammaU64Schema,
    })
    .check(context => {
        if (context.issues.length > 0) return;
        const deposit = context.value;
        if (
            BigInt(deposit.spendable) > BigInt(deposit.balance) ||
            (deposit.daily_spend_cap !== null &&
                BigInt(deposit.spendable) > BigInt(deposit.daily_spend_cap))
        ) {
            context.issues.push({
                code: 'custom',
                input: deposit.spendable,
                path: ['spendable'],
                message: 'Spendable exceeds the balance or cap',
            });
        }
    });
const servicesSchema = z.object({
    snapshot: snapshotSchema,
    gamma_enabled: z.boolean(),
    subnets: z.array(subnetSchema),
    services: z.array(serviceSchema),
});
const depositsSchema = z.object({ snapshot: snapshotSchema, deposits: z.array(depositSchema) });
const slotSchema = z.object({ snapshot: snapshotSchema, deposit: depositSchema.nullable() });
const quoteSchema = z.object({
    snapshot: snapshotSchema,
    source: mintSourceSchema,
    netuid: gammaNetuidSchema,
    amount: gammaU64Schema,
    alpha_burned: gammaU64Schema,
    valuation_rao: gammaU64Schema,
    gamma_out: gammaU64Schema,
});
const eventBase = z.object({
    block: heightSchema,
    extrinsic_idx: heightSchema,
    event_idx: heightSchema,
    timestamp: z.iso.datetime(),
    netuid: gammaNetuidSchema,
    coldkey: gammaAddressSchema,
    hotkey: gammaAddressSchema,
});
const eventSchema = z.discriminatedUnion('event_name', [
    eventBase.extend({
        event_name: z.literal('GammaMinted'),
        spender: gammaAddressSchema,
        daily_spend_cap: capSchema,
        tao_rao: gammaU64Schema,
        alpha_burned: gammaU64Schema,
        valuation_rao: gammaU64Schema,
        gamma_amount: gammaU64Schema,
    }),
    eventBase.extend({
        event_name: z.literal('GammaMoved'),
        destination_hotkey: gammaAddressSchema,
        gamma_amount: gammaU64Schema,
    }),
    eventBase.extend({ event_name: z.literal('GammaDepositClosed') }),
    eventBase.extend({
        event_name: z.literal('GammaDepositSpenderSet'),
        spender: gammaAddressSchema,
    }),
    eventBase.extend({
        event_name: z.literal('GammaDepositDailySpendCapSet'),
        daily_spend_cap: capSchema,
    }),
    eventBase.extend({
        event_name: z.literal('GammaSpent'),
        spender: gammaAddressSchema,
        gamma_amount: gammaU64Schema,
        reference: gammaHashSchema,
    }),
    eventBase.extend({
        event_name: z.literal('GammaEmissionMinted'),
        source_netuid: gammaNetuidSchema,
        spender: gammaAddressSchema,
        alpha_sold: gammaU64Schema,
        tao_rao: gammaU64Schema,
        alpha_burned: gammaU64Schema,
        valuation_rao: gammaU64Schema,
        gamma_amount: gammaU64Schema,
    }),
]);
const historySchema = z.object({
    snapshot: snapshotSchema,
    coverage: z.object({ source: z.literal('indexed'), observed_through: heightSchema.nullable() }),
    events: z.array(eventSchema),
    next_cursor: z.string().nullable(),
});

export type GammaSnapshot = z.infer<typeof snapshotSchema>;
export type GammaService = z.infer<typeof serviceSchema>;
export type GammaDeposit = z.infer<typeof depositSchema>;
export type GammaQuote = z.infer<typeof quoteSchema>;
export type GammaHistoryEvent = z.infer<typeof eventSchema>;
export type GammaMintSource = z.infer<typeof mintSourceSchema>;
export type GammaReadAt = { genesisHash: string; blockHash?: string };

export const GAMMA_QUERY_KEY = 'gamma';
type Resource = 'services' | 'deposits' | 'deposit' | 'quote' | 'history';
const sources: Record<Resource, string> = {
    services: 'Gamma services',
    deposits: 'Gamma deposits',
    deposit: 'Gamma deposit',
    quote: 'Gamma quote',
    history: 'Gamma activity',
};

function gammaReadQuery<T extends { snapshot: GammaSnapshot }>(
    resource: Resource,
    at: GammaReadAt,
    schema: z.ZodType<T>,
    params: Record<string, string>,
    scope: readonly (string | null)[] = [],
    matches: (data: T) => boolean = () => true
) {
    const genesisHash = gammaHashSchema.parse(at.genesisHash).toLowerCase();
    const blockHash = at.blockHash && gammaHashSchema.parse(at.blockHash).toLowerCase();
    const query = new URLSearchParams({ genesis_hash: genesisHash, ...params });
    if (blockHash) query.set('block_hash', blockHash);
    const source = sources[resource];
    return queryOptions({
        queryKey: [GAMMA_QUERY_KEY, genesisHash, resource, blockHash ?? null, params, ...scope],
        queryFn: async () => {
            try {
                const response = await fetchWithTimeout(
                    `/api/v1/gamma/${resource}?${query}`,
                    { cache: 'no-store' },
                    { source }
                );
                if (!response.ok) {
                    throw new DataError(`Request failed (${response.status})`, {
                        kind: 'http',
                        source,
                        status: response.status,
                    });
                }
                const data = schema.parse(await response.json());
                if (
                    data.snapshot.genesis_hash.toLowerCase() !== genesisHash ||
                    (blockHash && data.snapshot.block_hash.toLowerCase() !== blockHash) ||
                    !matches(data)
                ) {
                    throw new Error('Gamma response does not match the requested state.');
                }
                return data;
            } catch (error) {
                throw toDataError(error, source);
            }
        },
    });
}

export function gammaServicesQuery(at: GammaReadAt) {
    return gammaReadQuery('services', at, servicesSchema, {});
}

export function gammaDepositsQuery(at: GammaReadAt, owner: string) {
    const coldkey = normalizeGammaAddress(owner);
    return gammaReadQuery('deposits', at, depositsSchema, { coldkey }, [], data =>
        data.deposits.every(deposit => deposit.coldkey === coldkey)
    );
}

export function gammaDepositQuery(at: GammaReadAt, netuid: number, address: string) {
    const hotkey = normalizeGammaAddress(address);
    return gammaReadQuery(
        'deposit',
        at,
        slotSchema,
        { netuid: gammaNetuidSchema.parse(netuid).toString(), hotkey },
        [],
        data => !data.deposit || (data.deposit.netuid === netuid && data.deposit.hotkey === hotkey)
    );
}

export function gammaQuoteQuery(
    at: GammaReadAt,
    input: {
        account: string;
        netuid: number;
        depositHotkey: string;
        source: GammaMintSource;
        sourceStakeHotkey?: string;
        amount: bigint;
    }
) {
    const amount = requireGammaU64(input.amount, BigInt(1)).toString();
    return gammaReadQuery(
        'quote',
        at,
        quoteSchema,
        {
            netuid: gammaNetuidSchema.parse(input.netuid).toString(),
            source: input.source,
            amount,
        },
        [
            normalizeGammaAddress(input.account),
            normalizeGammaAddress(input.depositHotkey),
            input.sourceStakeHotkey ? normalizeGammaAddress(input.sourceStakeHotkey) : null,
        ],
        data =>
            data.source === input.source && data.netuid === input.netuid && data.amount === amount
    );
}

export function gammaHistoryQuery(
    at: GammaReadAt,
    input: { owner: string; netuid?: number; hotkey?: string; limit?: number; cursor?: string }
) {
    const coldkey = normalizeGammaAddress(input.owner);
    const params: Record<string, string> = { coldkey };
    if (input.netuid !== undefined)
        params.netuid = gammaNetuidSchema.parse(input.netuid).toString();
    const hotkey = input.hotkey && normalizeGammaAddress(input.hotkey);
    if (hotkey) params.hotkey = hotkey;
    if (input.limit !== undefined)
        params.limit = z.number().int().min(1).max(200).parse(input.limit).toString();
    if (input.cursor) {
        if (!at.blockHash) throw new Error('Continuing Gamma activity requires its snapshot.');
        params.cursor = input.cursor;
    }
    return gammaReadQuery('history', at, historySchema, params, [], data =>
        data.events.every(
            event =>
                event.coldkey === coldkey &&
                (input.netuid === undefined || event.netuid === input.netuid) &&
                (!hotkey ||
                    event.hotkey === hotkey ||
                    (event.event_name === 'GammaMoved' && event.destination_hotkey === hotkey))
        )
    );
}
