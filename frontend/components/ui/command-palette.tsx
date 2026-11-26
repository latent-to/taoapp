import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
    FiSearch,
    FiHash,
    FiArrowRight,
    FiLoader,
    FiChevronRight,
    FiActivity,
} from 'react-icons/fi';
import { cn } from '@/lib/utils';
import { parseFullTransactionHash, parseIntegerParam } from '@/lib/extrinsic-params';
import { SAVANT_ENABLED, TAO_APP_PARENT_HOTKEY, TAO_APP_VALIDATORS, U16MAX } from '@/lib/constants';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { AddressAvatar } from '@/components/ui/address-avatar';
import { searchAddressLabels, type AddressLabel } from '@/lib/address-labels';
import { useSubnetIdentities } from '@/hooks/use-subnet-identities';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { SubnetScreenerItem } from '@/types';

interface SearchResult {
    id: string;
    title: string;
    description: string;
    address?: string;
    href: string;
    icon: React.ReactNode;
    type: 'block' | 'subnet' | 'address' | 'page' | 'extrinsic' | 'event' | 'validator';
}

interface CommandPaletteProps {
    isOpen: boolean;
    onClose: () => void;
    subnets?: SubnetScreenerItem[];
}

const EMPTY_SUBNETS: SubnetScreenerItem[] = [];

type Page = { name: string; href: string; description: string; aliases?: string[] };

const PAGES: Page[] = [
    { name: 'Subnets', href: '/explorer', description: 'Subnet statistics screener' },
    { name: 'Metrics', href: '/metrics', description: 'View TAO network metrics' },
    ...(SAVANT_ENABLED
        ? [{ name: 'Savant', href: '/savant', description: 'AI MCP assistant' }]
        : []),
    {
        name: 'Blocks',
        href: '/blocks',
        description: 'View the latest blocks on the Bittensor network',
    },
    {
        name: 'Baskets',
        href: '/baskets',
        description: 'Browse validator beta baskets: NAV, performance, holdings',
    },
    {
        name: 'Validators',
        href: '/validators',
        description: 'View validator identities on the Bittensor network',
    },
    {
        name: 'My Validators',
        href: '/my-validators',
        description: 'Manage your own hotkeys: status, registration, child hotkeys',
    },
    { name: 'Pareto', href: '/pareto', description: 'The way of life' },
    { name: 'Halvings', href: '/tokenomics', description: 'View tokenomics information' },
    { name: 'Compare', href: '/compare', description: 'Compare subnets performance & metrics' },
    {
        name: 'Charts',
        href: '/charts',
        description: 'TAO price across markets',
        aliases: ['charts', 'chart', 'tradingview', 'tao/usdt', 'tao/btc'],
    },
    { name: 'Portfolio', href: '/portfolio', description: 'Wallet portfolio view' },
    { name: 'Wallet', href: '/wallet', description: 'Manage wallets' },
    { name: 'Bridge', href: '/bridge', description: 'Bridge tokens between chains' },
    { name: 'Map', href: '/map', description: 'Visualize the address network graph' },
    { name: 'Runtime', href: '/runtime', description: 'View runtime information' },
    { name: 'Alerts', href: '/alerts', description: 'Price alerts and notifications' },
    {
        name: 'API Dashboard',
        href: '/developer',
        description: 'API pricing, keys, and developer tools',
    },
    {
        name: 'Transfer Alpha',
        href: '/transfer-alpha',
        description: 'Transfer subnet tokens',
        aliases: ['move', 'move stake', 'move alpha', 'transfer stake'],
    },
    {
        name: 'Subnet Identity Tool',
        href: '/subnet-admin/identity',
        description: 'Set your subnet identity and About page on chain',
    },
    {
        name: 'Coldkey Identity Tool',
        href: '/subnet-admin/coldkey',
        description: 'Set the on-chain identity for your coldkey',
    },
    {
        name: 'LearnBittensor',
        href: 'https://learnbittensor.org/',
        description: 'Discover with digestable content',
    },
    {
        name: 'Bittensor Docs',
        href: 'https://docs.learnbittensor.org/',
        description: 'Official documentation',
    },
    {
        name: 'API',
        href: 'https://api.tao.app/docs',
        description: 'API reference and documentation',
    },
    { name: 'ToS', href: '/tos', description: 'Terms of Service' },
];

function isBlockNumber(input: string): boolean {
    const num = parseInt(input, 10);
    return !isNaN(num) && num >= 0 && num.toString() === input;
}

