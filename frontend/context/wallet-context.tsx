'use client';

import React, {
    createContext,
    useContext,
    useState,
    useEffect,
    useCallback,
    useRef,
    useMemo,
} from 'react';
import posthog from 'posthog-js';

import type {
    WalletContextType,
    WalletAccount,
    ProxyOptions,
    Web3Account,
    InjectedAccount,
    InjectedExtension,
    WalletExtensionStatus,
    SavedProxyDefinition,
    ConnectedWalletAccount,
} from '@/types/wallet';

import {
    clearExtensionInstance,
    clearExtensionInstances,
    connectExtension as connectExtensionService,
    detectExtensions,
    detectExtensionsWithRetry,
    getAccounts,
    getExtensionInstance,
    getSilentExtensionInstance,
    normalizeSource,
    setExtensionInstance,
    sourceMatches,
    subscribeAccounts,
} from '@/lib/wallet-extensions';

import { AccountSelectorModal } from '@/components/wallet/AccountSelectionDropdown';
import { ConnectWalletModal } from '@/components/wallet/ConnectWalletModal';
import { useLocalStorage } from '@/hooks/use-local-storage';

/** Create a stub Web3Account so account.signer.address never throws (backward compat) */
function stubSigner(address: string, name?: string): Web3Account {
    return {
        address,
        meta: { name: name ?? '' },
    } as Web3Account;
}

const defaultContextValue: WalletContextType = {
    isConnected: false,
    isLoading: false,
    accounts: [],
    selectedAccount: null,
    error: null,
    connect: async () => {},
    selectAccount: () => {},
    refreshConnection: async () => {},
    disconnect: () => {},
    disconnectAccount: () => {},
    addProxyAccount: () => {},
    removeProxyDefinition: () => {},
    removeAllProxies: () => {},
    savedProxies: [],
    openSelector: () => {},
    openModal: () => {},
    closeModal: () => {},
    modalOpen: false,
    extensions: [],
    connectExtension: async () => {},
    displayAddress: '',
    displayName: '',
};

const WalletContext = createContext<WalletContextType>(defaultContextValue);

const isBrowser = typeof window !== 'undefined';

const dbg = (...args: unknown[]) => {
    if (isBrowser && localStorage.getItem('__wdbg') === '1') {
        console.log('[W]', ...args);
    }
};

const isExpectedExtensionError = (e: unknown): boolean => {
    const msg = e instanceof Error ? e.message : String(e);
    return (
        msg.includes('disconnected port') ||
        msg.includes('Extension context invalidated') ||
        msg.includes('Receiving end does not exist') ||
        msg.includes('Could not establish connection') ||
        msg.includes('has not been authorized')
    );
};

// Extension error suppression is handled by an inline <script> in layout.tsx <head>
// that runs before any framework JS, ensuring Next.js dev overlay never sees these errors.

import {
    type SavedAccount,
    type SelectedAccountRef,
    getAccountSelectionKey,
    matchesSelectedAccountRef,
    migrateProxiesToSeparateStorage as migrateProxiesUtil,
    STORAGE_ACCOUNTS,
    STORAGE_PROXIES,
    MIGRATION_FLAG,
} from './wallet-context-utils';

export type { SavedAccount };

const STORAGE_ACTIVE = 'taoapp-selected-account';

