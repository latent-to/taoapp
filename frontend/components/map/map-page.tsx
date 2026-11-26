'use client';

import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { parseAsString, useQueryStates, type UseQueryStatesReturn, createParser } from 'nuqs';
import { FiLoader } from 'react-icons/fi';
import { NetworkSearchForm } from './network-search-form';
import { fetchNetworkGraph } from '@/lib/tao-api-service';

const NetworkGraph = dynamic(() => import('./network-graph').then(mod => mod.NetworkGraph), {
    ssr: false,
    loading: () => (
        <div className="border-border/50 flex h-[600px] items-center justify-center rounded border">
            <FiLoader size={24} className="text-muted-foreground animate-spin" />
        </div>
    ),
});
import { NetworkGraph as NetworkGraphType } from '@/types';

const defaultStartDate = new Date();
defaultStartDate.setDate(defaultStartDate.getDate() - 14);
const defaultEndDate = new Date();

// Create a date-only parser that serializes dates without time
const parseAsDateOnly = createParser({
    parse: (value: string) => {
        if (!value) return null;
        const date = new Date(value + 'T00:00:00');
        return isNaN(date.getTime()) ? null : date;
    },
    serialize: (value: Date) => {
        // Use local timezone methods to avoid UTC conversion issues
        const year = value.getFullYear();
        const month = String(value.getMonth() + 1).padStart(2, '0');
        const day = String(value.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    },
});

// Define parsers separately
const queryParsers = {
    address: parseAsString.withDefault(''),
    start_date: parseAsDateOnly.withDefault(defaultStartDate),
    end_date: parseAsDateOnly.withDefault(defaultEndDate),
};

type MapPageProps = {
    /** Pre-fetched on server when map is opened with address/start_date/end_date in URL */
    initialNetworkData?: NetworkGraphType | null;
    initialAddress?: string | null;
    initialStartDate?: string | null;
    initialEndDate?: string | null;
};

export function MapPage({
    initialNetworkData,
    initialAddress,
    initialStartDate,
    initialEndDate,
}: MapPageProps = {}) {
    const [query, setQuery] = useQueryStates(queryParsers) as UseQueryStatesReturn<
        typeof queryParsers
    >;

    // Local form state (separate from URL query)
    const [formData, setFormData] = useState({
        address: query.address,
        start_date: query.start_date,
        end_date: query.end_date,
    });

    const [networkData, setNetworkData] = useState<NetworkGraphType | null>(
        initialNetworkData ?? null
    );
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [currentColdkey, setCurrentColdkey] = useState<string>(initialAddress ?? '');

    // Initialize form data when query changes (e.g., from URL or node clicks)
    useEffect(() => {
        setFormData({
            address: query.address,
            start_date: query.start_date,
            end_date: query.end_date,
        });
    }, [query]);

    // Only fetch data when there's a valid query (from URL or after search). Skip fetch if we have server-provided initial data for this same query.
    useEffect(() => {
        const { address, start_date, end_date } = query;

        if (address && address.length === 48 && start_date && end_date && start_date <= end_date) {
            const initialStart =
                initialStartDate && !isNaN(new Date(initialStartDate + 'T00:00:00').getTime())
                    ? new Date(initialStartDate + 'T00:00:00').getTime()
                    : null;
            const initialEnd =
                initialEndDate && !isNaN(new Date(initialEndDate + 'T00:00:00').getTime())
                    ? new Date(initialEndDate + 'T00:00:00').getTime()
                    : null;
            const matchesInitial =
                initialNetworkData &&
                initialAddress === address &&
                initialStart != null &&
                initialEnd != null &&
                start_date.getTime() === initialStart &&
                end_date.getTime() === initialEnd;
            if (matchesInitial) {
                setNetworkData(initialNetworkData);
                setCurrentColdkey(address);
                return;
            }

            const fetchData = async () => {
                setIsLoading(true);
                setError(null);
                setCurrentColdkey(address);

                try {
                    const data = await fetchNetworkGraph(address, start_date, end_date);
                    setNetworkData(data);
                } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed to fetch network data');
                    setNetworkData(null);
                } finally {
                    setIsLoading(false);
                }
            };

            fetchData();
        } else {
            setNetworkData(null);
        }
    }, [query, initialNetworkData, initialAddress, initialStartDate, initialEndDate]);

    const handleSearch = useCallback(() => {
        // Update URL query only when search is clicked
        setQuery({
            address: formData.address,
            start_date: formData.start_date,
            end_date: formData.end_date,
        });
    }, [formData, setQuery]);

    return (
        <div className="space-y-6">
            <h2 className="hidden text-2xl font-bold md:block">Map</h2>
            <h3 className="text-xl font-bold md:hidden">Map</h3>

            <NetworkSearchForm
                coldkey={formData.address}
                onColdkeyChange={value => setFormData(prev => ({ ...prev, address: value }))}
                startDate={formData.start_date}
                onStartDateChange={date =>
                    setFormData(prev => ({
                        ...prev,
                        start_date: date ?? defaultStartDate,
                    }))
                }
                endDate={formData.end_date}
                onEndDateChange={date =>
                    setFormData(prev => ({
                        ...prev,
                        end_date: date ?? defaultEndDate,
                    }))
                }
                onSubmit={handleSearch}
                isLoading={isLoading}
            />

            {error && (
                <div className="border-destructive/20 bg-destructive/5 rounded-md border p-4">
                    <p className="text-destructive text-sm font-medium">
                        Unable to load network data
                    </p>
                    <p className="text-muted-foreground text-sm">
                        {error.includes('404')
                            ? 'No network data found for this address and date range.'
                            : error.includes('400')
                              ? 'Invalid request parameters. Please check your input.'
                              : error.includes('500')
                                ? 'Server error. Please try again later.'
                                : error.includes('429')
                                  ? 'Too many requests. Please wait a moment before trying again.'
                                  : error.includes('403')
                                    ? 'Access denied. Please check your permissions.'
                                    : 'Please try again with different parameters.'}
                    </p>
                </div>
            )}

            <NetworkGraph
                data={networkData}
                centerColdkey={currentColdkey}
                isLoading={isLoading}
                startDate={formData.start_date}
                endDate={formData.end_date}
            />
        </div>
    );
}
