/**
 * Parse dispatch errors from System events (extrinsic views).
 *
 * SubtensorModule errors get their curated, user-facing descriptions from the
 * API registry (error code -> { error, description }). Every other pallet is
 * named and described from the chain metadata via `decodeErrorsWithRegistry`.
 */

import type { Registry } from '@polkadot/types/types';
import type { RuntimeErrorEntry, SubtensorErrorEntry } from '@/types';

type Event = Record<string, unknown>;

export type SubtensorErrorsLookup = Record<string, { error: string; description: string }>;

/** Pallet index of SubtensorModule — the one pallet the curated registry covers */
export const SUBTENSOR_PALLET_INDEX = 7;

export function subtensorErrorsArrayToLookup(rows: SubtensorErrorEntry[]): SubtensorErrorsLookup {
    const out: SubtensorErrorsLookup = {};
    for (const r of rows) {
        out[String(r.index)] = { error: r.error, description: r.description };
    }
    return out;
}

export interface ParsedError {
    /** Index of the pallet that raised a Module error; null for runtime-level errors */
    palletIndex: number | null;
    /** Pallet name once known: SubtensorModule by index, others from the chain metadata */
    pallet: string | null;
    /** Error variant index within the pallet; null for runtime-level errors */
    errorCode: number | null;
    errorInfo: { error: string; description: string } | null;
    rawError: string;
    eventName: string;
}

// Dispatch errors raised by the runtime itself rather than a pallet
// (sp_runtime::DispatchError), named as the indexer serialises them
const RUNTIME_ERROR_DESCRIPTIONS: Record<string, string> = {
    BadOrigin: 'The signing account is not allowed to make this call.',
    CannotLookup: 'An account named in the call could not be looked up.',
    Exhausted: 'The call ran out of resources (weight or storage).',
    'Token.FundsUnavailable': 'The account does not have enough funds for this call.',
    'Token.BelowMinimum': 'The call would leave an account below the existential deposit.',
    'Arithmetic.Underflow': 'An arithmetic underflow occurred.',
    'Arithmetic.Overflow': 'An arithmetic overflow occurred.',
    'Arithmetic.DivisionByZero': 'A division by zero occurred.',
};

/** Module error bytes (`0x03000000`, a byte array, or a plain number) as a little-endian u32 */
export function parseErrorHex(value: unknown): number | null {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
    const bytes =
        typeof value === 'string' && /^0x[0-9a-f]{8}$/i.test(value)
            ? value
                  .slice(2)
                  .match(/../g)!
                  .map(byte => parseInt(byte, 16))
            : value;
    if (
        Array.isArray(bytes) &&
        bytes.length === 4 &&
        bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    )
        return bytes.reduce((code, byte, index) => code + byte * 256 ** index, 0);
    return null;
}

