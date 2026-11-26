/**
 * Friendly messages for the chain errors an identity extrinsic can return.
 * Same pattern as `friendlyLockError` in lib/subtensor-locks.ts.
 */

const IDENTITY_ERROR_MESSAGES: Record<string, string> = {
    NotSubnetOwner: 'Only the coldkey that owns this subnet can set its identity.',
    SubnetNotExists: 'This subnet does not exist on chain.',
    InvalidIdentity:
        'The chain rejected the identity: one or more fields are over their byte limit.',
    HotKeyNotRegisteredInNetwork:
        'A coldkey identity needs at least one of its hotkeys registered on a subnet.',
};

export function friendlyIdentityError(message: string): string {
    for (const [name, friendly] of Object.entries(IDENTITY_ERROR_MESSAGES)) {
        if (message.includes(name)) {
            return friendly;
        }
    }
    return message;
}