function loadSavedProxies(): SavedProxyDefinition[] {
    if (!isBrowser) return [];
    try {
        const raw = localStorage.getItem(STORAGE_PROXIES);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/** Load saved (non-proxy) accounts from localStorage. Returns shell accounts with stub signers. */
function loadSavedAccounts(): ConnectedWalletAccount[] {
    if (!isBrowser) return [];
    migrateProxiesUtil();
    try {
        const raw = localStorage.getItem(STORAGE_ACCOUNTS);
        if (!raw) return [];
        const parsed: SavedAccount[] = JSON.parse(raw);
        if (!Array.isArray(parsed) || parsed.length === 0) return [];

        let migrated = false;
        const normalized = parsed
            .filter(s => !s.proxy)
            .map(s => {
                const source = normalizeSource(s.source);
                if (source !== (s.source ?? '')) migrated = true;
                return { ...s, source: source || s.source };
            });
        const sourceBySignerAddress = new Map<string, Set<string>>();
        for (const account of normalized) {
            if (account.source) {
                const existingSources =
                    sourceBySignerAddress.get(account.address) ?? new Set<string>();
                existingSources.add(account.source);
                sourceBySignerAddress.set(account.address, existingSources);
            }
        }
        const withInferredSources = normalized.map(account => {
            if (account.source) return account;
            const sourceCandidates = sourceBySignerAddress.get(account.signer);
            if (!sourceCandidates || sourceCandidates.size !== 1) return account;
            const inferredSource = Array.from(sourceCandidates)[0];
            migrated = true;
            return { ...account, source: inferredSource };
        });
        if (migrated) {
            localStorage.setItem(
                STORAGE_ACCOUNTS,
                JSON.stringify(
                    withInferredSources.map(({ address, name, signer, source, visible }) => ({
                        address,
                        name,
                        signer,
                        source,
                        ...(visible === false ? { visible: false } : {}),
                    }))
                )
            );
        }
        return withInferredSources.map(s => ({
            address: s.address,
            name: s.name,
            source: s.source,
            signer: stubSigner(s.signer, s.name),
            visible: s.visible !== false,
        }));
    } catch {
        return [];
    }
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
    // Start with empty accounts so server and client render the same tree during hydration.
    // Saved accounts are loaded in useEffect below (after mount).
    const [accounts, setAccounts] = useState<ConnectedWalletAccount[]>([]);
    const [extensions, setExtensions] = useState<WalletExtensionStatus[]>([]);
    const [modalOpen, setModalOpen] = useState(false);
    const [connecting, setConnecting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [successMsg, setSuccessMsg] = useState<string | null>(null);
    const [isSelectorOpen, setIsSelectorOpen] = useState(false);
    const [accountsHydrated, setAccountsHydrated] = useState(false);

    // Ref to always have the latest accounts for use in callbacks (avoids stale closures)
    const accountsRef = useRef<ConnectedWalletAccount[]>([]);
    useEffect(() => {
        accountsRef.current = accounts;
    }, [accounts]);

    // Ref to always have the latest extensions (avoids stale closure in connectExtension)
    const extensionsRef = useRef<WalletExtensionStatus[]>([]);
    useEffect(() => {
        extensionsRef.current = extensions;
    }, [extensions]);

    // Account subscriptions scoped to this provider instance (not module-level)
    const accountSubsRef = useRef(new Map<string, () => void>());

    const [savedAccounts, setSavedAccounts] = useLocalStorage<SavedAccount[]>(
        STORAGE_ACCOUNTS,
        [],
        {
            initializeWithValue: false,
        }
    );

    const [savedProxies, setSavedProxies] = useLocalStorage<SavedProxyDefinition[]>(
        STORAGE_PROXIES,
        [],
        {
            initializeWithValue: false,
        }
    );

    const [selectedAccountRef, setSelectedAccountRef] = useLocalStorage<SelectedAccountRef | null>(
        STORAGE_ACTIVE,
        null,
        { initializeWithValue: false }
    );

    // Ref for saved proxies to avoid stale closures
    const savedProxiesRef = useRef<SavedProxyDefinition[]>([]);
    useEffect(() => {
        savedProxiesRef.current = savedProxies;
    }, [savedProxies]);

    // Hydrate accounts from localStorage after mount (SSR-safe)
    useEffect(() => {
        if (!isBrowser) return;
        const saved = loadSavedAccounts();
        if (saved.length > 0) setAccounts(saved);
        setAccountsHydrated(true);
    }, []);

    const retryCancelRef = useRef<(() => void) | null>(null);
    const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** Bumps on auto-resync effect cleanup so in-flight async work does not apply after unmount / Strict Mode remount. */
    const autoResyncGenRef = useRef(0);

    const isConnected = accounts.some(a => !a.proxy && a.visible !== false);
    const isLoading = connecting;

    const selectedAccount = useMemo(() => {
        const connected = accounts.filter(a => !a.proxy && a.visible !== false);
        if (connected.length === 0) return null;
        if (!selectedAccountRef) return connected[0] ?? null;
        const match = accounts.find(acc => matchesSelectedAccountRef(acc, selectedAccountRef));
        if (!match || match.visible === false) return connected[0] ?? null;
        if (match.proxy) {
            const signerConnected = connected.some(a => a.address === match.signer.address);
            if (!signerConnected) return connected[0] ?? null;
        }
        return match;
    }, [accounts, selectedAccountRef]);

    const displayAddress = useMemo(() => {
        const addr = selectedAccount?.address;
        if (!addr) return '';
        return addr.slice(0, 6) + '...' + addr.slice(-4);
    }, [selectedAccount?.address]);

    const displayName = useMemo(() => {
        const acc = selectedAccount;
        if (!acc) return '';
        return acc.name || displayAddress;
    }, [selectedAccount, displayAddress]);

    /** Mark already-connected extensions in the status list. Uses accountsRef for fresh data. */
    const markConnectedExtensions = useCallback(() => {
        setExtensions(prev => {
            const currentAccounts = accountsRef.current.filter(a => !a.proxy);
            const byKey = new Map(prev.map(e => [e.key, { ...e, connected: false }]));
            for (const acc of currentAccounts) {
                const key = normalizeSource(acc.source);
                if (!key) continue;
                const ext = byKey.get(key);
                if (ext) ext.connected = true;
            }
            return Array.from(byKey.values());
        });
    }, []);

    const refreshExtensions = useCallback(() => {
        const next = detectExtensions();
        setExtensions(() => {
            const currentAccounts = accountsRef.current.filter(a => !a.proxy);
            const byKey = new Map(next.map(e => [e.key, e]));
            for (const acc of currentAccounts) {
                const key = normalizeSource(acc.source);
                if (!key) continue;
                const ext = byKey.get(key);
                if (ext) ext.connected = true;
            }
            return Array.from(byKey.values());
        });
    }, []);

    const refreshExtensionsWithRetry = useCallback(() => {
        if (retryCancelRef.current) retryCancelRef.current();
        retryCancelRef.current = detectExtensionsWithRetry(results => {
            setExtensions(() => {
                const currentAccounts = accountsRef.current.filter(a => !a.proxy);
                const byKey = new Map(results.map(e => [e.key, e]));
                for (const acc of currentAccounts) {
                    const key = normalizeSource(acc.source);
                    if (!key) continue;
                    const ext = byKey.get(key);
                    if (ext) ext.connected = true;
                }
                return Array.from(byKey.values());
            });
        });
        setTimeout(() => {
            if (retryCancelRef.current) {
                retryCancelRef.current();
                retryCancelRef.current = null;
            }
        }, 10000);
    }, []);

    /** Merge raw extension accounts into the provider-level accounts state.
     *  Proxy accounts are never touched here — they are managed by the proxy activation effect. */
    const syncAccounts = useCallback((extensionKey: string, rawAccounts: InjectedAccount[]) => {
        setAccounts(prev => {
            const proxies = prev.filter(a => !!a.proxy);
            const nonProxy = prev.filter(a => !a.proxy);

            const fromThisSource = nonProxy.filter(a => sourceMatches(a.source, extensionKey));
            const updated: ConnectedWalletAccount[] = [];
            const seenAddresses = new Set<string>();

            for (const raw of rawAccounts) {
                seenAddresses.add(raw.address);
                const existing = fromThisSource.find(e => e.address === raw.address);
                const stub = stubSigner(raw.address, raw.name);
                updated.push({
                    address: raw.address,
                    name: raw.name ?? '',
                    source: extensionKey,
                    signer: existing?.signer ?? stub,
                    visible: existing?.visible ?? true,
                });
            }
            const rest = nonProxy.filter(a => !sourceMatches(a.source, extensionKey));
            const merged = [...rest, ...updated];
            const withoutStale = merged.filter(
                a => !sourceMatches(a.source, extensionKey) || seenAddresses.has(a.address)
            );
            return [...withoutStale, ...proxies];
        });
    }, []);

    /** Subscribe to live account changes from an extension */
    const subscribeToExtension = useCallback(
        (extensionKey: string, ext: InjectedExtension) => {
            const subs = accountSubsRef.current;
            const existing = subs.get(extensionKey);
            if (existing) {
                try {
                    existing();
                } catch (e) {
                    if (!isExpectedExtensionError(e))
                        console.warn('[Wallet] Unsubscribe failed', e);
                }
                subs.delete(extensionKey);
            }
            const unsub = subscribeAccounts(ext, rawAccounts => {
                syncAccounts(extensionKey, rawAccounts);
                markConnectedExtensions();
            });
            subs.set(extensionKey, unsub);
        },
        [syncAccounts, markConnectedExtensions]
    );

    const disconnectExtension = useCallback(
        (extensionKey: string) => {
            const subs = accountSubsRef.current;
            const unsub = subs.get(extensionKey);
            if (unsub) {
                try {
                    unsub();
                } catch (e) {
                    if (!isExpectedExtensionError(e))
                        console.warn('[Wallet] Unsubscribe failed', e);
                }
                subs.delete(extensionKey);
            }
            clearExtensionInstance(extensionKey);

            const nextAccounts = accountsRef.current.filter(
                a => !!a.proxy || !sourceMatches(a.source, extensionKey)
            );
            accountsRef.current = nextAccounts;
            setAccounts(nextAccounts);

            setSelectedAccountRef(prev => {
                if (!prev || prev.proxy) return prev;
                if (sourceMatches(prev.source, extensionKey)) return null;
                return prev;
            });

            // Re-scan providers and derive `connected` from the account list we just applied.
            // Do not call refreshExtensions() here: it reads accountsRef only after the accounts
            // effect runs, so it would still see pre-disconnect accounts and mark connected: true.
            const detected = detectExtensions();
            const nonProxy = nextAccounts.filter(a => !a.proxy);
            setExtensions(() => {
                const byKey = new Map(detected.map(e => [e.key, e]));
                for (const acc of nonProxy) {
                    const key = normalizeSource(acc.source);
                    if (!key) continue;
                    const ext = byKey.get(key);
                    if (ext) ext.connected = true;
                }
                return Array.from(byKey.values());
            });
        },
        [setSelectedAccountRef]
    );

    /** Connect to a specific wallet extension. Opens the extension popup for authorization. */
    const connectExtension = useCallback(
        async (extensionKey: string) => {
            if (!isBrowser) return;
            setConnecting(true);
            setError(null);
            try {
                // Read from ref to always get the latest extensions list
                const extStatus = extensionsRef.current.find(e => e.key === extensionKey);
                const resolvedKey = extStatus?._resolvedKey ?? null;
                const ext = await connectExtensionService(extensionKey, resolvedKey);
                const rawAccounts = await getAccounts(ext);
                if (rawAccounts.length === 0) {
                    setError('No accounts found. Create or import an account first.');
                    return;
                }
                setExtensionInstance(extensionKey, ext);
                subscribeToExtension(extensionKey, ext);
                syncAccounts(extensionKey, rawAccounts);
                setExtensions(prev =>
                    prev.map(e =>
                        e.key === extensionKey ? { ...e, connected: true, connectable: true } : e
                    )
                );
                setSelectedAccountRef(prev => {
                    if (prev) return prev;
                    const first = rawAccounts[0];
                    if (!first) return null;
                    return {
                        address: first.address,
                        name: first.name ?? '',
                        proxy: undefined,
                        signerAddress: first.address,
                        source: extensionKey,
                        visible: true,
                    };
                });
                setSuccessMsg(
                    `${rawAccounts.length} account(s) synced from ${extStatus?.name ?? extensionKey}`
                );
                setTimeout(() => setSuccessMsg(null), 3000);
                const first = rawAccounts[0];
                if (first) {
                    posthog.identify(first.address, {
                        wallet_address: first.address,
                        wallet_name: first.name ?? '',
                    });
                    posthog.capture('wallet_connected', {
                        wallet_address: first.address,
                        wallet_name: first.name ?? '',
                        accounts_count: rawAccounts.length,
                    });
                }
            } catch (e: unknown) {
                const msg = e instanceof Error ? e.message : String(e);
                setError(msg || 'Failed to connect.');
            } finally {
                setConnecting(false);
            }
        },
        [subscribeToExtension, syncAccounts, setSelectedAccountRef]
    );

    /** Open the Connect Wallet modal (scans for extensions with retry). */
    const openModal = useCallback(() => {
        setError(null);
        setSuccessMsg(null);
        refreshExtensionsWithRetry();
        setModalOpen(true);
    }, [refreshExtensionsWithRetry]);

    const closeModal = useCallback(() => {
        setModalOpen(false);
        setError(null);
        setSuccessMsg(null);
        setConnecting(false);
        if (retryCancelRef.current) {
            retryCancelRef.current();
            retryCancelRef.current = null;
        }
    }, []);

    /**
     * Open the wallet connection modal.
     * Note: this does NOT auto-connect. The user must choose an extension in the modal.
     */
    const connect = useCallback(async () => {
        openModal();
    }, [openModal]);

    const refreshConnection = useCallback(async () => {
        if (!isBrowser) return;
        setError(null);
        const currentAccounts = accountsRef.current;
        const sources = Array.from(
            new Set(
                currentAccounts
                    .filter(a => !a.proxy)
                    .map(a => a.source)
                    .filter(Boolean)
            )
        ) as string[];
        for (const key of sources) {
            const ext = getExtensionInstance(key);
            if (ext) {
                try {
                    const raw = await getAccounts(ext);
                    syncAccounts(key, raw);
                } catch (e) {
                    if (!isExpectedExtensionError(e))
                        console.warn('[Wallet] refresh accounts failed', e);
                }
            }
        }
        refreshExtensions();
    }, [syncAccounts, refreshExtensions]);

    const selectAccount = useCallback(
        (account: WalletAccount) => {
            if (!isBrowser) return;
            setSelectedAccountRef({
                address: account.address,
                name: account.name ?? '',
                proxy: account.proxy,
                signerAddress: account.signer.address,
                source: account.source,
            });
        },
        [setSelectedAccountRef]
    );

    const toggleAccountVisibility = useCallback(
        (account: ConnectedWalletAccount) => {
            const key = getAccountSelectionKey(account);
            setAccounts(prev =>
                prev.map(a =>
                    getAccountSelectionKey(a) === key ? { ...a, visible: !a.visible } : a
                )
            );
            setSelectedAccountRef(prev => {
                if (prev && matchesSelectedAccountRef(account, prev)) return null;
                return prev;
            });
            refreshExtensions();
        },
        [setSelectedAccountRef, refreshExtensions]
    );

    const disconnectAll = useCallback(() => {
        posthog.capture('wallet_disconnected');
        posthog.reset();
        const subs = accountSubsRef.current;
        for (const unsub of Array.from(subs.values())) {
            try {
                unsub();
            } catch (e) {
                if (!isExpectedExtensionError(e)) console.warn('[Wallet] Unsubscribe failed', e);
            }
        }
        subs.clear();
        clearExtensionInstances();
        setAccounts([]);
        setSelectedAccountRef(null);
        setError(null);
        setSuccessMsg(null);
        setSavedAccounts([]);
        // Proxy definitions are intentionally preserved — they will reactivate
        // when the user reconnects an extension containing the signer.
        refreshExtensions();
        fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
    }, [setSelectedAccountRef, setSavedAccounts, refreshExtensions]);

    const disconnect = disconnectAll;

    const addProxyAccount = useCallback(
        (proxyAccount: WalletAccount) => {
            if (!isBrowser || !proxyAccount.proxy) return;

            const signerAddr = proxyAccount.signer?.address;
            if (!signerAddr) return;
            const signerConnected = accountsRef.current.some(
                a => !a.proxy && a.address === signerAddr && a.source
            );
            if (!signerConnected) {
                console.warn('[Wallet] addProxyAccount: signer not connected, skipping');
                return;
            }

            // Persist to proxy-specific storage
            setSavedProxies(prev => {
                const def: SavedProxyDefinition = {
                    address: proxyAccount.address,
                    signerAddress: proxyAccount.signer.address,
                    name: proxyAccount.name ?? '',
                    proxyType: proxyAccount.proxy!.forceProxyType || 'Any',
                    delay: proxyAccount.proxy!.delay ?? 0,
                };
                const dup = prev.some(
                    d =>
                        d.address === def.address &&
                        d.signerAddress === def.signerAddress &&
                        d.proxyType === def.proxyType &&
                        d.delay === def.delay
                );
                return dup ? prev : [...prev, def];
            });

            // Add to runtime accounts immediately
            setAccounts(prev => [...prev, { ...proxyAccount }]);
            selectAccount(proxyAccount);
        },
        [selectAccount, setSavedProxies]
    );

    const removeProxyDefinition = useCallback(
        (address: string, signerAddress: string, proxyType: string, delay: number) => {
            setSavedProxies(prev =>
                prev.filter(
                    d =>
                        !(
                            d.address === address &&
                            d.signerAddress === signerAddress &&
                            d.proxyType === proxyType &&
                            d.delay === delay
                        )
                )
            );
        },
        [setSavedProxies]
    );

    const removeAllProxies = useCallback(() => {
        setSavedProxies([]);
        const firstConnected = accountsRef.current.find(a => !a.proxy);
        if (firstConnected) {
            selectAccount(firstConnected);
        } else {
            setSelectedAccountRef(null);
        }
    }, [setSavedProxies, selectAccount, setSelectedAccountRef]);

    // Debounced persistence: write only non-proxy accounts to localStorage.
    // Proxy definitions are persisted separately via setSavedProxies in addProxyAccount.
    useEffect(() => {
        if (!isBrowser) return;

        if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
        persistTimerRef.current = setTimeout(() => {
            const toSave: SavedAccount[] = accounts
                .filter(a => !a.proxy)
                .map(a => {
                    const row: SavedAccount = {
                        address: a.address,
                        name: a.name ?? '',
                        signer: a.signer.address,
                        source: a.source,
                    };
                    if (a.visible === false) row.visible = false;
                    return row;
                });
            setSavedAccounts(toSave);
        }, 300);

        return () => {
            if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
        };
    }, [accounts, setSavedAccounts]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            if (retryCancelRef.current) {
                retryCancelRef.current();
                retryCancelRef.current = null;
            }
            if (persistTimerRef.current) {
                clearTimeout(persistTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        if (!isBrowser || !modalOpen) return;
        markConnectedExtensions();
    }, [modalOpen, accounts, markConnectedExtensions]);

    useEffect(() => {
        if (!isBrowser || !accountsHydrated) return;

        const sources = Array.from(
            new Set(
                accountsRef.current.map(account => normalizeSource(account.source)).filter(Boolean)
            )
        ) as string[];
        if (sources.length === 0) return;

        const myGen = ++autoResyncGenRef.current;
        let cancelled = false;

        const detected = detectExtensions();
        const extensionsByKey = new Map(detected.map(extension => [extension.key, extension]));

        const autoResubscribe = async () => {
            for (const sourceKey of sources) {
                if (cancelled || myGen !== autoResyncGenRef.current) return;
                if (accountSubsRef.current.has(sourceKey)) continue;
                try {
                    const extensionStatus = extensionsByKey.get(sourceKey);
                    const resolvedKey = extensionStatus?._resolvedKey ?? null;
                    let ext =
                        getExtensionInstance(sourceKey) ??
                        getSilentExtensionInstance(sourceKey, resolvedKey);
                    // Injected providers (enable/connect) are not InjectedExtension-shaped until
                    // enable() resolves — silent lookup almost always misses after a full reload.
                    if (!ext) {
                        try {
                            ext = await connectExtensionService(sourceKey, resolvedKey);
                        } catch (error) {
                            dbg('auto resubscribe connect skipped', sourceKey, error);
                            continue;
                        }
                    }
                    if (cancelled || myGen !== autoResyncGenRef.current) return;
                    setExtensionInstance(sourceKey, ext);
                    if (resolvedKey && resolvedKey !== sourceKey) {
                        setExtensionInstance(resolvedKey, ext);
                    }
                    subscribeToExtension(sourceKey, ext);
                    const rawAccounts = await getAccounts(ext);
                    if (cancelled || myGen !== autoResyncGenRef.current) return;
                    syncAccounts(sourceKey, rawAccounts);
                } catch (error) {
                    dbg('auto resubscribe skipped', sourceKey, error);
                }
            }
            if (!cancelled && myGen === autoResyncGenRef.current) {
                refreshExtensions();
            }
        };

        void autoResubscribe();

        return () => {
            cancelled = true;
            autoResyncGenRef.current++;
        };
    }, [accountsHydrated, refreshExtensions, subscribeToExtension, syncAccounts]);

    const directAccountsSignature = useMemo(
        () =>
            accounts
                .filter(a => !a.proxy)
                .map(a => `${a.address}|${a.source}`)
                .sort()
                .join(','),
        [accounts]
    );

    // Proxy activation: materialize all saved proxy definitions into accounts.
    // If the signer is connected, use its real signer object; otherwise use a stub
    // so the proxy still appears in the list (disabled state, handled by UI).
    useEffect(() => {
        if (!isBrowser) return;
        const proxies = savedProxiesRef.current;
        if (!proxies || proxies.length === 0) {
            setAccounts(prev => {
                const withoutProxies = prev.filter(a => !a.proxy);
                return withoutProxies.length === prev.length ? prev : withoutProxies;
            });
            return;
        }

        const directAccounts = accountsRef.current.filter(a => !a.proxy);

        const activeProxies: WalletAccount[] = [];
        for (const def of proxies) {
            const signer = directAccounts.find(a => a.address === def.signerAddress);
            activeProxies.push({
                address: def.address,
                name: def.name,
                source: signer?.source,
                signer: signer?.signer ?? stubSigner(def.signerAddress),
                proxy: { forceProxyType: def.proxyType, delay: def.delay },
            });
        }

        setAccounts(prev => {
            const nonProxy = prev.filter(a => !a.proxy);
            const prevKeys = new Set(
                prev
                    .filter(a => a.proxy)
                    .map(
                        a =>
                            `${a.address}:${a.signer.address}:${a.proxy!.forceProxyType}:${a.proxy!.delay}`
                    )
            );
            const nextKeys = new Set(
                activeProxies.map(
                    a =>
                        `${a.address}:${a.signer.address}:${a.proxy!.forceProxyType}:${a.proxy!.delay}`
                )
            );

            // Skip update if the proxy set hasn't changed
            if (
                prevKeys.size === nextKeys.size &&
                Array.from(prevKeys).every(k => nextKeys.has(k))
            ) {
                return prev;
            }

            return [...nonProxy, ...activeProxies];
        });
    }, [directAccountsSignature, savedProxies]);

    // Persist latest state synchronously on page unload to avoid losing
    // freshly added accounts when closing the tab before debounce fires.
    useEffect(() => {
        if (!isBrowser) return;
        const flushAccounts = () => {
            try {
                const toSave: SavedAccount[] = accountsRef.current
                    .filter(a => !a.proxy)
                    .map(a => {
                        const row: SavedAccount = {
                            address: a.address,
                            name: a.name ?? '',
                            signer: a.signer.address,
                            source: a.source,
                        };
                        if (a.visible === false) row.visible = false;
                        return row;
                    });
                localStorage.setItem(STORAGE_ACCOUNTS, JSON.stringify(toSave));
            } catch {
                // no-op
            }
        };

        window.addEventListener('pagehide', flushAccounts);
        return () => {
            window.removeEventListener('pagehide', flushAccounts);
            flushAccounts();
        };
    }, []);

    const visibleAccounts = useMemo(() => {
        return accounts.filter(a => a.visible !== false);
    }, [accounts]);

    const value = useMemo<WalletContextType>(
        () => ({
            accounts: visibleAccounts,
            selectedAccount,
            error,
            isConnected,
            isLoading,
            connect,
            selectAccount,
            refreshConnection,
            disconnect,
            disconnectAccount: toggleAccountVisibility,
            addProxyAccount,
            removeProxyDefinition,
            removeAllProxies,
            savedProxies,
            openSelector: () => setIsSelectorOpen(true),
            openModal,
            closeModal,
            modalOpen,
            extensions,
            connectExtension,
            displayAddress,
            displayName,
        }),
        [
            visibleAccounts,
            selectedAccount,
            error,
            isConnected,
            isLoading,
            connect,
            selectAccount,
            refreshConnection,
            disconnect,
            toggleAccountVisibility,
            addProxyAccount,
            removeProxyDefinition,
            removeAllProxies,
            savedProxies,
            openModal,
            closeModal,
            modalOpen,
            extensions,
            connectExtension,
            displayAddress,
            displayName,
        ]
    );

    return (
        <WalletContext.Provider value={value}>
            {children}
            <AccountSelectorModal
                isOpen={isSelectorOpen}
                accounts={visibleAccounts}
                onSelectAccount={selectAccount}
                onClose={() => setIsSelectorOpen(false)}
            />
            <ConnectWalletModal
                open={modalOpen}
                onClose={closeModal}
                extensions={extensions}
                connecting={connecting}
                onConnect={connectExtension}
                accounts={accounts.filter(a => !a.proxy)}
                activeAccount={selectedAccount}
                onSelectAccount={selectAccount}
                toggleAccountVisibility={toggleAccountVisibility}
                onDisconnectAll={disconnectAll}
                error={error}
                successMsg={successMsg}
                onDisconnectExtension={disconnectExtension}
            />
        </WalletContext.Provider>
    );
}

export function useWallet() {
    const context = useContext(WalletContext);
    if (!context) {
        throw new Error('useWallet must be used within a WalletProvider');
    }
    return context;
}
