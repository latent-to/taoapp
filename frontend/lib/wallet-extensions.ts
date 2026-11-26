'use client';

import type {
    InjectedAccount,
    InjectedExtension,
    InjectedProvider,
    WalletExtensionMeta,
    WalletExtensionStatus,
} from '@/types/wallet';
import { TAO_APP_WALLET_CHROME_STORE_URL } from '@/lib/constants';

const APP_NAME = 'TAOApp';

const KNOWN_EXTENSIONS: WalletExtensionMeta[] = [
    {
        key: 'taoapp-wallet',
        injectionKeys: ['wallet.tao.app'],
        name: 'TAOApp Wallet',
        description: 'Bittensor-native wallet',
        installUrl: TAO_APP_WALLET_CHROME_STORE_URL,
    },
    {
        key: 'polkadot-js',
        injectionKeys: ['polkadot-js'],
        name: 'Polkadot.js',
        description: 'Lightweight account signer for Substrate',
        installUrl: 'https://polkadot.js.org/extension/',
    },
    {
        key: 'talisman',
        injectionKeys: ['talisman'],
        name: 'Talisman',
        description: 'Multi-chain DeFi wallet',
        installUrl: 'https://talisman.xyz/',
    },
    {
        key: 'bittensor-wallet',
        injectionKeys: [
            '@opentensor/bittensor-extension',
            '@Opentensor/Bittensor Extension',
            'Opentensor/Bittensor Extension',
            'bittensor-wallet',
            'bittensor',
        ],
        name: 'TAO.com',
        description: 'Bittensor wallet',
        installUrl:
            'https://chromewebstore.google.com/detail/taocom-bittensor-wallet/bdgmdoedahdcjmpmifafdhnffjinddgc',
    },
    // TODO: re-enable once Crucible fixes their postMessage noise
    // {
    //     key: 'crucible',
    //     injectionKeys: [
    //         'crucible',
    //         'crucible-wallet',
    //         'Crucible',
    //         'Crucible Wallet',
    //         'crucible wallet',
    //     ],
    //     name: 'Crucible Wallet',
    //     description: 'TAO-native wallet by Crucible Labs',
    //     installUrl: 'https://chromewebstore.google.com/search/crucible%20wallet',
    // },
    {
        key: 'taoxyz',
        injectionKeys: ['taoxyz-wallet'],
        name: 'Taoxyz Wallet',
        description: 'TAO-native wallet by Manifold Labs',
        installUrl:
            'https://chromewebstore.google.com/detail/taoxyz-wallet/lpcailinfiplicocajenmocghoakoign',
    },
    {
        key: 'subwallet-js',
        injectionKeys: ['subwallet-js', 'SubWallet'],
        name: 'SubWallet',
        description: 'All-in-one multi-chain wallet',
        installUrl: 'https://www.subwallet.app/',
    },
];

const RECOMMENDED_EXTENSION_KEYS: Set<string> = new Set(['taoapp-wallet']);

export function isRecommendedExtension(key: string): boolean {
    return RECOMMENDED_EXTENSION_KEYS.has(key);
}

/** Check if provider has enable() or connect() — can be connected right now */
function isConnectableProvider(provider: unknown): provider is InjectedProvider {
    if (!provider || typeof provider !== 'object') return false;
    const p = provider as Record<string, unknown>;
    return typeof p.enable === 'function' || typeof p.connect === 'function';
}

/** Check if anything is injected at this key (extension is installed, even if locked/not ready) */
function isInjectedObject(provider: unknown): boolean {
    return provider != null && typeof provider === 'object';
}

function findResolvedKey(meta: WalletExtensionMeta): string | null {
    const injected = typeof window !== 'undefined' ? window.injectedWeb3 : undefined;
    if (!injected) return null;
    for (const key of meta.injectionKeys) {
        const provider = injected[key];
        // Only check if the key exists as an object — do NOT access .enable/.connect
        // here because that triggers the extension's internal postMessage and causes
        // "Could not establish connection" errors when the background worker is asleep.
        if (isInjectedObject(provider)) {
            return key;
        }
    }
    return null;
}