function object(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

/** A JSON-serialised event field as an object, or undefined when absent or not an object */
function jsonField(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'string' ? object(JSON.parse(value)) : undefined;
}

/** The DispatchError payload of a failure event, or undefined when the event has none */
function dispatchErrorOf(event: Event): unknown {
    switch (event.event_name) {
        case 'ExtrinsicFailed':
            return jsonField(event.item)?.dispatch_error;
        case 'ItemFailed':
            return jsonField(event.item)?.error;
        case 'BatchInterrupted':
            return jsonField(event.data)?.error;
        default:
            return undefined;
    }
}

export function parseSubtensorError(
    event: Event,
    subtensorErrors: SubtensorErrorsLookup
): ParsedError | null {
    const eventName = String(event.event_name);
    let dispatch: unknown;
    try {
        dispatch = dispatchErrorOf(event);
    } catch (error) {
        console.error(`Failed to parse ${eventName} error:`, error);
        return null;
    }
    if (dispatch === undefined || dispatch === null) return null;

    const moduleError = object(object(dispatch)?.Module);
    if (moduleError) {
        const palletIndex = Number(moduleError.index);
        const errorCode = parseErrorHex(moduleError.error);
        if (!Number.isInteger(palletIndex) || errorCode === null) return null;
        const curated = palletIndex === SUBTENSOR_PALLET_INDEX;
        return {
            palletIndex,
            pallet: curated ? 'SubtensorModule' : null,
            errorCode,
            errorInfo: curated ? (subtensorErrors[String(errorCode)] ?? null) : null,
            rawError: String(moduleError.error),
            eventName,
        };
    }

    // Runtime-level errors arrive as "BadOrigin" or { Token: "FundsUnavailable" }
    const [variant, detail] =
        typeof dispatch === 'string' ? [dispatch] : Object.entries(dispatch)[0] || [];
    if (!variant) return null;
    const name = typeof detail === 'string' ? `${variant}.${detail}` : variant;
    return {
        palletIndex: null,
        pallet: null,
        errorCode: null,
        errorInfo: { error: name, description: RUNTIME_ERROR_DESCRIPTIONS[name] ?? '' },
        rawError: typeof dispatch === 'string' ? dispatch : JSON.stringify(dispatch),
        eventName,
    };
}

export function extractErrorsFromEvents(
    events: Event[],
    subtensorErrors: SubtensorErrorsLookup
): ParsedError[] {
    const errors: ParsedError[] = [];

    for (const event of events) {
        const error = parseSubtensorError(event, subtensorErrors);
        if (error) {
            errors.push(error);
        }
    }

    return errors;
}

/** `${pallet index}:${variant index}` -> the variant, for one runtime (GET /chain/runtime-errors) */
export type RuntimeErrorsLookup = Record<
    string,
    { pallet: string; error: string; description: string }
>;

export function runtimeErrorsToLookup(rows: RuntimeErrorEntry[]): RuntimeErrorsLookup {
    const out: RuntimeErrorsLookup = {};
    for (const row of rows) {
        out[`${row.pallet_index}:${row.error_index}`] = {
            pallet: row.pallet,
            error: row.error,
            description: row.description,
        };
    }
    return out;
}

/**
 * A Module error named from runtime metadata. The curated SubtensorModule
 * text replaces the on-chain docs when it describes the same variant (a
 * name match guards against the registry and the block's runtime disagreeing).
 */
function named(
    error: ParsedError,
    pallet: string,
    name: string,
    docs: string,
    subtensorErrors?: SubtensorErrorsLookup
): ParsedError {
    const curated =
        pallet === 'SubtensorModule' ? subtensorErrors?.[String(error.errorCode)] : undefined;
    return {
        ...error,
        pallet,
        errorInfo: {
            error: name,
            description: curated?.error === name ? curated.description : docs,
        },
    };
}

/**
 * Name Module errors from the runtime that executed their block (the API's
 * per-runtime table). Authoritative: it replaces the by-index curated guess.
 */
export function decodeErrorsWithLookup(
    errors: ParsedError[],
    lookup: RuntimeErrorsLookup,
    subtensorErrors?: SubtensorErrorsLookup
): ParsedError[] {
    return errors.map(error => {
        if (error.palletIndex === null || error.errorCode === null) return error;
        // The variant index is the low byte of the four error bytes
        const row = lookup[`${error.palletIndex}:${error.errorCode & 0xff}`];
        return row ? named(error, row.pallet, row.error, row.description, subtensorErrors) : error;
    });
}

/**
 * Name Module errors still unresolved from the connected chain's current
 * metadata — the fallback for live previews and when the API has no runtime
 * for the block. Errors the current runtime no longer defines are returned
 * unchanged.
 */
export function decodeErrorsWithRegistry(
    errors: ParsedError[],
    registry: Registry,
    subtensorErrors?: SubtensorErrorsLookup
): ParsedError[] {
    return errors.map(error => {
        if (error.palletIndex === null || error.errorCode === null) return error;
        if (error.pallet !== null && error.errorInfo !== null) return error;
        try {
            // findMetaError reads [pallet index, variant index]
            const meta = registry.findMetaError(
                new Uint8Array([error.palletIndex, error.errorCode & 0xff])
            );
            const palletIndex = error.palletIndex;
            const pallet =
                registry.metadata.pallets
                    .find(p => p.index.toNumber() === palletIndex)
                    ?.name.toString() ?? meta.section;
            return named(error, pallet, meta.name, meta.docs.join(' ').trim(), subtensorErrors);
        } catch {
            return error;
        }
    });
}
