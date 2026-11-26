import type {
    ConnectedWalletAccount,
    ProxyOptions,
    SavedProxyDefinition,
    WalletAccount,
} from '@/types/wallet';
import { normalizeSource } from '@/lib/wallet-extensions';

export interface SavedAccount {
    address: string;
    name: string;
    proxy?: ProxyOptions;
    signer: string;
    source?: string;
    /** When false, account is hidden from the main list until toggled. Omitted/true = visible. */
    visible?: boolean;
}

export interface SelectedAccountRef {
    address: string;
    name: string;
    proxy?: ProxyOptions;
    signerAddress: string;
    source?: string;
}

export function getAccountSelectionKey(account: WalletAccount): string {
    if (account.proxy) {
        return `${account.address}::${account.signer.address}:${account.proxy.forceProxyType ?? ''}:${account.proxy.delay ?? ''}`;
    }
    return `${account.address}:${account.source ?? ''}:${account.signer.address}::`;
}

export function matchesSelectedAccountRef(
    account: WalletAccount,
    selectedRef: SelectedAccountRef
): boolean {
    if (account.proxy || selectedRef.proxy) {
        return (
            account.address === selectedRef.address &&
            account.signer.address === selectedRef.signerAddress &&
            account.proxy?.forceProxyType === selectedRef.proxy?.forceProxyType &&
            account.proxy?.delay === selectedRef.proxy?.delay
        );
    }
    const sourceMatchesRef = selectedRef.source
        ? normalizeSource(account.source) === normalizeSource(selectedRef.source)
        : true;
    return (
        account.address === selectedRef.address &&
        account.signer.address === selectedRef.signerAddress &&
        sourceMatchesRef
    );
}

export function resolveSelectedAccount(
    accounts: ConnectedWalletAccount[],
    selectedAccountRef: SelectedAccountRef | null
): ConnectedWalletAccount | null {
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
}

const STORAGE_ACCOUNTS = 'taoapp-saved-accounts';
const STORAGE_PROXIES = 'taoapp-saved-proxy-accounts';
const MIGRATION_FLAG = 'taoapp-proxy-migration-v1';

export function migrateProxiesToSeparateStorage(): void {
    if (typeof window === 'undefined') return;
    if (localStorage.getItem(MIGRATION_FLAG)) return;
    try {
        const raw = localStorage.getItem(STORAGE_ACCOUNTS);
        if (!raw) {
            localStorage.setItem(MIGRATION_FLAG, '1');
            return;
        }
        const parsed: SavedAccount[] = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            localStorage.setItem(MIGRATION_FLAG, '1');
            return;
        }

        const proxyRecords = parsed.filter(a => a.proxy);
        const directRecords = parsed.filter(a => !a.proxy);

        if (proxyRecords.length > 0) {
            const existing: SavedProxyDefinition[] = (() => {
                try {
                    const r = localStorage.getItem(STORAGE_PROXIES);
                    return r ? JSON.parse(r) : [];
                } catch {
                    return [];
                }
            })();

            const migrated: SavedProxyDefinition[] = proxyRecords.map(p => ({
                address: p.address,
                signerAddress: p.signer,
                name: p.name,
                proxyType: p.proxy!.forceProxyType || 'Any',
                delay: p.proxy!.delay ?? 0,
            }));

            const deduped = [...existing];
            for (const m of migrated) {
                const dup = deduped.some(
                    d =>
                        d.address === m.address &&
                        d.signerAddress === m.signerAddress &&
                        d.proxyType === m.proxyType &&
                        d.delay === m.delay
                );
                if (!dup) deduped.push(m);
            }

            localStorage.setItem(STORAGE_PROXIES, JSON.stringify(deduped));
            localStorage.setItem(STORAGE_ACCOUNTS, JSON.stringify(directRecords));
        }
    } catch {
        // best-effort
    }
    localStorage.setItem(MIGRATION_FLAG, '1');
}

export { STORAGE_ACCOUNTS, STORAGE_PROXIES, MIGRATION_FLAG };
