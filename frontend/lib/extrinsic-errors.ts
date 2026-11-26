import {
    decodeErrorsWithLookup,
    extractErrorsFromEvents,
    type ParsedError,
    type RuntimeErrorsLookup,
    type SubtensorErrorsLookup,
} from './subtensor-extrinsic-errors';

export interface ExtrinsicError {
    name: string;
    /** The pallet that raised a Module error, once named */
    pallet?: string;
    description?: string;
    source: 'ExtrinsicFailed' | 'BatchInterrupted' | 'ItemFailed';
}

const SOURCES = ['ExtrinsicFailed', 'BatchInterrupted', 'ItemFailed'] as const;

/** The error's name, or its pallet and variant indices while it is unnamed */
export function errorLabel(error: ParsedError): string {
    return error.errorInfo?.error ?? `Pallet ${error.palletIndex} error ${error.errorCode}`;
}

/** `Swap.PriceLimitExceeded` — pallet-qualified when the pallet is known */
export function extrinsicErrorLabel(error: ExtrinsicError): string {
    return error.pallet ? `${error.pallet}.${error.name}` : error.name;
}

/** Prefer the outer dispatch failure; batches can also fail inside a successful extrinsic. */
export function getExtrinsicError(
    events: Record<string, unknown>[],
    subtensorErrors: SubtensorErrorsLookup = {},
    runtimeErrors?: RuntimeErrorsLookup
): ExtrinsicError | undefined {
    const parsed = extractErrorsFromEvents(events, subtensorErrors);
    const errors = runtimeErrors
        ? decodeErrorsWithLookup(parsed, runtimeErrors, subtensorErrors)
        : parsed;
    for (const source of SOURCES) {
        if (!events.some(event => event.event_name === source)) continue;
        const error = errors.find(error => error.eventName === source);
        if (!error) return { name: 'Error details unavailable', source };
        return {
            name: errorLabel(error),
            // An unnamed error already carries its pallet index in the label
            pallet: error.errorInfo ? (error.pallet ?? undefined) : undefined,
            description: error.errorInfo?.description || undefined,
            source,
        };
    }
    return undefined;
}