function isSubnetId(input: string): boolean {
    const num = parseInt(input, 10);
    return !isNaN(num) && num >= 0 && num <= 128 && num.toString() === input;
}

function isAddress(input: string): boolean {
    return input.length === 48 && input.startsWith('5') && /^[a-zA-Z0-9]+$/.test(input);
}

function isTaoAppQuery(query: string): boolean {
    return query === 'tao.app' || query === 'tao app';
}

/** Child hotkeys share the TAO.app identity; only the parent is a search destination. */
function isTaoAppChildLabel(item: AddressLabel): boolean {
    return (
        item.address !== TAO_APP_PARENT_HOTKEY &&
        (TAO_APP_VALIDATORS.includes(item.address) ||
            (item.kind === 'validator' && isTaoAppQuery(item.label.trim().toLowerCase())))
    );
}

function validatorResult(hotkey: string, name: string): SearchResult {
    const title = name.trim() || 'Validator';
    return {
        id: `validator-${hotkey}`,
        title,
        address: hotkey,
        description: 'Validator identity · View validator',
        href: `/validator/${hotkey}`,
        icon: <AddressAvatar address={hotkey} size={16} />,
        type: 'validator',
    };
}

/** Where a label match leads and how the row explains itself, by label kind. */
function describeLabelResult(item: AddressLabel): { description: string; href: string } {
    switch (item.kind) {
        case 'validator':
            return {
                description: 'Validator identity · View validator',
                href: `/validator/${item.address}`,
            };
        case 'subnet_owner': {
            const subnet = item.netuid >= 0 ? `Subnet ${item.netuid}` : 'Subnet';
            // The view labels the owner's hotkey too; that one is a validator page.
            return item.source === 'subnet_owner_hotkey'
                ? {
                      description: `${subnet} owner hotkey · View validator`,
                      href: `/validator/${item.address}`,
                  }
                : {
                      description: `${subnet} owner · View portfolio`,
                      href: `/portfolio/${item.address}`,
                  };
        }
        case 'identity':
            return {
                description: 'On-chain identity · View portfolio',
                href: `/portfolio/${item.address}`,
            };
        default:
            return {
                description: 'Public address label · View portfolio',
                href: `/portfolio/${item.address}`,
            };
    }
}

/** The subnet logo when the address owns a subnet, else the label's logo or identicon. */
function addressIcon(address: string, label: AddressLabel | undefined, netuid: number | undefined) {
    const avatar = <AddressAvatar address={address} label={label} size={16} />;
    return netuid === undefined ? (
        avatar
    ) : (
        <SubnetLogo netuid={netuid} size="sm" fallback={avatar} />
    );
}

