'use client';

import { erc20Abi } from 'viem';
import { SelectedToken } from './types';
import { UseConfigReturnType } from 'wagmi';
import { readContract } from '@wagmi/core';
import { CHAIN_IDS } from './constants';

export async function getEvmTokenDecimals(
    config: UseConfigReturnType,
    token: SelectedToken
): Promise<number | undefined> {
    if (!token.tokenAddress || !config || !CHAIN_IDS[token.chain]) {
        return undefined;
    }

    const decimals = await readContract(config, {
        address: token.tokenAddress,
        abi: erc20Abi,
        functionName: 'decimals',
        chainId: CHAIN_IDS[token.chain]!,
    });
    return decimals;
}
