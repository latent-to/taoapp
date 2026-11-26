import { BRIDGE_ROUTES, TOKEN_LOGOS } from './constants';

export type TokenKey = 'ETH' | 'TAO' | 'vTAO' | 'xDAI' | 'BNB' | 'BERA' | 'MATIC';
export type Token = {
    chain: ChainKey;
    token: TokenKey;
    tokenAddress?: `0x${string}`;
};

export type ChainKey = keyof typeof BRIDGE_ROUTES;
export type TAOTokenKey = keyof typeof TOKEN_LOGOS;
export interface SelectedToken {
    chain: ChainKey;
    token: TAOTokenKey;
    tokenAddress?: `0x${string}`;
}
