import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { format } from 'date-fns';
import {
    fetchSubnetAggregated,
    fetchSubnetAlphaApy,
    fetchSubnetAlphaValuation,
    fetchSubnetTransactions,
    fetchSocialDigests,
    fetchSocialPosts,
} from '@/lib/tao-api-service';
import { processChartData as utilsProcessChartData } from '@/lib/data-utils';
import type { ChartDataPoint, SocialDigest, XPost, SubnetScreenerItem, SubnetInfo } from '@/types';
import { RecycleOrBurn } from '@/types';
import type { ApiPromise } from '@polkadot/api';

interface UseSubnetDataFetchingParams {
    subnetInfo?: SubnetScreenerItem;
    startDate?: Date;
    endDate?: Date;
    isMounted: boolean;
    activeTab: string;
    api: ApiPromise | null;
    isSubtensorConnected: boolean;
    initialChartData?: ChartDataPoint[];
    initialAlphaApyData?: any[];
    initialAlphaValuationData?: any[];
    initialTransactionsData?: any[];
}

interface UseSubnetDataFetchingResult {
    // Data
    chartData: ChartDataPoint[];
    alphaApyData: any[];
    alphaValuationData: any[];
    transactionsData: any[];
    socialDigests: SocialDigest[];
    socialPosts: XPost[];
    registrationCost: number;
    recycleOrBurn: 'Recycle' | 'Burn' | undefined;
    subnetInfo_: (SubnetScreenerItem & SubnetInfo) | undefined;

    // Loading states
    volumeLoading: boolean;
    apyLoading: boolean;
    valuationLoading: boolean;
    transactionsLoading: boolean;
    socialDigestsLoading: boolean;
    socialPostsLoading: boolean;

    // Fetched flags
    volumeFetched: boolean;
    apyFetched: boolean;
    valuationFetched: boolean;
    transactionsFetched: boolean;
    socialDigestsLoaded: boolean;
    socialPostsLoaded: boolean;

    // Error (shared by the chart tabs; social keeps its own per source)
    dataError: any;
    socialDigestsError: unknown;
    socialPostsError: unknown;

    // Functions
    fetchVolumeData: () => Promise<void>;
    fetchApyData: () => Promise<void>;
    fetchValuationData: () => Promise<void>;
    fetchTransactionsData: () => Promise<void>;
    /** Starts the first transactions read when the pointer reaches the tab. */
    prefetchTransactions: () => void;
    fetchSocialData: () => Promise<void>;
    fetchData: () => Promise<void>;
}

const formatDateForForm = (date: Date | undefined): string => {
    if (!date) return '';
    return format(date, 'yyyy-MM-dd');
};

/**
 * One social source (Discord digests or X posts). `key` names the netuid + range
 * the data belongs to, so data from another subnet or range is never shown.
 */
interface SocialSourceState<T> {
    key: string | null;
    data: T[];
    loading: boolean;
    loaded: boolean;
    error: unknown;
}

const EMPTY_SOCIAL_SOURCE: SocialSourceState<never> = {
    key: null,
    data: [],
    loading: false,
    loaded: false,
    error: null,
};

/**
 * Loads one social source. A response is applied only while its request is still the
 * latest one for that source; on failure the previous data survives only when it
 * belongs to the same netuid + range.
 */
async function loadSocialSource<T>(
    key: string,
    latestRequestRef: MutableRefObject<symbol | null>,
    setState: Dispatch<SetStateAction<SocialSourceState<T>>>,
    request: () => Promise<T[]>,
    label: string
): Promise<void> {
    const token = Symbol(key);
    latestRequestRef.current = token;
    setState(prev =>
        prev.key === key
            ? { ...prev, loading: true, error: null }
            : { key, data: [], loading: true, loaded: false, error: null }
    );

    try {
        const data = await request();
        if (latestRequestRef.current !== token) return;
        setState({ key, data, loading: false, loaded: true, error: null });
    } catch (error) {
        if (latestRequestRef.current !== token) return;
        console.error(`Error fetching ${label}:`, error);
        setState(prev =>
            prev.key === key
                ? { ...prev, loading: false, error }
                : { key, data: [], loading: false, loaded: false, error }
        );
    }
}

const processChartData = (data: Record<string, any>[]): ChartDataPoint[] => {
    try {
        return utilsProcessChartData(data);
    } catch (error) {
        return data as unknown as ChartDataPoint[];
    }
};

