// Validator-management error copy (burned_register / set_children).
// Dispatch errors surface as "subtensorModule.<Name>: <docs>"; unknown names
// pass through raw.

export const REGISTER_ERROR_MESSAGES: Record<string, string> = {
    HotKeyAlreadyRegisteredInSubNet: 'This hotkey is already registered on the subnet.',
    SubNetRegistrationDisabled: 'Registration is currently disabled on this subnet.',
    RegistrationDisabled: 'Registration is currently disabled on this subnet.',
    TooManyRegistrationsThisBlock:
        'The subnet hit its per-block registration limit — try again in a few blocks.',
    TooManyRegistrationsThisInterval:
        'The subnet hit its registration limit for this interval — try again later.',
    NotEnoughBalanceToStake: 'Your free TAO balance does not cover the registration cost.',
    SubNetworkDoesNotExist: 'Subnet does not exist.',
    NonAssociatedColdKey: 'This hotkey is owned by a different coldkey.',
};

export const CHILDKEY_ERROR_MESSAGES: Record<string, string> = {
    NonAssociatedColdKey: 'The connected coldkey does not own this hotkey.',
    HotKeyAccountNotExists: 'A child hotkey does not exist on chain.',
    InvalidChild: 'A hotkey cannot be its own child.',
    DuplicateChild: 'The same child hotkey is listed more than once.',
    ProportionOverflow: 'Child proportions must sum to at most 100%.',
    TooManyChildren: 'Too many child hotkeys for this subnet.',
    TxRateLimitExceeded:
        'Childkey changes are rate-limited on chain — wait before submitting again.',
    NotEnoughStakeToSetChildkeys: 'This hotkey does not have enough stake to set child hotkeys.',
    RegistrationNotPermittedOnRootSubnet: 'Child hotkeys cannot be set on the root subnet.',
    SubNetworkDoesNotExist: 'Subnet does not exist.',
};

function friendly(message: string, table: Record<string, string>): string {
    for (const [name, copy] of Object.entries(table)) {
        if (message.includes(name)) {
            return copy;
        }
    }
    return message;
}

/** Replaces a raw dispatch-error string with friendlier copy for known registration errors. */
export function friendlyRegisterError(message: string): string {
    return friendly(message, REGISTER_ERROR_MESSAGES);
}

/** Replaces a raw dispatch-error string with friendlier copy for known childkey errors. */
export function friendlyChildkeyError(message: string): string {
    return friendly(message, CHILDKEY_ERROR_MESSAGES);
}
