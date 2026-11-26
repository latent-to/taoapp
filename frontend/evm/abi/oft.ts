import { parseAbi } from 'abitype';
import { erc20HumanReadableAbi } from 'abitype/abis';

const structs = [
    'struct OFTReceipt { uint256 amountSentLD; uint256 amountReceivedLD; }',
    'struct SendParam { uint32 dstEid; bytes32 to; uint256 amountLD; uint256 minAmountLD; bytes extraOptions; bytes composeMsg; bytes oftCmd; }',
    'struct MessagingFee { uint256 nativeFee; uint256 lzTokenFee; }',
    'struct MessagingReceipt { bytes32 guid; uint64 nonce; MessagingFee fee; }',
] as const;

const errors = [
    'error SlippageExceeded(uint256 amountLD, uint256 minAmountLD)',
    'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
    'error AmountSDOverflowed(uint256 amountSD)',
    'error ERC20InsufficientBalance(address spender, uint256 balance, uint256 needed)',
    'error LzTokenUnavailable()',
] as const;

export const oftHumanReadableAbi = [
    ...structs,
    ...erc20HumanReadableAbi,
    ...errors,
    'function token() public view returns (address)',
    'function approvalRequired() external pure returns (bool)',

    'function enforcedOptions(uint16 dstChainId, uint256 msgType) view returns (uint256)',
    'function send( SendParam calldata _sendParam, MessagingFee calldata _fee, address _refundAddress) external payable returns (MessagingReceipt memory msgReceipt, OFTReceipt memory oftReceipt)',

    'function quoteSend(SendParam calldata _sendParam, bool _payInLzToken) external view returns (MessagingFee memory msgFee)',
] as const;

export const oftAbi = parseAbi(oftHumanReadableAbi);
