import { parseAbi } from 'abitype';

export const TRANSFER_PRECOMPILE_ADDRESS = '0x0000000000000000000000000000000000000800';

export const transferHumanReadableAbi = [
    'function transfer(bytes32 to) public payable', // bytes32 is the substrate public key
] as const;

export const transferAbi = parseAbi(transferHumanReadableAbi);
