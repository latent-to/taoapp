import type { InjectedAccountWithMeta } from '@polkadot/extension-inject/types';

export type Web3Account = InjectedAccountWithMeta;

// --- Raw extension API types (window.injectedWeb3) ---
export interface InjectedAccount {
    address: string;
    name?: string;
    genesisHash?: string | null;
    type?: string;
}

export interface InjectedExtension {
    accounts: {
        get(): Promise<InjectedAccount[]>;
        subscribe?(cb: (accounts: InjectedAccount[]) => void): () => void;
    };
    signer: unknown;
}

export interface InjectedProvider {
    enable?(appName: string): Promise<InjectedExtension>;
    connect?(appName: string): Promise<InjectedExtension>;
    version?: string;
}

export interface WalletExtensionMeta {
    key: string;
    injectionKeys: string[];
    name: string;
    description: string;
    installUrl: string;
}

export interface WalletExtensionStatus extends WalletExtensionMeta {
    detected: boolean;
    /** Extension is detected AND has enable()/connect() — ready to connect */
    connectable: boolean;
    connected: boolean;
    accounts: InjectedAccount[];
    _resolvedKey?: string | null;
}

export interface WalletAccount {
    address: string;
    name?: string;
    source?: string; // canonical extension key
    signer: Web3Account; // the signer object from the wallet extension
    proxy?: ProxyOptions;
}

export interface ConnectedWalletAccount extends WalletAccount {
    visible?: boolean;
}

export interface WalletState {
    accounts: WalletAccount[];
    selectedAccount: WalletAccount | null;
    error: string | null;
    isConnected: boolean;
    isLoading: boolean;
}

export interface ProxyOptions {
    delay?: number;
    forceProxyType?: string;
}

export interface SavedProxyDefinition {
    address: string;
    signerAddress: string;
    name: string;
    proxyType: string;
    delay: number;
}

export interface WalletContextType extends WalletState {
    connect: () => Promise<void>;
    openSelector: () => void;
    selectAccount: (account: WalletAccount) => void;
    refreshConnection: () => Promise<void>;
    disconnect: () => void;
    disconnectAccount: (account: WalletAccount) => void;
    addProxyAccount: (proxyAccount: WalletAccount) => void;
    removeProxyDefinition: (
        address: string,
        signerAddress: string,
        proxyType: string,
        delay: number
    ) => void;
    removeAllProxies: () => void;
    savedProxies: SavedProxyDefinition[];
    openModal: () => void;
    closeModal: () => void;
    modalOpen: boolean;
    extensions: WalletExtensionStatus[];
    connectExtension: (extensionKey: string) => Promise<void>;
    displayAddress: string;
    displayName: string;
}

declare global {
    interface Window {
        injectedWeb3?: Record<string, InjectedProvider>;
    }
}
