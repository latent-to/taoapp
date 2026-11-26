/** Stake-holding parent. Other TAO.app hotkeys are its children and are not separate rows on /validators. */
export const TAO_APP_PARENT_HOTKEY = '5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj';

export const TAO_APP_VALIDATORS = [
    '5CFSPCZmSzQRVf56VP4rBnsuFsC3EPS7kBASPyzf7M7EUYUE',
    TAO_APP_PARENT_HOTKEY,
    '5D7rKprF8GV8WTABqLLpewGVqaUULhEgMokqxECrSbc6pEf5',
    '5DEtWnejNd94UvLRRqBgp5pJfBCnagyTpRoaFSYhkQLtUZ5z',
    '5DwAfTM6Z2qadGCezNpskk93AtzDyHMb3zsnt3CHSeCAmD6G',
    '5EA465dkHh92suY2QMhqPv7w2xmtXLyQMgaWxnpPDyuDtQeW',
    '5ECTMCExuUhNeMDFvw7hCpepo5U2AtGe9bLNF1gTCQ8nuieu',
    '5EtY2ekAKHXNgwiTTehrbuyVAv39jh1AJae1xUKkreid3ac1',
    '5F2TwqG4JQeVv3PsiECyAP5A1MzqtnccHb3b1eNqGs5TtMy3',
    '5FWFRpkjPCGRmY9H7YiEf6gJ6Ch4dsK5X6cCC4Ry4RZ3dWWn',
    '5Fc6Bho7YXjWce4bLQptqhHKojzEcuwL3xzHr4rNap1sgAnw',
    '5FqLR8vVchuEYKnkVz91KNeXW7gskxxwbmRS7uNJm7meJ1Ss',
    '5Ft2uNDQKH9bwAKmy2rxkYFwzoWU1ftLEpFYRdcyApRYwcnK',
    '5GTc5tpFVMycWGnEtTVsro5bFEQEr76oPapKmnxGuG3APiUj',
    '5GpRWExe4ECdqy99xkmouciLACnpRWRZRTM8P39M47ugEZLb',
    '5H1Q3Zgi69a1p11WXtyiCNhAAQGE7WySK1TGFAk1wjaEGZ6S',
];

export const U16MAX = 65535;

/**
 * Savant (the AI assistant) is hidden until it is updated or replaced.
 * Gates every entry point: nav items, the floating bubble, the explorer query box,
 * cross-links, the sitemap, and the /savant routes themselves (404 while off).
 */
export const SAVANT_ENABLED = false;

export const AVAILABLE_TAO_LABEL = 'Available TAO';

export const TAO_APP_WALLET_CHROME_STORE_URL =
    'https://chromewebstore.google.com/detail/taoapp-wallet/plipkdflloklldnmnjdlonijlihafjjc';

export const NOVA_WALLET_APP_LINK =
    'https://app.novawallet.io/open/dapp?url=https%3A%2F%2Ftao.app%2Fportfolio';

/**
 * Direct basket buy-ins (`stake_into_basket`, call 147).
 *
 * Was gated off on chain by subtensor PR #3042 (spec 443) pending a
 * state-growth review; the gate was lifted in Release 450, where the extrinsic
 * dispatches normally again (both mainnet and testnet run spec 450). Keep this
 * flag as the kill switch should the chain-side gate ever return.
 */
export const BASKET_BUY_ENABLED = true;

/** Genesis hash of Bittensor mainnet (finney). Testnet, devnet and local nodes differ. */
export const FINNEY_GENESIS_HASH =
    '0x2f0555cc76fc2840a25a6ea3b9637146806f1f44b090c175ffde2a7e5ab36c03';

/** Primary Subtensor WebSocket RPC endpoint. */
export const DEFAULT_RPC_ENDPOINT = 'wss://lite.sub.latent.to:443';

/** Fallback Subtensor RPC endpoints used when the primary is unavailable. */
export const FALLBACK_RPC_ENDPOINTS = [
    'wss://entrypoint-finney.opentensor.ai:443',
    'wss://subtensor.gopher.opentensor.ai:443',
] as const;

/** Default WebSocket base URL for real-time data streams. */
export const DEFAULT_WS_BASE_URL = 'ws://localhost:8080';

/**
 * Alpha below this renders as 0.00 in the holders table (2 decimal places).
 * The holders tab hides these rows unless "Showing zeros" is on.
 */
export const MIN_HOLDER_ALPHA = 0.005;
