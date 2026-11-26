import { SubnetScreenerItem } from '@/types';
import { ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { STALE_SERVER_ACTION_PATTERN } from './stale-server-action';

export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}

/**
 * Validates that a value is a real Discord URL.
 *
 * Many subnets store non-URL junk in the on-chain discord field (usernames,
 * "deprecated", "None", etc.), so links should only render when this passes.
 *
 * @param {string | undefined} value - The candidate discord value.
 * @returns {boolean} - True when the value is an http(s) URL on a Discord host.
 */
export function isValidDiscordUrl(value?: string): boolean {
    if (!value) return false;
    try {
        const url = new URL(value.trim());
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
        return /(^|\.)(discord\.(gg|com)|discordapp\.com)$/.test(url.hostname);
    } catch {
        return false;
    }
}

/**
 * Returns a default subnet screener item.
 *
 * @returns {SubnetScreenerItem} - A default subnet screener item.
 */
export function defaultSubnetScreenerItem(): SubnetScreenerItem {
    return {
        netuid: 0,
        subnet_name: 'Root',
        price: 0,
        market_cap_tao: 0,
        fdv_tao: 0,
        price_1h_pct_change: 0,
        price_1d_pct_change: 0,
        price_7d_pct_change: 0,
        price_1m_pct_change: 0,
        alpha_in: 0,
        alpha_out: 0,
        tao_in: 0,
        alpha_circ: 0,
        total_alpha_staked: null,
        alpha_issued: 0,
        alpha_burned: null,
        adr: null,
        liquidation_price: null,
        emission_pct: 0,
        alpha_emitted_pct: 0,
        buy_volume_tao_1d: 0,
        sell_volume_tao_1d: 0,
        total_volume_tao_1d: 0,
        buy_volume_pct_change: 0,
        sell_volume_pct_change: 0,
        total_volume_pct_change: 0,
        net_volume_tao_1h: 0,
        net_volume_tao_24h: 0,
        net_volume_tao_7d: 0,
        root_prop: 0,
        alpha_prop: 0,
        gini_coeff_top_100: 0,
        hhi: 0,
        realized_pnl_tao: 0,
        unrealized_pnl_tao: 0,
        ath_60d: 0,
        atl_60d: 0,
        github_repo: '',
        subnet_contact: '',
        subnet_url: '',
        subnet_website: '',
        discord: '',
        additional: '',
        owner_coldkey: '',
        owner_hotkey: '',
        symbol: 'T',
    };
}

/**
 * Normalizes subnet screener items by:
 * - Setting default subnet_name for items without a name
 * - Sorting by netuid
 * - Adding root subnet at the beginning
 *
 * @param items - Array of subnet screener items to normalize
 * @returns Normalized array with root subnet prepended
 */
export function normalizeSubnetScreenerItems(items: SubnetScreenerItem[]): SubnetScreenerItem[] {
    // Create a new array to avoid mutating the input
    const normalized = items.map(item => ({
        ...item,
        subnet_name: item.subnet_name?.trim() || `Subnet ${item.netuid}`,
    }));

    // Sort by netuid
    normalized.sort((a, b) => a.netuid - b.netuid);

    // Add root subnet at the beginning
    return [defaultSubnetScreenerItem(), ...normalized];
}

const HARDCODED_SUBNET_WEBSITES: Record<number, string> = {
    3: 'https://tplr.ai/',
    4: 'https://targon.com/',
    5: 'https://www.hone.training/',
    6: 'https://www.infinitegam.es/',
    8: 'https://www.taoshi.io/',
    10: 'https://www.taofi.com/',
    11: 'https://dippy.ai/',
    14: 'https://cacheon.ai',
    17: 'https://www.404.xyz',
    19: 'https://nineteen.ai',
    33: 'https://readyai.ai/',
    34: 'https://bitmind.ai/',
    44: 'https://www.wearescore.com/',
    56: 'https://gradients.io/',
    62: 'https://www.ridges.ai/',
    64: 'https://chutes.ai/',
    68: 'https://www.metanova-labs.ai/',
};

export function getHardcodedSubnetWebsites(netuid: number): string | null {
    return HARDCODED_SUBNET_WEBSITES[netuid] || null;
}

export function getOtherLogoPath(value: string): string {
    return `/other-logos/${value}.png`;
}

// ============================================================================
// Table Sorting Utilities
// ============================================================================

