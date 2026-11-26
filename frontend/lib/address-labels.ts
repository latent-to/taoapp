/** Display kinds served by GET /address/labels (serving.account_labels.kind). */
export type AddressLabelKind =
    | 'exchange'
    | 'bridge'
    | 'system'
    | 'subnet_owner'
    | 'identity'
    | 'validator'
    | (string & {});

export interface AddressLabel {
    address: string;
    label: string;
    kind: AddressLabelKind;
    /** Logo under /other-logos/{slug}.png, '' when none. */
    slug: string;
    /** On-chain identity image URL, '' when none. */
    image: string;
    url: string;
    /** curated | subnet_owner | coldkey_identity | validator_identity */
    source: string;
    /** The subnet a `subnet_owner` label refers to, else -1. */
    netuid: number;
}

/** Curated labels are reviewed by us; the rest are set by the account itself. */
export function isCuratedLabel(label: AddressLabel): boolean {
    return label.source === 'curated';
}

export const SS58_ADDRESS_PATTERN = /^5[1-9A-HJ-NP-Za-km-z]{47}$/;

export async function searchAddressLabels(
    query: string,
    signal?: AbortSignal
): Promise<AddressLabel[]> {
    const response = await fetch(`/api/beta/address/labels/search?q=${encodeURIComponent(query)}`, {
        signal,
    });
    if (!response.ok) throw new Error('Label search unavailable');
    return response.json();
}

/** Labels for up to any number of addresses, in requests of at most 100. */
export async function fetchAddressLabels(
    addresses: string[],
    signal?: AbortSignal
): Promise<Map<string, AddressLabel>> {
    const unique = [...new Set(addresses.filter(address => SS58_ADDRESS_PATTERN.test(address)))];
    const byAddress = new Map<string, AddressLabel>();
    await Promise.all(
        Array.from({ length: Math.ceil(unique.length / 100) }, async (_, index) => {
            const params = new URLSearchParams();
            unique.slice(index * 100, (index + 1) * 100).forEach(address => {
                params.append('addresses', address);
            });
            const response = await fetch(`/api/beta/address/labels?${params}`, { signal });
            if (!response.ok) throw new Error('Labels unavailable');
            const labels: AddressLabel[] = await response.json();
            labels.forEach(item => byAddress.set(item.address, item));
        })
    );
    return byAddress;
}

// Coalesce labels rendered in the same frame into bounded requests, avoiding
// one network request per cell. React Query owns caching and retry behavior.
type PendingLabel = {
    address: string;
    resolve: (label: AddressLabel | null) => void;
    reject: (error: Error) => void;
};
let pending: PendingLabel[] = [];
let scheduled = false;

async function flushLabels() {
    const batch = pending;
    pending = [];
    scheduled = false;
    const addresses = [...new Set(batch.map(item => item.address))];
    await Promise.all(
        Array.from({ length: Math.ceil(addresses.length / 100) }, async (_, index) => {
            const chunk = addresses.slice(index * 100, (index + 1) * 100);
            const requests = batch.filter(item => chunk.includes(item.address));
            try {
                const params = new URLSearchParams();
                chunk.forEach(address => params.append('addresses', address));
                const response = await fetch(`/api/beta/address/labels?${params}`);
                if (!response.ok) throw new Error('Labels unavailable');
                const labels: AddressLabel[] = await response.json();
                const byAddress = new Map(labels.map(item => [item.address, item]));
                requests.forEach(item => item.resolve(byAddress.get(item.address) ?? null));
            } catch (error) {
                requests.forEach(item =>
                    item.reject(error instanceof Error ? error : new Error('Labels unavailable'))
                );
            }
        })
    );
}

export function fetchAddressLabel(address: string): Promise<AddressLabel | null> {
    return new Promise((resolve, reject) => {
        pending.push({ address, resolve, reject });
        if (!scheduled) {
            scheduled = true;
            setTimeout(() => {
                void flushLabels();
            }, 10);
        }
    });
}