function isInjectedExtensionShape(value: unknown): value is InjectedExtension {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Record<string, unknown>;
    const accounts = candidate.accounts as Record<string, unknown> | undefined;
    return Boolean(accounts && typeof accounts.get === 'function');
}

function buildKeysToTry(extensionKey: string, resolvedKey?: string | null): string[] {
    const meta = KNOWN_EXTENSIONS.find(m => m.key === extensionKey);
    const keysToTry: string[] = [];
    if (resolvedKey) keysToTry.push(resolvedKey);
    if (extensionKey && !keysToTry.includes(extensionKey)) keysToTry.push(extensionKey);
    if (meta) {
        for (const k of meta.injectionKeys) {
            if (!keysToTry.includes(k)) keysToTry.push(k);
        }
    }
    return keysToTry;
}

/**
 * Build a map from every injection key to its canonical extension key.
 * Used for migrating accounts saved with old injection keys.
 */
export function buildSourceNormalizationMap(): Map<string, string> {
    const map = new Map<string, string>();
    for (const meta of KNOWN_EXTENSIONS) {
        for (const injKey of meta.injectionKeys) {
            map.set(injKey, meta.key);
        }
    }
    map.set('unknown:wallet.tao.app', 'taoapp-wallet');
    return map;
}

const SOURCE_NORM_MAP = buildSourceNormalizationMap();

/** Normalize an account source string to its canonical extension key */
export function normalizeSource(rawSource: string | undefined): string {
    if (!rawSource) return rawSource ?? '';
    return SOURCE_NORM_MAP.get(rawSource) ?? rawSource;
}

/** Check if account belongs to a given extension key (after normalization) */
export function sourceMatches(accountSource: string | undefined, extensionKey: string): boolean {
    const norm = normalizeSource(accountSource);
    return norm === extensionKey || accountSource === extensionKey;
}

/** Module-level flag so provider discovery is only logged once per page lifecycle */
let _loggedOnce = false;

/**
 * Scan window.injectedWeb3 for known and unknown extensions.
 * Returns full list with detected flags; logs discovered providers for debugging.
 */
export function detectExtensions(): WalletExtensionStatus[] {
    const injected = typeof window !== 'undefined' ? window.injectedWeb3 : undefined;
    const knownKeys = new Set(KNOWN_EXTENSIONS.flatMap(m => m.injectionKeys));

    // Log discovered providers only once per session to avoid console noise
    if (injected && typeof process !== 'undefined' && process.env?.NODE_ENV === 'development') {
        if (!_loggedOnce) {
            const keys = Object.keys(injected);
            if (keys.length > 0) {
                console.log('[wallet-extensions] Discovered injectedWeb3 providers:', keys);
                _loggedOnce = true;
            }
        }
    }

    const results: WalletExtensionStatus[] = KNOWN_EXTENSIONS.map(meta => {
        const resolvedKey = findResolvedKey(meta);
        // Check typeof enable/connect without calling them — property access on the
        // injected object does NOT trigger extension postMessage; only calling the
        // function does. This lets us distinguish "installed but locked" from "ready".
        let connectable = false;
        if (resolvedKey && injected) {
            const provider = injected[resolvedKey];
            connectable = isConnectableProvider(provider);
        }
        return {
            ...meta,
            detected: resolvedKey !== null,
            connectable,
            connected: false,
            accounts: [],
            _resolvedKey: resolvedKey,
        };
    });

    // Auto-detect unknown providers
    if (injected) {
        for (const [key, provider] of Object.entries(injected)) {
            if (knownKeys.has(key) || !isInjectedObject(provider)) continue;
            results.push({
                key: `unknown:${key}`,
                injectionKeys: [key],
                name: key,
                description: 'Detected wallet extension',
                installUrl: '',
                detected: true,
                connectable: isConnectableProvider(provider),
                connected: false,
                accounts: [],
                _resolvedKey: key,
            });
        }
    }

    return results;
}

/**
 * Retry detection with exponential backoff for late-injecting extensions.
 * Always calls onUpdate at least once. Returns a cancel function.
 */