export type SortType = 'number' | 'string' | 'date';

/**
 * Compares two values for sorting purposes.
 * Handles different data types and string-to-number conversion for numeric sorting.
 *
 * IMPORTANT: This function does NOT handle nulls. If you need nulls to always sort
 * last regardless of sort direction, handle them at the call site BEFORE negating
 * the result for descending order:
 *
 * @example
 * data.sort((a, b) => {
 *   if (a.val === null && b.val === null) return 0;
 *   if (a.val === null) return 1;  // nulls last
 *   if (b.val === null) return -1;
 *   const cmp = compareValues(a.val, b.val, 'number');
 *   return direction === 'asc' ? cmp : -cmp;
 * });
 *
 * @param a - First value to compare (must not be null)
 * @param b - Second value to compare (must not be null)
 * @param sortType - Type of comparison ('number', 'string', or 'date')
 * @returns Negative if a < b, positive if a > b, zero if equal
 */
/** Maps raw errors to user-friendly messages, stripping hex/technical noise. */
export function sanitizeErrorMessage(error: any): string {
    const errorMessage = error?.message || error?.toString() || 'Unknown error occurred';

    const errorMappings = [
        {
            pattern: STALE_SERVER_ACTION_PATTERN,
            message: 'The app was updated. Please refresh the page.',
        },
        {
            pattern: /websocket.*not connected|failed ws req|connection.*failed/i,
            message:
                'Network connection failed. Please check your internet connection and try again.',
        },
        {
            pattern: /rpc.*error|api.*error|failed to fetch|network error/i,
            message: 'Unable to connect to the network. Please try again in a moment.',
        },
        {
            pattern: /user.*reject|cancelled.*user|user.*cancel/i,
            message: 'Transaction was cancelled. Please try again when ready to sign.',
        },
        {
            pattern: /wallet.*not.*connect|no.*wallet|extension.*not.*found/i,
            message: 'Wallet not connected. Please connect your wallet and try again.',
        },
        {
            pattern: /insufficient.*balance|not.*enough.*balance|balance.*too.*low/i,
            message: 'Insufficient balance to complete this transaction.',
        },
        {
            pattern: /proxy\.NotProxy|NotProxy/i,
            message:
                'This proxy relationship no longer exists on-chain. The real account may have revoked access. Remove this proxy and re-add if needed.',
        },
        {
            pattern: /proxy.*already.*exist|already.*proxy/i,
            message: 'Proxy account already exists for this controller account.',
        },
        {
            pattern: /invalid.*account|invalid.*address|malformed.*address/i,
            message: 'Invalid account address. Please check your wallet connection.',
        },
        {
            pattern: /timeout|timed.*out|request.*timeout/i,
            message: 'Request timed out. Please try again.',
        },
        {
            pattern: /dispatch.*error|extrinsic.*failed|transaction.*failed/i,
            message: 'Transaction failed. Please check your account balance and try again.',
        },
    ];

    for (const mapping of errorMappings) {
        if (mapping.pattern.test(errorMessage)) return mapping.message;
    }

    let clean = errorMessage
        .replace(/0x[a-fA-F0-9]+/g, '')
        .replace(/[a-fA-F0-9]{32,}/g, '')
        .replace(/wss?:\/\/[^\s]+/g, '')
        .replace(/\/[^\s]*\.(js|ts|tsx|jsx)/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/[,\s]+$/g, '')
        .replace(/^[,\s]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (clean.length < 10 || (clean.includes('Error:') && clean.length > 100)) {
        return 'An error occurred. Please try again.';
    }
    return clean;
}

export function compareValues(a: unknown, b: unknown, sortType: SortType = 'string'): number {
    switch (sortType) {
        case 'number': {
            // Handle string numbers with commas (e.g., "1,234")
            const numA =
                typeof a === 'string' ? parseFloat(a.replace(/,/g, '')) || 0 : Number(a) || 0;
            const numB =
                typeof b === 'string' ? parseFloat(b.replace(/,/g, '')) || 0 : Number(b) || 0;
            return numA - numB;
        }
        case 'date': {
            const dateA = new Date(a as string).getTime();
            const dateB = new Date(b as string).getTime();
            return dateA - dateB;
        }
        default: {
            // String comparison with locale-aware sorting
            return String(a).localeCompare(String(b));
        }
    }
}
