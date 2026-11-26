import type { Metadata } from 'next';
import { cacheLife } from 'next/cache';
import { extrinsicErrorLabel, getExtrinsicError, type ExtrinsicError } from './extrinsic-errors';
import { runtimeErrorsToLookup, subtensorErrorsArrayToLookup } from './subtensor-extrinsic-errors';
import { getExtrinsicCallParameters, type ExtrinsicCallParameter } from './extrinsic-call-params';
import { getExtrinsicUsdRates, parseDisplayAmount, formatUsd } from './extrinsic-fiat';
import {
    describeMovement,
    formatExtrinsicAddress,
    getExtrinsicMovements,
    getExtrinsicPriceLimit,
    type ExtrinsicMovement,
} from './extrinsic-movements';
import {
    fetchAddressLabelsServer,
    fetchEventsForBlock,
    fetchExtrinsicByHash,
    fetchExtrinsicForBlock,
    fetchValidatorIdentities,
    fetchSubtensorErrors,
    fetchRuntimeErrors,
} from '@/lib/tao-api-service';
import { SS58_ADDRESS_PATTERN } from '@/lib/address-labels';
import { SITE_NAME } from '@/lib/site-metadata';

export function parseExtrinsicIdentifier(identifier: string) {
    const match = identifier.match(/^(\d+)-(\d+)$/);
    if (!match) return null;
    const blockNumber = Number(match[1]);
    const extrinsicIndex = Number(match[2]);
    if (!Number.isSafeInteger(blockNumber) || !Number.isSafeInteger(extrinsicIndex)) return null;
    return { blockNumber, extrinsicIndex };
}

export function parseExtrinsicHash(identifier: string): `0x${string}` | null {
    const match = identifier.match(/^(?:0x)?([0-9a-fA-F]+)$/);
    return match ? `0x${match[1]}` : null;
}