export function detectExtensionsWithRetry(
    onUpdate: (results: WalletExtensionStatus[]) => void,
    maxRetries = 4,
    baseDelay = 200
): () => void {
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const run = (attempt: number) => {
        if (cancelled) return;
        const results = detectExtensions();
        onUpdate(results);
        if (attempt < maxRetries) {
            const delay = baseDelay * Math.pow(2, attempt);
            timeoutId = setTimeout(() => run(attempt + 1), delay);
        }
    };

    run(0);

    return () => {
        cancelled = true;
        if (timeoutId !== null) clearTimeout(timeoutId);
    };
}

/**
 * Find provider by resolvedKey, then extensionKey, then any injection key.
 * Try connect() first, then enable(). Throws if not found or no API.
 */
export async function connectExtension(
    extensionKey: string,
    resolvedKey?: string | null
): Promise<InjectedExtension> {
    const injected = typeof window !== 'undefined' ? window.injectedWeb3 : undefined;
    if (!injected) {
        throw new Error('No wallet extensions found. Please install a Polkadot-compatible wallet.');
    }

    const keysToTry = buildKeysToTry(extensionKey, resolvedKey);

    let provider: InjectedProvider | undefined;
    for (const key of keysToTry) {
        const p = injected[key];
        if (isConnectableProvider(p)) {
            provider = p;
            break;
        }
    }

    if (!provider) {
        // Check if extension is injected but not connectable (locked/inactive)
        let foundButNotReady = false;
        for (const key of keysToTry) {
            if (isInjectedObject(injected[key])) {
                foundButNotReady = true;
                break;
            }
        }
        if (foundButNotReady) {
            throw new Error(
                `"${extensionKey}" is installed but not ready. Please open and unlock the extension, then try again.`
            );
        }
        throw new Error(
            `Wallet extension "${extensionKey}" not found. Please install it and refresh.`
        );
    }

    // Prefer enable() — it's the standard Polkadot extension API that triggers
    // the authorization/unlock popup. connect() may exist but not trigger UI.
    if (typeof provider.enable === 'function') {
        return provider.enable(APP_NAME);
    }
    if (typeof provider.connect === 'function') {
        return provider.connect(APP_NAME);
    }
    throw new Error(`Wallet "${extensionKey}" does not support connect or enable.`);
}

/**
 * Best-effort silent extension lookup.
 * Never calls enable()/connect(), so it cannot trigger wallet popups.
 */
export function getSilentExtensionInstance(
    extensionKey: string,
    resolvedKey?: string | null
): InjectedExtension | undefined {
    const injected = typeof window !== 'undefined' ? window.injectedWeb3 : undefined;
    if (!injected) return undefined;

    const keysToTry = buildKeysToTry(extensionKey, resolvedKey);
    for (const key of keysToTry) {
        const candidate = injected[key];
        if (isInjectedExtensionShape(candidate)) {
            return candidate;
        }
    }
    return undefined;
}

export function getAccounts(ext: InjectedExtension): Promise<InjectedAccount[]> {
    return ext.accounts.get();
}

/**
 * Subscribe to account updates if supported; otherwise one-shot get.
 * Returns unsubscribe function.
 */
export function subscribeAccounts(
    ext: InjectedExtension,
    callback: (accounts: InjectedAccount[]) => void
): () => void {
    const { accounts } = ext;
    if (typeof accounts.subscribe === 'function') {
        return accounts.subscribe(callback);
    }
    let cancelled = false;
    accounts.get().then(accs => {
        if (!cancelled) callback(accs);
    });
    return () => {
        cancelled = true;
    };
}

export function hasAnyExtension(): boolean {
    const results = detectExtensions();
    return results.some(r => r.detected);
}

/** Shared extension instances for signer access from wallet-utils (set by wallet context) */
const extensionInstances = new Map<string, InjectedExtension>();

export function getExtensionInstance(key: string): InjectedExtension | undefined {
    return extensionInstances.get(key);
}

export function setExtensionInstance(key: string, ext: InjectedExtension): void {
    extensionInstances.set(key, ext);
}

export function clearExtensionInstance(key: string): void {
    extensionInstances.delete(key);
}

export function clearExtensionInstances(): void {
    extensionInstances.clear();
}

export { APP_NAME, KNOWN_EXTENSIONS };
