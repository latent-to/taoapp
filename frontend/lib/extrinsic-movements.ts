// These fields are the decoded event payloads returned by /block/{block}/{index}/events
// (api/db_types.py), not the requested amounts in the extrinsic's call arguments.
import type { Extrinsic } from '@/types';

type ExtrinsicEvent = Record<string, unknown>;

export interface ExtrinsicHotkey {
    address: string;
    label: string;
    name?: string;
}

export function formatExtrinsicAddress(address: string, identity?: string): string {
    const shortened =
        address.length > 18 ? `${address.slice(0, 6)}...${address.slice(-6)}` : address;
    const name = identity?.trim();
    return name
        ? `${name.length > 24 ? `${name.slice(0, 21)}...` : name} (${shortened})`
        : shortened;
}

export function formatExtrinsicHotkey(hotkey: ExtrinsicHotkey): string {
    return formatExtrinsicAddress(hotkey.address, hotkey.name);
}

function stakingHotkeys(origin: unknown, destination?: unknown): ExtrinsicHotkey[] {
    const from = text(origin);
    const to = text(destination);
    if (from && to && from !== to)
        return [
            { address: from, label: 'Origin hotkey' },
            { address: to, label: 'Destination hotkey' },
        ];
    return from || to ? [{ address: (from || to)!, label: 'Hotkey' }] : [];
}

export interface ExtrinsicMovement {
    label: string;
    amount?: string;
    from?: string;
    to?: string;
    destination?: string;
    destinationLabel?: string;
    destinationName?: string;
    route?: string;
    executionPrice?: string;
    hotkeys?: ExtrinsicHotkey[];
    amountUsd?: string;
    fromUsd?: string;
    toUsd?: string;
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value ? value : undefined;
}

function subnet(value: unknown): number | undefined {
    if (typeof value !== 'number' && typeof value !== 'string') return undefined;
    if (!/^\d+$/.test(String(value))) return undefined;
    const netuid = Number(value);
    return Number.isSafeInteger(netuid) ? netuid : undefined;
}

export function formatExtrinsicAmount(value: unknown, unit: string): string | undefined {
    if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'bigint')
        return undefined;
    if (!/^\d+$/.test(String(value))) return undefined;
    // Keep all nine decimals for string-encoded u64 values. JSON numbers beyond
    // MAX_SAFE_INTEGER have already lost precision, so explicitly mark them approximate.
    const approximate = typeof value === 'number' && !Number.isSafeInteger(value);
    const raw = BigInt(value);
    const scale = BigInt(1_000_000_000);
    const whole = (raw / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const fraction = (raw % scale).toString().padStart(9, '0').replace(/0+$/, '');
    return `${approximate ? '≈ ' : ''}${whole}${fraction ? `.${fraction}` : ''} ${unit}`;
}

const amount = formatExtrinsicAmount;

function stakeValue(event: ExtrinsicEvent): unknown {
    return event.alpha ?? (subnet(event.netuid) === 0 ? (event.tao ?? event.amount) : undefined);
}

function token(netuid: number): string {
    return netuid === 0 ? 'TAO' : `SN${netuid}`;
}

function stakeAmount(event: ExtrinsicEvent): string | undefined {
    const netuid = subnet(event.netuid);
    if (netuid === undefined) return undefined;
    // Pre-dTAO root events have no alpha field; root stake is denominated in TAO.
    const value = stakeValue(event);
    return amount(value, netuid === 0 ? 'TAO (Root)' : `SN${netuid}`);
}

function price(numerator: unknown, denominator: unknown, unit: string): string | undefined {
    const parse = (value: unknown) => {
        if (!['number', 'string', 'bigint'].includes(typeof value) || !/^\d+$/.test(String(value)))
            return undefined;
        return BigInt(value as string | number | bigint);
    };
    const top = parse(numerator);
    const bottom = parse(denominator);
    if (top === undefined || bottom === undefined || bottom === BigInt(0)) return undefined;
    // Round the ratio to four decimals without converting u64 values to floats.
    const scale = BigInt(10_000);
    const rounded = (top * scale * BigInt(2) + bottom) / (bottom * BigInt(2));
    const approximate = [numerator, denominator].some(
        value => typeof value === 'number' && !Number.isSafeInteger(value)
    );
    return `${approximate ? '≈ ' : ''}${rounded / scale}.${(rounded % scale).toString().padStart(4, '0')} ${unit}`;
}

