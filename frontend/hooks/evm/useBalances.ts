'use client';

import { useCallback, useState, useEffect } from 'react';
import { CHAIN_IDS } from '@/evm/constants';
import { Token } from '@/evm/types';
import { formatUnits } from 'viem';
import { useConfig } from 'wagmi';
import { useQuery } from '@tanstack/react-query';
import { getBalance, GetBalanceReturnType } from '@wagmi/core';
import { getColdkeyBalanceRao } from '@/lib/subtensor-utils';
import { useSubtensorApi } from '../use-subtensor-api';

type TokenBalances = {
    [key: string]: GetBalanceReturnType;
};

type SelectTokenWithAddress = Token & {
    tokenAddress: `0x${string}`;
};

type SelectTokenWithoutAddress = Token & {
    tokenAddress: undefined;
};

export function useTokenBalances(
    address: `0x${string}`,
    ss58Address: string,
    tokens: Token[],
    refetchInterval: number = 5000
) {
    const wagmiConfig = useConfig();
    const api = useSubtensorApi();

    return useQuery({
        queryKey: ['tokenBalances', address, ss58Address],
        queryFn: async () => {
            let balances: TokenBalances = {};

            for (const token of tokens) {
                try {
                    let balanceData;
                    const balanceKey = token.chain + '-' + token.token;

                    if (token.tokenAddress) {
                        if (!address || !wagmiConfig) continue;
                        balanceData = await getBalance(wagmiConfig, {
                            address: address,
                            chainId: CHAIN_IDS[token.chain]!,
                            token: token.tokenAddress!,
                        });
                    } else if (token.chain === 'substrate') {
                        if (!ss58Address || !api?.api || !api.isConnected) continue;
                        const balance_ = await getColdkeyBalanceRao(api.api, ss58Address);
                        const balance = BigInt(balance_);
                        const decimals = 9;
                        balanceData = {
                            value: balance,
                            decimals: decimals,
                            symbol: 'TAO',
                            formatted: formatUnits(balance, decimals),
                        };
                    } else {
                        // native token
                        if (!address || !wagmiConfig) continue;
                        balanceData = await getBalance(wagmiConfig, {
                            address: address,
                            chainId: CHAIN_IDS[token.chain]!,
                        });
                    }

                    balances[balanceKey] = balanceData;
                } catch (error) {
                    console.debug('Error getting balance:', error);
                    continue;
                }
            }
            return balances;
        },
        refetchInterval: refetchInterval,
    });
}