export function useSubnetDataFetching({
    subnetInfo,
    startDate,
    endDate,
    isMounted,
    activeTab,
    api,
    isSubtensorConnected,
    initialChartData = [],
    initialAlphaApyData = [],
    initialAlphaValuationData = [],
    initialTransactionsData = [],
}: UseSubnetDataFetchingParams): UseSubnetDataFetchingResult {
    // Data state
    const [chartData, setChartData] = useState<ChartDataPoint[]>(initialChartData);
    const [alphaApyData, setAlphaApyData] = useState(initialAlphaApyData);
    const [alphaValuationData, setAlphaValuationData] = useState(initialAlphaValuationData);
    const [transactionsData, setTransactionsData] = useState(initialTransactionsData);
    const [socialDigests, setSocialDigests] =
        useState<SocialSourceState<SocialDigest>>(EMPTY_SOCIAL_SOURCE);
    const [socialPosts, setSocialPosts] = useState<SocialSourceState<XPost>>(EMPTY_SOCIAL_SOURCE);
    const [registrationCost, setRegistrationCost] = useState<number>(0);
    const [recycleOrBurn, setRecycleOrBurn] = useState<'Recycle' | 'Burn' | undefined>(undefined);
    const [subnetInfo_, setSubnetInfo_] = useState<(SubnetScreenerItem & SubnetInfo) | undefined>(
        undefined
    );

    // Loading states
    const [volumeLoading, setVolumeLoading] = useState(initialChartData.length === 0);
    const [apyLoading, setApyLoading] = useState(initialAlphaApyData.length === 0);
    const [valuationLoading, setValuationLoading] = useState(
        initialAlphaValuationData.length === 0
    );
    const [transactionsLoading, setTransactionsLoading] = useState(
        initialTransactionsData.length === 0
    );

    // Fetched flags
    const [volumeFetched, setVolumeFetched] = useState(initialChartData.length > 0);
    const [apyFetched, setApyFetched] = useState(initialAlphaApyData.length > 0);
    const [valuationFetched, setValuationFetched] = useState(initialAlphaValuationData.length > 0);
    const [transactionsFetched, setTransactionsFetched] = useState(
        initialTransactionsData.length > 0
    );

    // Error state
    const [dataError, setDataError] = useState<any>(null);

    // Refs to prevent stale closures
    const subnetInfoRef = useRef(subnetInfo);
    const startDateRef = useRef(startDate);
    const endDateRef = useRef(endDate);
    const digestsRequestRef = useRef<symbol | null>(null);
    const postsRequestRef = useRef<symbol | null>(null);

    useEffect(() => {
        subnetInfoRef.current = subnetInfo;
        startDateRef.current = startDate;
        endDateRef.current = endDate;
    }, [subnetInfo, startDate, endDate]);

    const fetchVolumeData = useCallback(async () => {
        setVolumeLoading(true);

        try {
            const startDateStr = startDateRef.current
                ? formatDateForForm(startDateRef.current) + ' 00:00'
                : undefined;
            const endDateStr = endDateRef.current
                ? formatDateForForm(endDateRef.current) + ' 00:00'
                : undefined;

            const subnetData = await fetchSubnetAggregated({
                netuid: subnetInfoRef.current ? subnetInfoRef.current.netuid : 0,
                start: startDateStr,
                end: endDateStr,
                page_size: 1000,
            });

            const processedData = processChartData(subnetData);
            setChartData(processedData);
            setVolumeFetched(true);
        } catch (error) {
            console.error('Error fetching volume data:', error);
            setDataError(error);
        } finally {
            setVolumeLoading(false);
        }
    }, []);

    const fetchApyData = useCallback(async () => {
        if (subnetInfoRef.current?.netuid === 0) {
            setAlphaApyData([]);
            setApyLoading(false);
            setApyFetched(true);
            return;
        }

        setApyLoading(true);

        try {
            const startDateStr = startDateRef.current
                ? formatDateForForm(startDateRef.current) + ' 00:00'
                : undefined;
            const endDateStr = endDateRef.current
                ? formatDateForForm(endDateRef.current) + ' 00:00'
                : undefined;

            const apyData = await fetchSubnetAlphaApy({
                netuid: subnetInfoRef.current ? subnetInfoRef.current.netuid : 0,
                start: !subnetInfoRef.current
                    ? new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) +
                      ' 00:00'
                    : startDateStr,
                end: endDateStr,
                page_size: 1000,
            });

            setAlphaApyData(apyData);
            setApyFetched(true);
        } catch (error) {
            console.error('Error fetching APY data:', error);
            setDataError(error);
        } finally {
            setApyLoading(false);
        }
    }, []);

    const fetchValuationData = useCallback(async () => {
        if (!subnetInfoRef.current || subnetInfoRef.current.netuid === 0) {
            setValuationLoading(false);
            setValuationFetched(true);
            return;
        }

        setValuationLoading(true);

        try {
            const startDateStr = startDateRef.current
                ? formatDateForForm(startDateRef.current) + ' 00:00'
                : undefined;
            const endDateStr = endDateRef.current
                ? formatDateForForm(endDateRef.current) + ' 00:00'
                : undefined;

            const valuationData = await fetchSubnetAlphaValuation({
                netuid: subnetInfoRef.current.netuid,
                start: startDateStr,
                end: endDateStr,
                page_size: 1000,
            });

            setAlphaValuationData(valuationData);
            setValuationFetched(true);
        } catch (error) {
            console.error('Error fetching valuation data:', error);
            setDataError(error);
        } finally {
            setValuationLoading(false);
        }
    }, []);

    // One transactions read per subnet visit at a time. A hover starts it and the click
    // that follows asks again before it has landed; both get the same request.
    // `quiet` marks a read nobody asked for yet (a hover): its failure must not set the
    // page's error state, and it is not tried again until the tab is opened.
    // A read belongs to the generation it started in. The generation changes on every
    // subnet change, so a read from an earlier visit, even to this same subnet, can
    // neither write into this one nor be joined by it.
    const transactionsGenerationRef = useRef(0);
    const transactionsRequestRef = useRef<{
        generation: number;
        quiet: boolean;
        request: Promise<void>;
    } | null>(null);
    // The generation in which a hover read failed.
    const transactionsPrefetchFailedRef = useRef<number | null>(null);

    const readTransactions = useCallback((quiet: boolean): Promise<void> => {
        const netuid = subnetInfoRef.current ? subnetInfoRef.current.netuid : 0;
        const generation = transactionsGenerationRef.current;
        const inFlight = transactionsRequestRef.current;
        if (inFlight?.generation === generation) {
            if (quiet || !inFlight.quiet) return inFlight.request;
            // The tab is open now and a hover started this read, which will not report
            // its failure. If it fails, read again so the failure is shown.
            return inFlight.request.then(() =>
                transactionsPrefetchFailedRef.current === generation
                    ? readTransactions(false)
                    : undefined
            );
        }

        setTransactionsLoading(true);

        const request = (async () => {
            const isCurrent = () => transactionsGenerationRef.current === generation;
            try {
                const transactions = await fetchSubnetTransactions({
                    netuid,
                    page_size: 100,
                });
                if (!isCurrent()) return;

                transactionsPrefetchFailedRef.current = null;
                setTransactionsData(transactions);
                setTransactionsFetched(true);
            } catch (error) {
                if (!isCurrent()) return;
                if (quiet) {
                    transactionsPrefetchFailedRef.current = generation;
                } else {
                    console.error('Error fetching transactions data:', error);
                    setDataError(error);
                }
            } finally {
                if (isCurrent()) setTransactionsLoading(false);
            }
        })();
        transactionsRequestRef.current = { generation, quiet, request };
        // The request above handles its own errors, so this only clears the marker.
        void request.then(() => {
            if (transactionsRequestRef.current?.request === request) {
                transactionsRequestRef.current = null;
            }
        });
        return request;
    }, []);

    const fetchTransactionsData = useCallback(
        (): Promise<void> => readTransactions(false),
        [readTransactions]
    );

    const prefetchTransactions = useCallback(() => {
        if (!isMounted || transactionsFetched) return;
        // A hover must not keep asking while the API is failing.
        if (transactionsPrefetchFailedRef.current === transactionsGenerationRef.current) return;
        void readTransactions(true);
    }, [isMounted, transactionsFetched, readTransactions]);

    /** Netuid + calendar range of a social request, or null for netuid 0 (no socials). */
    const socialRequest = useCallback(() => {
        const netuid = subnetInfoRef.current?.netuid;
        if (!netuid) return null;
        const start = startDateRef.current ? formatDateForForm(startDateRef.current) : undefined;
        const end = endDateRef.current ? formatDateForForm(endDateRef.current) : undefined;
        return { netuid, start, end, key: `${netuid}|${start ?? ''}|${end ?? ''}` };
    }, []);

    const fetchSocialDigestsData = useCallback(async () => {
        const req = socialRequest();
        if (!req) {
            digestsRequestRef.current = null;
            setSocialDigests({ ...EMPTY_SOCIAL_SOURCE, loaded: true });
            return;
        }
        await loadSocialSource(
            req.key,
            digestsRequestRef,
            setSocialDigests,
            () => fetchSocialDigests(req.netuid, req.start, req.end),
            'social digests'
        );
    }, [socialRequest]);

    const fetchSocialPostsData = useCallback(async () => {
        const req = socialRequest();
        if (!req) {
            postsRequestRef.current = null;
            setSocialPosts({ ...EMPTY_SOCIAL_SOURCE, loaded: true });
            return;
        }
        await loadSocialSource(
            req.key,
            postsRequestRef,
            setSocialPosts,
            () => fetchSocialPosts(req.netuid, req.start, req.end),
            'social posts'
        );
    }, [socialRequest]);

    const fetchSocialData = useCallback(async () => {
        await Promise.all([fetchSocialDigestsData(), fetchSocialPostsData()]);
    }, [fetchSocialDigestsData, fetchSocialPostsData]);

    const fetchRegistrationCost = useCallback(async () => {
        if (!api || !isSubtensorConnected) {
            return;
        }

        if (!subnetInfoRef.current || subnetInfoRef.current.netuid === 0) {
            setRegistrationCost(0);
            return;
        }

        const registration_cost = (await api.query.subtensorModule.burn(
            subnetInfoRef.current.netuid
        )) as any as number;
        setRegistrationCost(registration_cost);

        // Subscribe to registration cost changes
        const unsubscribe = (await api.query.subtensorModule.burn(
            subnetInfoRef.current.netuid,
            (registration_cost: any) => {
                setRegistrationCost(registration_cost);
            }
        )) as unknown as () => void;
        return unsubscribe;
    }, [api, isSubtensorConnected]);

    const fetchData = useCallback(async () => {
        setDataError(null);

        try {
            if (activeTab === 'volume') {
                setVolumeFetched(false);
                await fetchVolumeData();
            } else if (activeTab === 'valuation') {
                setValuationFetched(false);
                await fetchValuationData();
            } else if (activeTab === 'validators') {
                setApyFetched(false);
                await fetchApyData();
            } else if (activeTab === 'social') {
                await fetchSocialData();
            }
        } catch (error) {
            setDataError(error);
        }
    }, [activeTab, fetchVolumeData, fetchValuationData, fetchApyData, fetchSocialData]);

    // Fetch recycle or burn
    useEffect(() => {
        if (!api || !isSubtensorConnected || !subnetInfo || subnetInfo.netuid === 0) return;

        const fetchRecycleOrBurn = async () => {
            try {
                const recycleOrBurn_ = await api.query.subtensorModule.recycleOrBurn(
                    subnetInfo.netuid
                );
                setRecycleOrBurn((recycleOrBurn_?.toPrimitive?.() as 'Recycle' | 'Burn') || 'Burn');
            } catch (error) {
                console.error('Error fetching recycle or burn:', error);
                setRecycleOrBurn('Burn');
            }
        };

        fetchRecycleOrBurn();
    }, [subnetInfo, api, isSubtensorConnected]);

    // Update subnetInfo_ when recycleOrBurn changes
    useEffect(() => {
        if (subnetInfo) {
            setSubnetInfo_({
                ...subnetInfo,
                recycle_or_burn: recycleOrBurn
                    ? recycleOrBurn === 'Recycle'
                        ? RecycleOrBurn.RECYCLE
                        : RecycleOrBurn.BURN
                    : undefined,
            });
        }
    }, [subnetInfo, recycleOrBurn]);

    // Fetch registration cost
    useEffect(() => {
        let unsubscribe: (() => void) | undefined;

        if (subnetInfo && api && isSubtensorConnected) {
            fetchRegistrationCost().then(unsub => {
                unsubscribe = unsub;
            });
        }

        return () => {
            if (unsubscribe) {
                unsubscribe();
            }
        };
    }, [subnetInfo, api, isSubtensorConnected, fetchRegistrationCost]);

    // A new subnet ends every transactions read started for the previous one, or for an
    // earlier visit to this one. Declared before the effects that start reads, so in a
    // commit that changes the subnet and the tab together they read for the new visit.
    // The first run is the mount, not a change: a read the tab already started stays.
    const generationNetuidRef = useRef(subnetInfo?.netuid);
    useEffect(() => {
        if (generationNetuidRef.current === subnetInfo?.netuid) return;
        generationNetuidRef.current = subnetInfo?.netuid;
        transactionsGenerationRef.current += 1;
    }, [subnetInfo?.netuid]);

    // Load data when active tab changes
    useEffect(() => {
        if (!isMounted) return;

        if (activeTab === 'volume' && !volumeFetched) {
            fetchVolumeData();
        } else if (activeTab === 'valuation' && !valuationFetched) {
            fetchValuationData();
        } else if (activeTab === 'validators' && !apyFetched) {
            fetchApyData();
        } else if (activeTab === 'transactions' && !transactionsFetched) {
            fetchTransactionsData();
        }
    }, [
        isMounted,
        activeTab,
        volumeFetched,
        valuationFetched,
        apyFetched,
        transactionsFetched,
        fetchVolumeData,
        fetchValuationData,
        fetchApyData,
        fetchTransactionsData,
    ]);

    // Reset data when subnet changes
    const activeTabRef = useRef(activeTab);
    activeTabRef.current = activeTab;

    useEffect(() => {
        if (!subnetInfo) return;

        setChartData([]);
        setAlphaValuationData([]);
        setTransactionsData([]);
        digestsRequestRef.current = null;
        postsRequestRef.current = null;
        setSocialDigests(EMPTY_SOCIAL_SOURCE);
        setSocialPosts(EMPTY_SOCIAL_SOURCE);

        setVolumeFetched(false);
        setApyFetched(false);
        setValuationFetched(false);
        setTransactionsFetched(false);

        setVolumeLoading(true);
        setApyLoading(true);
        setValuationLoading(true);
        setTransactionsLoading(true);

        // Fetch data for the active tab immediately
        const tab = activeTabRef.current;
        if (tab === 'volume') {
            fetchVolumeData();
        } else if (tab === 'valuation') {
            fetchValuationData();
        } else if (tab === 'validators') {
            fetchApyData();
        } else if (tab === 'transactions') {
            fetchTransactionsData();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [subnetInfo?.netuid]);

    // Social tab: each source loads on its own when the tab is shown and it has not loaded
    // the current netuid + range. A range picked on another tab is fetched on return, and
    // data of a previous range is never shown under the new one.
    // Declared after the subnet reset so a fetch started here is not cancelled by it.
    const netuid = subnetInfo?.netuid;
    const currentSocialKey = netuid
        ? `${netuid}|${startDate ? formatDateForForm(startDate) : ''}|${endDate ? formatDateForForm(endDate) : ''}`
        : null;
    const digestsCurrent = socialDigests.key === currentSocialKey;
    const postsCurrent = socialPosts.key === currentSocialKey;
    const socialDigestsLoaded = digestsCurrent && socialDigests.loaded;
    const socialPostsLoaded = postsCurrent && socialPosts.loaded;

    useEffect(() => {
        if (isMounted && activeTab === 'social' && !socialDigestsLoaded) {
            fetchSocialDigestsData();
        }
    }, [isMounted, activeTab, currentSocialKey, socialDigestsLoaded, fetchSocialDigestsData]);

    useEffect(() => {
        if (isMounted && activeTab === 'social' && !socialPostsLoaded) {
            fetchSocialPostsData();
        }
    }, [isMounted, activeTab, currentSocialKey, socialPostsLoaded, fetchSocialPostsData]);

    return {
        chartData,
        alphaApyData,
        alphaValuationData,
        transactionsData,
        socialDigests: digestsCurrent ? socialDigests.data : [],
        socialPosts: postsCurrent ? socialPosts.data : [],
        registrationCost,
        recycleOrBurn,
        subnetInfo_,
        volumeLoading,
        apyLoading,
        valuationLoading,
        transactionsLoading,
        socialDigestsLoading: digestsCurrent && socialDigests.loading,
        socialPostsLoading: postsCurrent && socialPosts.loading,
        volumeFetched,
        apyFetched,
        valuationFetched,
        transactionsFetched,
        socialDigestsLoaded,
        socialPostsLoaded,
        dataError,
        socialDigestsError: digestsCurrent ? socialDigests.error : null,
        socialPostsError: postsCurrent ? socialPosts.error : null,
        fetchVolumeData,
        fetchApyData,
        fetchValuationData,
        fetchTransactionsData,
        prefetchTransactions,
        fetchSocialData,
        fetchData,
    };
}
