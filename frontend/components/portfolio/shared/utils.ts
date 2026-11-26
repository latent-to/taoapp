import React from 'react';
import { formatNumber } from '@/lib/data-utils';

export type TabType =
    | 'trades'
    | 'transfers'
    | 'internal'
    | 'external'
    | 'extrinsics'
    | 'positions'
    | 'locks';

export interface TableColumn<T = any> {
    key: string;
    label: string;
    width?: string;
    textAlign?: 'left' | 'right' | 'center';
    sortable?: boolean;
    format?: (value: any, item?: T) => React.ReactNode;
    headerComponent?: () => React.ReactNode;
}

export interface PaginationInfo {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
    indexOfFirstItem: number;
    indexOfLastItem: number;
}

export interface FetchParams {
    coldkey: string;
    page: number;
    page_size: number;
    start?: string;
    end?: string;
}

// Utility functions
export const formatAmount = (amount: number): string => {
    return formatNumber(amount, 4);
};

export { formatTimestamp } from '@/lib/format-date';

/** Block number from an extrinsic id of the form `block-index`. */
export function fillBlockFromExtrinsic(extrinsics: string | undefined): number | null {
    if (!extrinsics) return null;
    const block = Number(extrinsics.split('-')[0]);
    return Number.isFinite(block) && block > 0 ? block : null;
}

/**
 * Price change since a fill, as a fraction.
 *
 * Null for root, balance, stake moves, and fills from before the subnet that
 * currently holds this netuid was registered. A netuid is reused after
 * liquidation, and `network_registered_at` is the chain's registration block
 * for whoever holds the id now, so an older fill belongs to a different token.
 */
export function priceMoveSinceFill(
    trade: { netuid: number; price: number; op_type?: string; extrinsics?: string },
    currentPrice: number | null | undefined,
    registeredAt?: number | null
): number | null {
    if (trade.netuid <= 0) return null;
    if (trade.op_type === 'move' || trade.op_type === 'transfer') return null;
    if (!trade.price || trade.price <= 0 || !currentPrice || currentPrice <= 0) return null;
    if (registeredAt == null || registeredAt <= 0) return null;
    const fillBlock = fillBlockFromExtrinsic(trade.extrinsics);
    if (fillBlock == null || fillBlock < registeredAt) return null;
    return (currentPrice - trade.price) / trade.price;
}

export const matchesSearchTerm = (
    term: string,
    values: Array<string | number | null | undefined>
): boolean => {
    const needle = term.trim().toLowerCase();
    if (!needle) return true;
    return values.some(value =>
        String(value ?? '')
            .toLowerCase()
            .includes(needle)
    );
};

export const calculatePaginationInfo = (
    currentPage: number,
    totalItems: number,
    itemsPerPage: number
): PaginationInfo => {
    const totalPages = Math.ceil(totalItems / itemsPerPage);
    const indexOfFirstItem = (currentPage - 1) * itemsPerPage + 1;
    const indexOfLastItem = Math.min(currentPage * itemsPerPage, totalItems);

    return {
        currentPage,
        totalPages,
        totalItems,
        itemsPerPage,
        indexOfFirstItem,
        indexOfLastItem,
    };
};

export const getDateMonthsAgo = (months: number): string => {
    const date = new Date();
    date.setMonth(date.getMonth() - months);
    return date.toISOString();
};
