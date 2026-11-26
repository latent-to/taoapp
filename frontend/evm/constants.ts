import { Chain } from '@layerzerolabs/lz-definitions';
import { HexString } from '@polkadot/util/types';

type PartialRecord<K extends keyof any, T> = Partial<Record<K, T>>;

export type TokenName = 'tao' | 'vTAO' | 'vTAO-oft-adapter';
export type ChainName =
    | 'substrate'
    | 'btevm'
    | 'arbitrum'
    | 'avax'
    | 'base'
    | 'bera'
    | 'bsc'
    | 'eth'
    | 'gnosis'
    | 'polygon'
    | 'op';

export const TOKEN_ADDRESSES: Record<TokenName, PartialRecord<ChainName, HexString | null>> = {
    tao: {
        substrate: null,
        btevm: null,
    },
    vTAO: {
        arbitrum: '0xa793dcea527a481aC0a2C3a1F37EDbE586146Bce',
        avax: '0x58ea2Bb193B1429Cb90D24195E6ac4Ccb0B27a12',
        base: '0xe9f6D9898f9269B519E1435E6ebafF766c7f46BF',
        bera: '0x0D4d041d1209bFFD4a843759Ee6d19CD394EEE56',
        bsc: '0x58ea2Bb193B1429Cb90D24195E6ac4Ccb0B27a12',
        btevm: '0x31049849CCdD983D8F401077537438eaF12B12Af',
        eth: '0xe9f6D9898f9269B519E1435E6ebafF766c7f46BF',
        gnosis: '0x58ea2Bb193B1429Cb90D24195E6ac4Ccb0B27a12',
        polygon: '0x58ea2Bb193B1429Cb90D24195E6ac4Ccb0B27a12',
        op: '0x58ea2Bb193B1429Cb90D24195E6ac4Ccb0B27a12',
    },
    'vTAO-oft-adapter': {
        btevm: '0x79Ce842dEAA61D7668a2f31D964502F0d777bA89',
    },
};

export const CHAIN_IDS: Record<ChainName, number | null> = {
    substrate: null,
    arbitrum: 42161,
    avax: 43114,
    base: 8453,
    bera: 80094,
    bsc: 56,
    btevm: 964,
    eth: 1,
    gnosis: 100,
    polygon: 137,
    op: 10,
} as const;

export const SS58_FORMAT = 42;

export const LZ_CHAIN_NAMES = {
    arbitrum: Chain.ARBITRUM,
    avax: Chain.AVALANCHE,
    btevm: Chain.SUBTENSOREVM,
    base: Chain.BASE,
    bera: Chain.BERA,
    bsc: Chain.BSC,
    eth: Chain.ETHEREUM,
    gnosis: Chain.GNOSIS,
    polygon: Chain.POLYGON,
    op: Chain.OPTIMISM,
} as const;

export const BRIDGE_ROUTES: Record<ChainName, PartialRecord<TokenName, ChainName[]>> = {
    substrate: {
        tao: ['btevm'],
    },
    arbitrum: {
        vTAO: ['avax', 'base', 'bera', 'bsc', 'btevm', 'eth', 'gnosis', 'polygon', 'op'],
    },
    avax: {
        vTAO: ['arbitrum', 'base', 'bera', 'bsc', 'btevm', 'eth', 'gnosis', 'polygon', 'op'],
    },
    base: {
        vTAO: ['arbitrum', 'avax', 'bera', 'bsc', 'btevm', 'eth', 'gnosis', 'polygon', 'op'],
    },
    bera: {
        vTAO: ['arbitrum', 'avax', 'base', 'bsc', 'btevm', 'eth', 'gnosis', 'polygon', 'op'],
    },
    bsc: {
        vTAO: ['arbitrum', 'avax', 'base', 'bera', 'btevm', 'eth', 'gnosis', 'polygon', 'op'],
    },
    btevm: {
        tao: ['substrate'],
        vTAO: ['arbitrum', 'avax', 'base', 'bera', 'bsc', 'eth', 'gnosis', 'polygon', 'op'],
    },
    eth: {
        vTAO: ['arbitrum', 'avax', 'base', 'bera', 'bsc', 'btevm', 'gnosis', 'polygon', 'op'],
    },
    gnosis: {
        vTAO: ['arbitrum', 'avax', 'base', 'bera', 'bsc', 'btevm', 'eth', 'polygon', 'op'],
    },
    op: {
        vTAO: ['arbitrum', 'avax', 'base', 'bera', 'bsc', 'btevm', 'eth', 'gnosis', 'polygon'],
    },
    polygon: {
        vTAO: ['arbitrum', 'avax', 'base', 'bera', 'btevm', 'eth', 'gnosis', 'op'],
    },
} as const;

// Chain and token configuration
export const CHAIN_INFO: Record<ChainName, { name: string; logo: string; chainId?: number }> = {
    substrate: { name: 'Bittensor (Substrate)', logo: '/other-logos/tao.png' },
    btevm: { name: 'Bittensor (EVM)', logo: '/other-logos/tao.png', chainId: CHAIN_IDS.btevm! },
    base: { name: 'Base', logo: '/other-logos/base.png', chainId: CHAIN_IDS.base! },
    bera: { name: 'Bera', logo: '/other-logos/bera.png', chainId: CHAIN_IDS.bera! },
    bsc: { name: 'BSC', logo: '/other-logos/bsc.png', chainId: CHAIN_IDS.bsc! },
    eth: { name: 'Ethereum', logo: '/other-logos/eth.png', chainId: CHAIN_IDS.eth! },
    arbitrum: { name: 'Arbitrum', logo: '/other-logos/arb.png', chainId: CHAIN_IDS.arbitrum! },
    avax: { name: 'Avalanche', logo: '/other-logos/avax.png', chainId: CHAIN_IDS.avax! },
    op: { name: 'Optimism', logo: '/other-logos/op.png', chainId: CHAIN_IDS.op! },
    gnosis: { name: 'Gnosis', logo: '/other-logos/gnosis.jpg', chainId: CHAIN_IDS.gnosis! },
    polygon: { name: 'Polygon', logo: '/other-logos/polygon.png', chainId: CHAIN_IDS.polygon! },
} as const;

export const TOKEN_LOGOS: Record<'tao' | 'vTAO', { name: string; logo: string }> = {
    tao: { name: 'TAO', logo: '/other-logos/tao.png' },
    vTAO: { name: 'vTAO', logo: '/other-logos/vtao.png' },
} as const;
