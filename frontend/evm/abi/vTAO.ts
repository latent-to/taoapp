import { parseAbi } from 'abitype';
import { erc20HumanReadableAbi } from 'abitype/abis';

export const vTAOHumanReadableAbi = [
    ...erc20HumanReadableAbi,
    'function stake(address to) public payable',
    'receive() external payable',
    'function unstake(uint256 amountEvm) public',
    'function vTAOtoTAO(uint256 amountEvm) public view returns (uint256)',
    'function TAOtovTAO(uint256 amountRaoDecimals) public view returns (uint256)',
    'function getCurrentStake(uint16 netuid) public view returns (uint256)',
    'function getAddressAsPk() public view returns (bytes32)',
    'event TAOStaked(address indexed signer, address indexed to, uint256 amountEvm, uint256 receivedAmount)',
    'event TAOUnstaked(address indexed signer, address indexed from, uint256 amountEvm, uint256 receivedAmount)',
] as const;

export const vTAOAbi = parseAbi(vTAOHumanReadableAbi);