export function CommandPalette({ isOpen, onClose, subnets = EMPTY_SUBNETS }: CommandPaletteProps) {
    const [query, setQuery] = useState('');
    const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
    const [isNavigating, setIsNavigating] = useState(false);
    const router = useRouter();
    const inputRef = useRef<HTMLInputElement>(null);
    const showSyntaxHint = /^\d+(-\d*)?$/.test(query.trim());

    const { api } = useSubtensorApi();
    const { getIdentity } = useSubnetIdentities();
    const [identityNames, setIdentityNames] = useState<Record<number, string | null>>({});
    const [labelSearch, setLabelSearch] = useState<{
        query: string;
        labels: AddressLabel[];
        error?: boolean;
    }>({ query: '', labels: [] });
    const [labelsLoading, setLabelsLoading] = useState(false);

    useEffect(() => {
        if (!isOpen || !api) return;
        let cancelled = false;
        void Promise.all(
            subnets.map(async subnet => {
                const identity = await getIdentity(api, subnet.netuid);
                return [
                    subnet.netuid,
                    identity === undefined ? undefined : identity?.subnetName?.trim() || null,
                ] as const;
            })
        ).then(entries => {
            if (!cancelled)
                setIdentityNames(
                    Object.fromEntries(
                        entries.filter(
                            (entry): entry is readonly [number, string | null] =>
                                entry[1] !== undefined
                        )
                    )
                );
        });
        return () => {
            cancelled = true;
        };
    }, [isOpen, api, subnets, getIdentity]);

    const identitySubnets = useMemo(
        () =>
            subnets.map(subnet => ({
                ...subnet,
                subnet_name:
                    identityNames[subnet.netuid] || subnet.subnet_name || `Subnet ${subnet.netuid}`,
            })),
        [subnets, identityNames]
    );

    useEffect(() => {
        const trimmed = query.trim();
        if (!isOpen || trimmed.length < 2 || trimmed.length > 80) {
            setLabelsLoading(false);
            return;
        }
        const controller = new AbortController();
        setLabelsLoading(true);
        const timeout = setTimeout(() => {
            void searchAddressLabels(trimmed, controller.signal)
                .then(labels => {
                    if (!controller.signal.aborted) setLabelSearch({ query: trimmed, labels });
                })
                .catch(() => {
                    if (!controller.signal.aborted)
                        setLabelSearch({ query: trimmed, labels: [], error: true });
                })
                .finally(() => {
                    if (!controller.signal.aborted) setLabelsLoading(false);
                });
        }, 250);
        return () => {
            clearTimeout(timeout);
            controller.abort();
        };
    }, [isOpen, query]);

    const searchResults = useMemo<SearchResult[]>(() => {
        if (!query.trim()) {
            return PAGES.slice(0, 6).map(page => ({
                id: `page-${page.href}`,
                title: page.name,
                description: page.description,
                href: page.href,
                icon: <FiArrowRight size={16} />,
                type: 'page' as const,
            }));
        }

        const results: SearchResult[] = [];
        const trimmedQuery = query.trim();

        const publishedLabels = labelSearch.query === trimmedQuery ? labelSearch.labels : [];
        const publishedByAddress = new Map(publishedLabels.map(item => [item.address, item]));

        // A pasted address always opens its portfolio first, even when it owns subnets.
        if (isAddress(trimmedQuery)) {
            const subnet = identitySubnets.find(
                subnet =>
                    subnet.owner_coldkey === trimmedQuery || subnet.owner_hotkey === trimmedQuery
            );
            const label = publishedByAddress.get(trimmedQuery);
            results.push({
                id: `address-${trimmedQuery}`,
                title: label?.label || subnet?.subnet_name || 'Address',
                address: trimmedQuery,
                description: subnet
                    ? `Subnet ${subnet.netuid} owner address · View portfolio`
                    : 'View wallet portfolio',
                href: `/portfolio/${trimmedQuery}`,
                icon: addressIcon(trimmedQuery, label, subnet?.netuid),
                type: 'address',
            });
        }

        const matchedSubnets = identitySubnets
            .filter(subnet =>
                isSubnetId(trimmedQuery)
                    ? subnet.netuid === Number(trimmedQuery)
                    : subnet.subnet_name.toLowerCase().includes(trimmedQuery.toLowerCase()) ||
                      subnet.owner_coldkey === trimmedQuery ||
                      subnet.owner_hotkey === trimmedQuery
            )
            .sort(
                (a, b) =>
                    Number(b.subnet_name.toLowerCase() === trimmedQuery.toLowerCase()) -
                    Number(a.subnet_name.toLowerCase() === trimmedQuery.toLowerCase())
            )
            .slice(0, 3);

        results.push(
            ...matchedSubnets.map(subnet => ({
                id: `subnet-${subnet.netuid}`,
                title: subnet.subnet_name,
                description: `Subnet ${subnet.netuid} · View subnet`,
                href: `/subnets/${subnet.netuid}`,
                icon: <SubnetLogo netuid={subnet.netuid} size="sm" />,
                type: 'subnet' as const,
            }))
        );

        if (isSubnetId(trimmedQuery) && matchedSubnets.length === 0) {
            const netuid = Number(trimmedQuery);
            results.push({
                id: `subnet-${netuid}`,
                title: `Subnet ${netuid}`,
                description: `Subnet ${netuid} · View subnet`,
                href: `/subnets/${netuid}`,
                icon: <SubnetLogo netuid={netuid} size="sm" />,
                type: 'subnet',
            });
        }

        // 3. Check for block number
        if (isBlockNumber(trimmedQuery)) {
            results.push({
                id: 'block',
                title: `Block ${trimmedQuery}`,
                description: 'View block details and events',
                href: `/block/${trimmedQuery}`,
                icon: <FiHash size={16} />,
                type: 'block',
            });
        }

        // Extrinsic and event identifiers share syntax, but have independent indices.
        const indexMatch = /^(\d+)-(\d+)$/.exec(trimmedQuery);
        if (indexMatch) {
            const blockNumber = parseIntegerParam(indexMatch[1]);
            const index = parseIntegerParam(indexMatch[2]);
            if (blockNumber !== null && index !== null) {
                if (index <= U16MAX) {
                    results.push({
                        id: 'extrinsic',
                        title: `Extrinsic ${blockNumber}-${index}`,
                        description: 'View extrinsic details and events',
                        href: `/extrinsics/${blockNumber}-${index}`,
                        icon: <FiActivity size={16} />,
                        type: 'extrinsic',
                    });
                }
                results.push({
                    id: 'event',
                    title: `Event ${blockNumber}-${index}`,
                    description: 'View event details',
                    href: `/blocks/${blockNumber}/events/${index}`,
                    icon: <FiActivity size={16} />,
                    type: 'event',
                });
            }
        }

        const transactionHash = parseFullTransactionHash(trimmedQuery);
        if (transactionHash) {
            results.push({
                id: 'transaction-hash',
                title: `Transaction ${transactionHash.slice(0, 10)}...`,
                description: 'View extrinsic details by hash',
                href: `/tx/${transactionHash}`,
                icon: <FiActivity size={16} />,
                type: 'extrinsic',
            });
        }

        // 6. Search pages by name, description, or alias
        const lowerQuery = trimmedQuery.toLowerCase();
        const pageResults = PAGES.filter(
            page =>
                page.name.toLowerCase().includes(lowerQuery) ||
                page.description.toLowerCase().includes(lowerQuery) ||
                page.aliases?.some(alias => alias.toLowerCase().includes(lowerQuery)) ||
                (page.href === '/validators' && isTaoAppQuery(lowerQuery))
        ).map(page => ({
            id: `page-${page.href}`,
            title: page.name,
            description: page.description,
            href: page.href,
            icon: <FiArrowRight size={16} />,
            type: 'page' as const,
        }));

        results.push(...pageResults);

        // Child hotkeys reuse the TAO.app identity. /validators lists the parent only, so
        // the parent is the one validator destination and its child labels are dropped.
        const taoAppQuery = isTaoAppQuery(lowerQuery);
        if (taoAppQuery) {
            results.push(validatorResult(TAO_APP_PARENT_HOTKEY, 'TAO.app'));
        }

        // Async label matches follow synchronous destinations so Enter stays predictable.
        for (const item of publishedLabels) {
            if (results.some(result => result.address === item.address)) continue;
            if (taoAppQuery && isTaoAppChildLabel(item)) continue;
            const subnet = identitySubnets.find(
                subnet =>
                    subnet.owner_coldkey === item.address || subnet.owner_hotkey === item.address
            );
            const ownedNetuid =
                subnet?.netuid ??
                (item.kind === 'subnet_owner' && item.netuid >= 0 ? item.netuid : undefined);
            results.push({
                id: `address-${item.address}`,
                title: item.label,
                address: item.address,
                ...describeLabelResult(item),
                icon: addressIcon(item.address, item, ownedNetuid),
                type: 'address',
            });
        }

        return results.slice(0, 8);
    }, [query, identitySubnets, labelSearch]);

    // Preserve the selected destination when identities or labels arrive asynchronously.
    const selectedIndex = Math.max(
        0,
        searchResults.findIndex(result => result.id === selectedResultId)
    );

    // Focus input when modal opens
    useEffect(() => {
        if (isOpen && inputRef.current) {
            inputRef.current.focus();
        }
    }, [isOpen]);

    // Handle keyboard navigation
    useEffect(() => {
        if (!isOpen) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            // Disable all keyboard interactions during navigation
            if (isNavigating) {
                e.preventDefault();
                return;
            }

            switch (e.key) {
                case 'ArrowDown':
                    e.preventDefault();
                    setSelectedResultId(
                        searchResults[(selectedIndex + 1) % Math.max(1, searchResults.length)]
                            ?.id ?? null
                    );
                    break;
                case 'ArrowUp':
                    e.preventDefault();
                    setSelectedResultId(
                        searchResults[
                            (selectedIndex - 1 + searchResults.length) %
                                Math.max(1, searchResults.length)
                        ]?.id ?? null
                    );
                    break;
                case 'Enter':
                    e.preventDefault();
                    if (searchResults[selectedIndex]) {
                        handleNavigate(searchResults[selectedIndex].href);
                    }
                    break;
                case 'Escape':
                    e.preventDefault();
                    onClose();
                    break;
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, searchResults, selectedIndex, onClose, isNavigating]);

    const handleNavigate = (href: string) => {
        setIsNavigating(true);
        router.push(href);

        // Keep the palette open with loading state, then close after a delay
        setTimeout(() => {
            onClose();
            setQuery('');
            setSelectedResultId(null);
            setIsNavigating(false);
        }, 1000); // Show loading for 1s to give visual feedback
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-20">
            {/* Backdrop */}
            <div
                className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                onClick={isNavigating ? undefined : onClose}
            />

            {/* Modal */}
            <div className="border-border bg-background relative w-full max-w-2xl rounded-lg border shadow-2xl">
                {labelSearch.query === query.trim() && labelSearch.error && (
                    <p role="status" className="text-muted-foreground px-4 py-2 text-xs">
                        Address label search is unavailable. Other results are still available.
                    </p>
                )}
                {/* Search Input */}
                <div className="border-border flex items-center border-b px-4 py-3">
                    <FiSearch size={18} className="text-muted-foreground mr-3" />
                    <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={e => {
                            setQuery(e.target.value);
                            setSelectedResultId(null);
                        }}
                        placeholder="Search labels, subnets, validators, addresses, blocks, events, or pages..."
                        aria-label="Search"
                        aria-describedby={showSyntaxHint ? 'command-palette-syntax' : undefined}
                        data-testid="command-palette-search"
                        className="placeholder:text-muted-foreground flex-1 bg-transparent text-base outline-none"
                        disabled={isNavigating}
                    />
                </div>

                {showSyntaxHint && (
                    <p
                        id="command-palette-syntax"
                        className="text-muted-foreground px-4 py-2 text-xs"
                    >
                        Use block-index (e.g. 6000000-15), then choose Extrinsic or Event.
                    </p>
                )}

                {/* Results */}
                <div className="max-h-80 overflow-y-auto">
                    {isNavigating ? (
                        <div className="text-muted-foreground px-4 py-8 text-center">
                            <FiLoader className="mx-auto mb-2 h-6 w-6 animate-spin" />
                            <div>Navigating</div>
                        </div>
                    ) : searchResults.length === 0 ? (
                        <div className="text-muted-foreground px-4 py-8 text-center">
                            {labelsLoading
                                ? 'Searching labels…'
                                : query.trim()
                                  ? 'No results found'
                                  : 'Start typing to search...'}
                        </div>
                    ) : (
                        <div className="py-2">
                            {searchResults.map((result, index) => (
                                <button
                                    key={result.id}
                                    className={cn(
                                        'flex w-full items-center border-l-2 border-transparent px-4 py-3 text-left transition-all duration-200',
                                        index === selectedIndex &&
                                            'bg-primary/15 border-primary shadow-sm'
                                    )}
                                    onMouseEnter={() => setSelectedResultId(result.id)}
                                    onClick={() => handleNavigate(result.href)}
                                    disabled={isNavigating}
                                >
                                    <div
                                        className={cn(
                                            'mr-3',
                                            index === selectedIndex
                                                ? 'text-primary'
                                                : 'text-muted-foreground'
                                        )}
                                    >
                                        {result.icon}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div
                                            className={cn(
                                                'text-sm font-medium',
                                                index === selectedIndex &&
                                                    'text-primary font-semibold'
                                            )}
                                        >
                                            <span>{result.title}</span>
                                            {result.address && (
                                                <span
                                                    title={result.address}
                                                    className="text-muted-foreground ml-2 inline-block max-w-full align-middle font-mono text-xs font-normal break-all"
                                                >
                                                    {result.address}
                                                </span>
                                            )}
                                        </div>
                                        <div
                                            className={cn(
                                                'truncate text-xs',
                                                index === selectedIndex
                                                    ? 'text-primary/70'
                                                    : 'text-muted-foreground'
                                            )}
                                        >
                                            {result.description}
                                        </div>
                                    </div>
                                    <div className="ml-2 flex h-6 w-6 items-center justify-center">
                                        {index === selectedIndex && (
                                            <FiChevronRight
                                                size={18}
                                                className="text-primary animate-pulse"
                                            />
                                        )}
                                    </div>
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="border-border border-t px-4 py-2">
                    <div className="text-muted-foreground flex items-center font-mono text-xs">
                        {isNavigating ? (
                            <span>Please wait...</span>
                        ) : (
                            searchResults.length > 0 && <span>↑↓ to navigate • ↩ to select</span>
                        )}
                        {!isNavigating && <span className="ml-auto">ESC to close</span>}
                    </div>
                </div>
            </div>
        </div>
    );
}