export function getExtrinsicPriceLimit(
    extrinsic: Pick<Extrinsic, 'call_module' | 'call_function' | 'call_args'>
): string | undefined {
    if (extrinsic.call_module !== 'SubtensorModule') return undefined;
    const arg = (name: string) => extrinsic.call_args.find(arg => arg.name === name)?.value;
    const limit = arg('limit_price');
    if (limit === undefined) return undefined;
    if (
        ['add_stake_limit', 'remove_stake_limit', 'remove_stake_full_limit'].includes(
            extrinsic.call_function
        )
    ) {
        const netuid = subnet(arg('netuid'));
        return netuid === undefined
            ? undefined
            : price(limit, 1_000_000_000, `TAO/${token(netuid)}`);
    }
    if (
        ['swap_stake_limit', 'move_stake_limit', 'transfer_stake_limit'].includes(
            extrinsic.call_function
        )
    ) {
        const origin = subnet(arg('origin_netuid'));
        const destination = subnet(arg('destination_netuid'));
        return origin === undefined || destination === undefined
            ? undefined
            : price(limit, 1_000_000_000, `${token(destination)}/${token(origin)}`);
    }
}

function isStakeTransfer(event: ExtrinsicEvent) {
    return ['StakeTransferred', 'StakeMoved', 'StakeSwapped'].includes(String(event.event_name));
}

function isCallBoundary(event: ExtrinsicEvent) {
    return [
        'ItemCompleted',
        'ItemFailed',
        'ProxyExecuted',
        'BatchCompleted',
        'BatchInterrupted',
    ].includes(String(event.event_name));
}

function exactAmount(value: unknown): bigint | undefined {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) return undefined;
    if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+$/.test(String(value)))
        return undefined;
    return BigInt(value);
}

// Newer runtimes fund subnet pools using Balances.Transfer, then return any
// unfilled TAO before StakeAdded. Collapse those internal transfers into the
// staking movement and use the net debit when the complete funding leg is present.
function getStakingTao(events: ExtrinsicEvent[], consumed: Set<number>) {
    const netTao = new Map<number, bigint>();
    let start = 0;
    events.forEach((event, index) => {
        const added = event.event_name === 'StakeAdded';
        const removed = event.event_name === 'StakeRemoved';
        if (added || removed) {
            const raw = exactAmount(added ? event.tao : event.amount);
            // Cross-coldkey transfers can credit the intermediate TAO straight to
            // the recipient before restaking it, rather than crediting the signer.
            const nextTransfer = removed
                ? events.slice(index + 1).find(e => isStakeTransfer(e) || isCallBoundary(e))
                : undefined;
            const beneficiary =
                nextTransfer?.event_name === 'StakeTransferred' &&
                nextTransfer.coldkey === event.coldkey &&
                nextTransfer.hotkey === event.hotkey &&
                subnet(nextTransfer.origin_netuid) === subnet(event.netuid)
                    ? nextTransfer.destination_coldkey
                    : undefined;
            const candidates: number[] = [];
            for (let i = start; i < index; i++) {
                const transfer = events[i];
                if (
                    raw !== undefined &&
                    transfer.event_name === 'Transfer' &&
                    text(event.coldkey) &&
                    (added
                        ? transfer.from_ === event.coldkey
                        : transfer.to_ === event.coldkey ||
                          (text(beneficiary) && transfer.to_ === beneficiary)) &&
                    exactAmount(transfer.amount) === raw
                )
                    candidates.push(i);
            }
            if (candidates.length === 1) {
                const fundingIndex = candidates[0];
                const funding = events[fundingIndex];
                const pool = text(added ? funding.to_ : funding.from_);
                if (pool && pool !== event.coldkey) {
                    let refund = BigInt(0);
                    let complete = true;
                    for (let i = fundingIndex; i < index; i++) {
                        const transfer = events[i];
                        if (transfer.event_name !== 'Transfer') continue;
                        if (transfer.from_ === pool || transfer.to_ === pool) consumed.add(i);
                        if (added && transfer.from_ === pool && transfer.to_ === event.coldkey) {
                            const returned = exactAmount(transfer.amount);
                            if (returned === undefined) complete = false;
                            else refund += returned;
                        }
                    }
                    if (complete && raw !== undefined && refund <= raw)
                        netTao.set(index, raw - refund);
                }
            }
            start = index + 1;
        } else if (isStakeTransfer(event) || isCallBoundary(event)) {
            start = index + 1;
        }
    });
    return netTao;
}