function formatTimestamp(timestamp: string): string | undefined {
    if (!timestamp) return undefined;
    // The API also returns timezone-less ClickHouse timestamps, which are UTC.
    const value = timestamp.trim().replace(' ', 'T');
    const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
    return Number.isNaN(date.getTime())
        ? undefined
        : `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

export interface ExtrinsicPreview {
    title: string;
    description: string;
    call?: string;
    block?: string;
    signer?: string;
    signerName?: string;
    hash?: string;
    status?: 'Success' | 'Failed';
    movements?: ExtrinsicMovement[];
    priceLimit?: string;
    error?: ExtrinsicError;
    timestamp?: string;
    parameters?: ExtrinsicCallParameter[];
    priceLimitUsd?: string;
}

// The movements and parameters the image and description show, and therefore the only ones
// worth resolving identities and USD rates for; later movements keep bare addresses and no USD.
const SHOWN_MOVEMENTS = 2;
const SHOWN_PARAMETERS = 6;
// Platforms truncate descriptions around 200 characters, so the description leads with the
// outcome and amounts and shows only the first few call parameters (the image shows them all).
const DESCRIBED_PARAMETERS = 3;

export async function getExtrinsicPreview(
    kind: 'extrinsics' | 'tx',
    identifier: string
): Promise<ExtrinsicPreview> {
    const position = kind === 'extrinsics' ? parseExtrinsicIdentifier(identifier) : null;
    const hash = kind === 'tx' ? parseExtrinsicHash(identifier) : null;
    if (!position && !hash) {
        return { title: 'Transaction Not Found', description: 'Explore Bittensor on TAO.app.' };
    }
    // One cache entry per extrinsic, however the link spelled it (leading zeros, hash case).
    return loadExtrinsicPreview(
        kind,
        position ? `${position.blockNumber}-${position.extrinsicIndex}` : hash!.toLowerCase()
    );
}

async function loadExtrinsicPreview(
    kind: 'extrinsics' | 'tx',
    identifier: string
): Promise<ExtrinsicPreview> {
    'use cache';
    // generateMetadata runs on every page view and the Open Graph image repeats the same
    // pipeline (identities, prices, OHLC), so the finished preview of an immutable extrinsic
    // is kept for a day. Incomplete results (not indexed yet, events unavailable) are kept
    // only long enough to absorb the page's own ~12 s retry while a tip block is indexed.
    cacheLife({ revalidate: 3600, expire: 86400 });
    const pending = () => cacheLife({ revalidate: 15, expire: 60 });

    const position = kind === 'extrinsics' ? parseExtrinsicIdentifier(identifier) : null;
    const hash = kind === 'tx' ? (identifier as `0x${string}`) : null;
    const title = position
        ? `Extrinsic ${position.blockNumber}-${position.extrinsicIndex}`
        : `Transaction ${hash!.slice(0, 10)}...`;
    const fallback = {
        title,
        description: `View details for ${title.toLowerCase()} on Bittensor.`,
    };

    try {
        const extrinsic = position
            ? await fetchExtrinsicForBlock(position.blockNumber, position.extrinsicIndex)
            : await fetchExtrinsicByHash(hash!);
        if (!extrinsic) {
            pending();
            return fallback;
        }

        // An unavailable events endpoint must not hide the transaction's other details.
        const events = await fetchEventsForBlock(
            extrinsic.block_number,
            extrinsic.extrinsic_index
        ).catch(() => null);
        if (!events) pending();
        const outcome = events ?? [];
        const status = outcome.some(event => event.event_name === 'ExtrinsicFailed')
            ? 'Failed'
            : outcome.some(event => event.event_name === 'ExtrinsicSuccess')
              ? 'Success'
              : undefined;
        const call = `${extrinsic.call_module}.${extrinsic.call_function}`;
        const timestamp = formatTimestamp(extrinsic.timestamp);
        // The block's own runtime names any pallet's error; the curated list
        // only refines SubtensorModule descriptions
        const [errorRows, runtime] = outcome.some(event =>
            ['ExtrinsicFailed', 'BatchInterrupted', 'ItemFailed'].includes(String(event.event_name))
        )
            ? await Promise.all([
                  fetchSubtensorErrors().catch(() => []),
                  fetchRuntimeErrors(extrinsic.block_number).catch(() => null),
              ])
            : [[], null];
        const error = getExtrinsicError(
            outcome,
            subtensorErrorsArrayToLookup(errorRows),
            runtime ? runtimeErrorsToLookup(runtime.errors) : undefined
        );
        const block = `${extrinsic.block_number}-${extrinsic.extrinsic_index}`;
        const signer = extrinsic.address || 'Unsigned';
        const movements = getExtrinsicMovements(outcome);
        const callParameters = getExtrinsicCallParameters(extrinsic);
        const parameters = error ? callParameters : [];
        const limitParameter = callParameters.find(parameter => parameter.label === 'price limit');
        const shownMovements = movements.slice(0, SHOWN_MOVEMENTS);
        const shownParameters = parameters.slice(0, SHOWN_PARAMETERS);
        const money = [
            ...shownMovements.flatMap(m => [m.amount, m.from, m.to].map(parseDisplayAmount)),
            ...shownParameters.map(p => p.fiat),
            limitParameter?.fiat,
        ].filter(p => p !== undefined);
        // Account labels (curated exchanges, subnet owners, on-chain coldkey and validator
        // identities) name every shown address in one lookup; validator identities remain the
        // fallback for hotkeys the label service does not know.
        const labelled = Array.from(
            new Set([
                extrinsic.address,
                ...shownMovements.map(m => m.destination),
                ...shownMovements.flatMap(m => (m.hotkeys || []).map(hotkey => hotkey.address)),
                ...shownParameters.map(p => p.address),
            ])
        ).filter((address): address is string => !!address && SS58_ADDRESS_PATTERN.test(address));
        const [identities, labels, usdRates] = await Promise.all([
            movements.some(movement => movement.hotkeys?.length) || parameters.some(p => p.hotkey)
                ? fetchValidatorIdentities().catch(() => [])
                : Promise.resolve([]),
            labelled.length
                ? fetchAddressLabelsServer(labelled).catch(() => [])
                : Promise.resolve([]),
            getExtrinsicUsdRates(
                timestamp,
                money.map(p => p.token)
            ).catch(() => new Map<string, number>()),
        ]);
        const labelNames = new Map(
            labels.map(label => [label.address, label.label?.trim() || undefined])
        );
        const signerName = labelNames.get(extrinsic.address);
        const names = new Map(identities.map(identity => [identity.hotkey, identity.name]));
        const hotkeyName = (hotkey: string) => labelNames.get(hotkey) ?? names.get(hotkey);
        for (const parameter of parameters) {
            if (parameter.address)
                parameter.value = formatExtrinsicAddress(
                    parameter.address,
                    parameter.hotkey
                        ? hotkeyName(parameter.address)
                        : labelNames.get(parameter.address)
                );
            if (parameter.fiat)
                parameter.usd = formatUsd(
                    parameter.fiat.quantity,
                    usdRates.get(parameter.fiat.token),
                    parameter.fiat.perToken
                );
        }
        const priceLimitUsd = limitParameter?.fiat
            ? formatUsd(
                  limitParameter.fiat.quantity,
                  usdRates.get(limitParameter.fiat.token),
                  limitParameter.fiat.perToken
              )
            : undefined;
        const usd = (value?: string) => {
            const parsed = parseDisplayAmount(value);
            return parsed ? formatUsd(parsed.quantity, usdRates.get(parsed.token)) : undefined;
        };
        for (const movement of movements) {
            movement.amountUsd = usd(movement.amount);
            movement.fromUsd = usd(movement.from);
            movement.toUsd = usd(movement.to);
            movement.destinationName = movement.destination
                ? labelNames.get(movement.destination)
                : undefined;
            for (const hotkey of movement.hotkeys || [])
                hotkey.name = hotkeyName(hotkey.address)?.trim() || undefined;
        }
        const priceLimit = getExtrinsicPriceLimit(extrinsic);
        const describedParameters = parameters.slice(0, DESCRIBED_PARAMETERS);
        const description = [
            call,
            status,
            error
                ? `${error.source === 'ExtrinsicFailed' ? 'Error' : 'Batch error'}: ${extrinsicErrorLabel(error)}${error.description ? ` - ${error.description}` : ''}`
                : undefined,
            ...shownMovements.map(describeMovement),
            movements.length > SHOWN_MOVEMENTS
                ? `+${movements.length - SHOWN_MOVEMENTS} more movements`
                : undefined,
            priceLimit ? `Price limit: ${priceLimit}` : undefined,
            describedParameters.length
                ? `Call parameters: ${describedParameters.map(p => `${p.label}: ${p.value}`).join(', ')}${parameters.length > DESCRIBED_PARAMETERS ? ', ...' : ''}`
                : undefined,
            timestamp,
            `Block ${extrinsic.block_number}, extrinsic ${extrinsic.extrinsic_index}`,
            extrinsic.address
                ? `Signer ${formatExtrinsicAddress(extrinsic.address, signerName)}`
                : 'Unsigned transaction',
        ]
            .filter(Boolean)
            .join(' · ');

        return {
            title: `${call} | Extrinsic ${block}`,
            description,
            call,
            block,
            signer,
            signerName,
            hash: extrinsic.extrinsic_hash,
            status,
            movements,
            priceLimit,
            error,
            timestamp,
            parameters,
            priceLimitUsd,
        };
    } catch {
        // Metadata and image generation should not make an otherwise usable page fail.
        pending();
        return fallback;
    }
}

export async function getExtrinsicMetadata(
    kind: 'extrinsics' | 'tx',
    identifier: string
): Promise<Metadata> {
    const { title, description } = await getExtrinsicPreview(kind, identifier);
    const position = kind === 'extrinsics' ? parseExtrinsicIdentifier(identifier) : null;
    // Relative: the root layout's metadataBase resolves it. The Open Graph and Twitter images
    // come from the route's opengraph-image.tsx, which takes precedence over metadata here.
    const url = position
        ? `/blocks/${position.blockNumber}/extrinsics/${position.extrinsicIndex}`
        : `/${kind}/${encodeURIComponent(identifier)}`;

    return {
        title,
        description,
        alternates: { canonical: url },
        openGraph: { title, description, url, type: 'website', siteName: SITE_NAME },
        twitter: { card: 'summary_large_image', title, description },
    };
}
