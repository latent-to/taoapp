import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    buildSourceNormalizationMap,
    connectExtension,
    detectExtensions,
    getSilentExtensionInstance,
    isRecommendedExtension,
    normalizeSource,
    sourceMatches,
    KNOWN_EXTENSIONS,
} from '../wallet-extensions';
import { TAO_APP_WALLET_CHROME_STORE_URL } from '../constants';

describe('connectExtension', () => {
    afterEach(() => {
        delete (window as any).injectedWeb3;
    });

    it('identifies the application as TAOApp when enabling a wallet', async () => {
        const extension = { accounts: { get: vi.fn() }, signer: {} };
        const enable = vi.fn().mockResolvedValue(extension);
        (window as any).injectedWeb3 = { talisman: { enable } };

        await expect(connectExtension('talisman')).resolves.toBe(extension);
        expect(enable).toHaveBeenCalledWith('TAOApp');
    });
});

// ─── KNOWN_EXTENSIONS structural integrity ───

describe('KNOWN_EXTENSIONS', () => {
    it('lists TAOApp Wallet first with its store link', () => {
        expect(KNOWN_EXTENSIONS[0]).toMatchObject({
            key: 'taoapp-wallet',
            injectionKeys: ['wallet.tao.app'],
            name: 'TAOApp Wallet',
            installUrl: TAO_APP_WALLET_CHROME_STORE_URL,
        });
        expect(isRecommendedExtension('taoapp-wallet')).toBe(true);
        expect(isRecommendedExtension('talisman')).toBe(false);
        expect(isRecommendedExtension('polkadot-js')).toBe(false);
    });

    it('keeps the TAO.com wallet detection identity while updating its display metadata', () => {
        expect(KNOWN_EXTENSIONS.find(extension => extension.key === 'bittensor-wallet')).toEqual({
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
        });
    });

    it('every entry has a unique canonical key', () => {
        const keys = KNOWN_EXTENSIONS.map(m => m.key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('every entry has at least one injection key', () => {
        for (const meta of KNOWN_EXTENSIONS) {
            expect(meta.injectionKeys.length).toBeGreaterThanOrEqual(1);
        }
    });

    it('no injection key is shared across different extensions', () => {
        const seen = new Map<string, string>();
        for (const meta of KNOWN_EXTENSIONS) {
            for (const injKey of meta.injectionKeys) {
                const existing = seen.get(injKey);
                if (existing) {
                    throw new Error(
                        `Injection key "${injKey}" is claimed by both "${existing}" and "${meta.key}"`
                    );
                }
                seen.set(injKey, meta.key);
            }
        }
    });
});

// ─── buildSourceNormalizationMap ───

describe('buildSourceNormalizationMap', () => {
    const map = buildSourceNormalizationMap();

    it('maps every injection key to its canonical key', () => {
        for (const meta of KNOWN_EXTENSIONS) {
            for (const injKey of meta.injectionKeys) {
                expect(map.get(injKey)).toBe(meta.key);
            }
        }
    });

    it('map size includes every injection key and the explicit legacy source key', () => {
        const total = KNOWN_EXTENSIONS.reduce((sum, m) => sum + m.injectionKeys.length, 0);
        expect(map.size).toBe(total + 1);
        expect(map.get('unknown:wallet.tao.app')).toBe('taoapp-wallet');
    });
});

// ─── normalizeSource ───

describe('normalizeSource', () => {
    it('returns empty string for undefined', () => {
        expect(normalizeSource(undefined)).toBe('');
    });

    it('returns empty string for empty string', () => {
        expect(normalizeSource('')).toBe('');
    });

    it('normalizes legacy Bittensor injection keys to canonical key', () => {
        expect(normalizeSource('@opentensor/bittensor-extension')).toBe('bittensor-wallet');
        expect(normalizeSource('@Opentensor/Bittensor Extension')).toBe('bittensor-wallet');
        expect(normalizeSource('Opentensor/Bittensor Extension')).toBe('bittensor-wallet');
        expect(normalizeSource('bittensor')).toBe('bittensor-wallet');
    });

    // TODO: re-enable when Crucible is back in KNOWN_EXTENSIONS
    // it('normalizes Crucible variants to canonical key', () => {
    //     expect(normalizeSource('crucible-wallet')).toBe('crucible');
    //     expect(normalizeSource('Crucible')).toBe('crucible');
    //     expect(normalizeSource('Crucible Wallet')).toBe('crucible');
    //     expect(normalizeSource('crucible wallet')).toBe('crucible');
    // });

    it('normalizes SubWallet variant to canonical key', () => {
        expect(normalizeSource('SubWallet')).toBe('subwallet-js');
    });

    it('normalizes the TAOApp Wallet injection key', () => {
        expect(normalizeSource('wallet.tao.app')).toBe('taoapp-wallet');
    });

    it('normalizes the legacy unknown TAOApp Wallet source key', () => {
        expect(normalizeSource('unknown:wallet.tao.app')).toBe('taoapp-wallet');
    });

    it('returns canonical key unchanged for already-canonical sources', () => {
        expect(normalizeSource('polkadot-js')).toBe('polkadot-js');
        expect(normalizeSource('talisman')).toBe('talisman');
        expect(normalizeSource('subwallet-js')).toBe('subwallet-js');
        expect(normalizeSource('bittensor-wallet')).toBe('bittensor-wallet');
        expect(normalizeSource('taoxyz')).toBe('taoxyz');
        // expect(normalizeSource('crucible')).toBe('crucible'); // TODO: re-enable with Crucible
    });

    it('returns unknown source as-is', () => {
        expect(normalizeSource('some-random-wallet')).toBe('some-random-wallet');
    });
});

describe('detectExtensions', () => {
    afterEach(() => {
        delete (window as any).injectedWeb3;
    });

    it('detects TAOApp Wallet by its canonical injection key', () => {
        (window as any).injectedWeb3 = {
            'wallet.tao.app': { enable: vi.fn() },
        };

        const extensions = detectExtensions();
        const taoAppWallet = extensions.find(extension => extension.key === 'taoapp-wallet');

        expect(taoAppWallet).toMatchObject({
            detected: true,
            connectable: true,
            _resolvedKey: 'wallet.tao.app',
        });
        expect(extensions.some(extension => extension.key.startsWith('unknown:'))).toBe(false);
    });
});

// ─── sourceMatches ───

describe('sourceMatches', () => {
    it('matches canonical key directly', () => {
        expect(sourceMatches('polkadot-js', 'polkadot-js')).toBe(true);
    });

    it('matches legacy injection key after normalization', () => {
        expect(sourceMatches('@opentensor/bittensor-extension', 'bittensor-wallet')).toBe(true);
        // expect(sourceMatches('Crucible Wallet', 'crucible')).toBe(true); // TODO: re-enable with Crucible
        expect(sourceMatches('SubWallet', 'subwallet-js')).toBe(true);
        expect(sourceMatches('unknown:wallet.tao.app', 'taoapp-wallet')).toBe(true);
        expect(sourceMatches('taoxyz-wallet', 'taoxyz')).toBe(true);
    });

    it('does not match unrelated extensions', () => {
        expect(sourceMatches('polkadot-js', 'talisman')).toBe(false);
        expect(sourceMatches('crucible', 'bittensor-wallet')).toBe(false);
    });

    it('handles undefined source', () => {
        expect(sourceMatches(undefined, 'polkadot-js')).toBe(false);
    });
});

describe('getSilentExtensionInstance', () => {
    afterEach(() => {
        delete (window as any).injectedWeb3;
    });

    it('does not call enable/connect while resolving extension', () => {
        const enable = vi.fn();
        const connect = vi.fn();
        (window as any).injectedWeb3 = {
            talisman: { enable, connect },
        };

        const ext = getSilentExtensionInstance('talisman');

        expect(ext).toBeUndefined();
        expect(enable).not.toHaveBeenCalled();
        expect(connect).not.toHaveBeenCalled();
    });

    it('returns extension instance when raw injected object already has accounts API', () => {
        const get = vi.fn().mockResolvedValue([]);
        const injectedExtension = {
            accounts: { get },
            signer: {},
        };
        (window as any).injectedWeb3 = {
            talisman: injectedExtension,
        };

        const ext = getSilentExtensionInstance('talisman');

        expect(ext).toBe(injectedExtension);
    });

    it('uses resolvedKey for unknown provider keys', () => {
        const injectedExtension = {
            accounts: { get: vi.fn().mockResolvedValue([]) },
            signer: {},
        };
        (window as any).injectedWeb3 = {
            'wallet-x': injectedExtension,
        };

        const ext = getSilentExtensionInstance('unknown:wallet-x', 'wallet-x');

        expect(ext).toBe(injectedExtension);
    });
});