export function getExtrinsicMovements(events: ExtrinsicEvent[]): ExtrinsicMovement[] {
    const movements = new Map<number, ExtrinsicMovement>();
    const consumed = new Set<number>();
    const netTao = getStakingTao(events, consumed);
    let previousTransfer = -1;

    // A stake transfer emits its remove/add legs before the final transfer event.
    // Match both accounts and subnets, and never reuse legs from a previous transfer
    // in a batch. This also prevents presenting internal legs as separate swaps.
    events.forEach((event, index) => {
        if (!isStakeTransfer(event)) return;
        const moved = event.event_name === 'StakeMoved';
        const transferred = event.event_name === 'StakeTransferred';
        const origin = subnet(event.origin_netuid);
        const destination = subnet(event.destination_netuid);
        const originHotkey = moved ? event.origin_hotkey : event.hotkey;
        const destinationHotkey = moved ? event.destination_hotkey : event.hotkey;
        const destinationColdkey = transferred ? event.destination_coldkey : event.coldkey;
        const findLeg = (name: string, coldkey: unknown, hotkey: unknown, netuid?: number) => {
            if (!text(coldkey) || !text(hotkey) || netuid === undefined) return undefined;
            for (let i = index - 1; i > previousTransfer; i--) {
                const leg = events[i];
                if (isCallBoundary(leg)) break;
                if (
                    !consumed.has(i) &&
                    leg.event_name === name &&
                    leg.coldkey === coldkey &&
                    leg.hotkey === hotkey &&
                    subnet(leg.netuid) === netuid
                ) {
                    consumed.add(i);
                    return leg;
                }
            }
        };
        const removed = findLeg('StakeRemoved', event.coldkey, originHotkey, origin);
        const added = findLeg('StakeAdded', destinationColdkey, destinationHotkey, destination);
        previousTransfer = index;
        const from = removed ? stakeAmount(removed) : undefined;
        const to = added ? stakeAmount(added) : undefined;
        movements.set(index, {
            label: moved ? 'Move stake' : transferred ? 'Transfer stake' : 'Swap stake',
            from,
            to,
            // tao_moved is a TAO equivalent, even for a same-subnet alpha transfer.
            // Without the legs, do not invent an alpha amount from it.
            amount: !from && !to ? amount(event.tao_moved, 'TAO equivalent') : undefined,
            destination: moved ? undefined : text(destinationColdkey),
            destinationLabel: moved ? undefined : 'Destination',
            hotkeys: stakingHotkeys(originHotkey, destinationHotkey),
            route:
                origin !== undefined && destination !== undefined
                    ? `SN${origin} → SN${destination}`
                    : undefined,
            executionPrice:
                removed &&
                added &&
                origin !== undefined &&
                destination !== undefined &&
                origin !== destination
                    ? price(
                          stakeValue(added),
                          stakeValue(removed),
                          `${token(destination)}/${token(origin)}`
                      )
                    : undefined,
        });
    });

    events.forEach((event, index) => {
        if (consumed.has(index) || isStakeTransfer(event)) return;
        if (event.event_name === 'Transfer') {
            const transferred = amount(event.amount, 'TAO');
            if (!transferred) return;
            movements.set(index, {
                label: 'Transfer',
                amount: transferred,
                destination: text(event.to_),
                destinationLabel: 'Destination',
            });
        } else if (event.event_name === 'StakeAdded' || event.event_name === 'StakeRemoved') {
            const added = event.event_name === 'StakeAdded';
            const taoValue = netTao.get(index) ?? (added ? event.tao : event.amount);
            const tao = amount(taoValue, 'TAO');
            const alpha = stakeAmount(event);
            const netuid = subnet(event.netuid);
            if (!tao && !alpha) return;
            movements.set(index, {
                label: added ? 'Add stake' : 'Remove stake',
                from: added ? tao : alpha,
                to: added ? alpha : tao,
                destination: text(event.coldkey),
                destinationLabel: 'Coldkey',
                hotkeys: stakingHotkeys(event.hotkey),
                executionPrice:
                    netuid === undefined
                        ? undefined
                        : price(taoValue, stakeValue(event), `TAO/${token(netuid)}`),
            });
        }
    });

    return Array.from(movements)
        .sort(([a], [b]) => a - b)
        .map(([, movement]) => movement);
}

export function describeMovement(movement: ExtrinsicMovement): string {
    const value =
        movement.amount ||
        `${movement.from || 'Unknown amount'} → ${movement.to || 'Unknown amount'}`;
    return [
        `${movement.label}: ${value}`,
        movement.route,
        movement.executionPrice ? `Execution price: ${movement.executionPrice}` : undefined,
        movement.destination
            ? `${movement.destinationLabel}: ${formatExtrinsicAddress(movement.destination, movement.destinationName)}`
            : undefined,
        ...(movement.hotkeys || []).map(
            hotkey => `${hotkey.label}: ${formatExtrinsicHotkey(hotkey)}`
        ),
    ]
        .filter(Boolean)
        .join(' · ');
}
