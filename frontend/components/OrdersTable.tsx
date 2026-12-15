'use client';

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
    Table,
    TableHeader,
    TableRow,
    TableHead,
    TableBody,
    TableCell,
    SortArrow,
} from '@/components/ui/table';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TransactionErrorDialog } from './TransactionErrorDialog';
import {
    FiArrowUp,
    FiArrowDown,
    FiRefreshCcw,
    FiArrowRight,
    FiArrowLeft,
    FiLoader,
    FiFilter,
    FiClock,
    FiSettings,
    FiGlobe,
    FiRadio,
    FiPlay,
    FiCheckCircle,
    FiXCircle,
    FiHash,
    FiTag,
    FiPause,
    FiEyeOff,
    FiAlertOctagon,
} from 'react-icons/fi';
import { MdSchedule, MdCalendarToday } from 'react-icons/md';
import { TWAPOrderResponse } from '@/types';
import { formatNumber } from '@/lib/data-utils';
import { formatTimestamp, timeDisplayModeTitle } from '@/lib/format-date';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import {
    listTWAPOrders,
    pauseTWAPOrder,
    resumeTWAPOrder,
    cancelTWAPOrder,
    hideTWAPOrder,
} from '@/lib/tao-api-service';
import { useWallet } from '@/context/wallet-context';
import { ensureWalletAuthenticated, isWalletAuthenticated } from '@/lib/wallet-auth';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { DragScrollWrapper } from './explorer/ui';

interface Column {
    key: keyof TWAPOrderResponse;
    label: string;
    tooltip?: string;
    format?: (value: any, item?: TWAPOrderResponse) => React.ReactNode;
    textAlign?: 'left' | 'right';
    width?: string;
    headerComponent?: () => React.ReactNode;
}

interface OrdersTableProps {
    isLoading?: boolean;
    isMobile?: boolean;
    // False while the tab is open but hidden. The table stays mounted, so the
    // refresh timer has to skip those ticks itself.
    active?: boolean;
}

// Format running time minutes to human readable
const formatRunningTime = (minutes: number): string => {
    if (minutes < 60) {
        return `${minutes}min`;
    } else if (minutes < 1440) {
        const hours = Math.floor(minutes / 60);
        const remainingMinutes = minutes % 60;
        return remainingMinutes === 0 ? `${hours}h` : `${hours}h ${remainingMinutes}min`;
    } else {
        const days = Math.floor(minutes / 1440);
        const remainingHours = Math.floor((minutes % 1440) / 60);
        return remainingHours === 0 ? `${days}d` : `${days}d ${remainingHours}h`;
    }
};

// Status filter options
const STATUS_FILTERS = [
    { label: 'All statuses', value: 'all' },
    { label: 'Pending', value: 'pending' },
    { label: 'Active', value: 'active' },
    { label: 'Paused', value: 'paused' },
    { label: 'Done', value: 'completed' },
    { label: 'Cancelled', value: 'cancelled' },
    { label: 'Failed', value: 'failed' },
    { label: 'Hidden', value: 'hidden' },
];

export function OrdersTable({
    isLoading = false,
    isMobile = false,
    active = true,
}: OrdersTableProps) {
    const [sortColumn, setSortColumn] = useState<keyof TWAPOrderResponse>('start_time');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [searchTerm, setSearchTerm] = useState<string>('');
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();

    // State for managing data
    const [internalLoading, setInternalLoading] = useState<boolean>(false);
    const [twapOrders, setTwapOrders] = useState<TWAPOrderResponse[]>([]);

    // Filter states
    const [statusFilter, setStatusFilter] = useState<string>('all');
    const [netuidFilter, setNetuidFilter] = useState<string>('');
    const [hideCancelled, setHideCancelled] = useState<boolean>(true);
    const [hideCompleted, setHideCompleted] = useState<boolean>(false);
    const [hideHidden, setHideHidden] = useState<boolean>(true);
    const [showFilters, setShowFilters] = useState<boolean>(false);

    // Action states
    const [actionLoading, setActionLoading] = useState<Record<string, boolean>>({});

    // Wallet authentication (orders API only serves the authenticated wallet)
    const [needsAuth, setNeedsAuth] = useState<boolean>(false);
    const [isSigningIn, setIsSigningIn] = useState<boolean>(false);

    // Error dialog states
    const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
    const [errorDialogOpen, setErrorDialogOpen] = useState<boolean>(false);

    // Access wallet context
    const { isConnected, selectedAccount, openModal } = useWallet();

    // Fetch TWAP orders when wallet is connected
    useEffect(() => {
        if (isConnected && selectedAccount) {
            fetchTWAPOrders();
        } else {
            setTwapOrders([]);
        }
    }, [isConnected, selectedAccount]);

    // Auto-refresh every minute when wallet is connected and this tab is showing.
    const activeRef = useRef(active);
    activeRef.current = active;
    useEffect(() => {
        if (!isConnected || !selectedAccount) return;

        const interval = setInterval(() => {
            if (!activeRef.current) return;
            fetchTWAPOrders();
        }, 60000); // 60 seconds = 1 minute

        return () => clearInterval(interval);
    }, [isConnected, selectedAccount]);

    const fetchTWAPOrders = useCallback(async () => {
        if (!selectedAccount) return;

        setInternalLoading(true);

        try {
            // Orders are scoped to the authenticated wallet; check the session
            // passively so we can show a sign-in prompt instead of erroring
            if (!(await isWalletAuthenticated(selectedAccount.address))) {
                setNeedsAuth(true);
                setTwapOrders([]);
                return;
            }
            setNeedsAuth(false);

            const orders = await listTWAPOrders({
                controller_account: selectedAccount.address,
            });
            setTwapOrders(orders);
        } catch (error) {
            console.error('Error fetching TWAP orders:', error);
        } finally {
            setInternalLoading(false);
        }
    }, [selectedAccount]);

    // A hidden panel skips its timer, so show it again by fetching. The ref
    // starts true, so the first mount is left to the effect above.
    const wasActiveRef = useRef(active);
    useEffect(() => {
        const becameActive = active && !wasActiveRef.current;
        wasActiveRef.current = active;
        if (becameActive && isConnected && selectedAccount) {
            fetchTWAPOrders();
        }
    }, [active, isConnected, selectedAccount, fetchTWAPOrders]);

    const handleSignIn = useCallback(async () => {
        if (!selectedAccount) return;

        setIsSigningIn(true);
        try {
            await ensureWalletAuthenticated(selectedAccount);
            await fetchTWAPOrders();
        } catch (error) {
            console.error('Error authenticating wallet:', error);
        } finally {
            setIsSigningIn(false);
        }
    }, [selectedAccount, fetchTWAPOrders]);

    // Apply filters
    const filteredOrders = useMemo(() => {
        let result = twapOrders;

        if (searchTerm.trim()) {
            const term = searchTerm.trim().toLowerCase();
            result = result.filter(
                (order: TWAPOrderResponse) =>
                    order.controller_account.toLowerCase().includes(term) ||
                    order.proxy_account.toLowerCase().includes(term) ||
                    order.netuid.toString().includes(term) ||
                    (order.validator_hotkey && order.validator_hotkey.toLowerCase().includes(term))
            );
        }

        if (statusFilter !== 'all') {
            result = result.filter((order: TWAPOrderResponse) => order.status === statusFilter);
        }

        if (netuidFilter.trim()) {
            const netuid = parseInt(netuidFilter.trim());
            if (!isNaN(netuid)) {
                result = result.filter((order: TWAPOrderResponse) => order.netuid === netuid);
            }
        }

        if (hideCancelled) {
            result = result.filter((order: TWAPOrderResponse) => order.status !== 'cancelled');
        }
        if (hideCompleted) {
            result = result.filter((order: TWAPOrderResponse) => order.status !== 'completed');
        }
        if (hideHidden) {
            result = result.filter((order: TWAPOrderResponse) => order.status !== 'hidden');
        }

        return result;
    }, [
        twapOrders,
        searchTerm,
        statusFilter,
        netuidFilter,
        hideCancelled,
        hideCompleted,
        hideHidden,
    ]);

    // Sorted orders
    const sortedOrders = useMemo(() => {
        return [...filteredOrders].sort((a, b) => {
            if (sortColumn === 'start_time' || sortColumn === 'end_time') {
                const dateA = new Date(a[sortColumn] || 0);
                const dateB = new Date(b[sortColumn] || 0);
                return sortDirection === 'asc'
                    ? dateA.getTime() - dateB.getTime()
                    : dateB.getTime() - dateA.getTime();
            } else if (typeof a[sortColumn] === 'string' && typeof b[sortColumn] === 'string') {
                return sortDirection === 'asc'
                    ? (a[sortColumn] as string).localeCompare(b[sortColumn] as string)
                    : (b[sortColumn] as string).localeCompare(a[sortColumn] as string);
            } else if (typeof a[sortColumn] === 'number' && typeof b[sortColumn] === 'number') {
                return sortDirection === 'asc'
                    ? (a[sortColumn] as number) - (b[sortColumn] as number)
                    : (b[sortColumn] as number) - (a[sortColumn] as number);
            }
            return 0;
        });
    }, [filteredOrders, sortColumn, sortDirection]);

    // Column definitions
    const COLUMN_DEFINITIONS = useMemo<Column[]>(
        () => [
            {
                key: 'status',
                label: 'Status',
                tooltip: 'Current status of the TWAP order',
                textAlign: 'right',
                width: '140px',
                format: (value: string) => {
                    const statusConfig = {
                        pending: { icon: FiClock, color: 'text-yellow-400' },
                        active: { icon: FiPlay, color: 'text-blue-400' },
                        completed: { icon: FiCheckCircle, color: 'text-emerald-400' },
                        cancelled: { icon: FiXCircle, color: 'text-gray-400' },
                        failed: { icon: FiXCircle, color: 'text-rose-400' },
                        paused: { icon: FiPause, color: 'text-orange-400' },
                        hidden: { icon: FiEyeOff, color: 'text-gray-400' },
                    };

                    const config = statusConfig[value as keyof typeof statusConfig] || {
                        icon: FiSettings,
                        color: 'text-muted-foreground',
                    };
                    const Icon = config.icon;

                    return (
                        <span className={`flex items-center justify-end gap-1 ${config.color}`}>
                            <Icon className="size-icon-sm" />
                            {value === 'completed'
                                ? 'Done'
                                : value.charAt(0).toUpperCase() + value.slice(1)}
                        </span>
                    );
                },
            },
            {
                key: 'netuid',
                label: 'SN',
                tooltip: 'Subnet ID for the TWAP order',
                textAlign: 'right',
                width: '100px',
                format: (value: number) => (
                    <Link
                        href={`/subnets/${value}`}
                        prefetch={false}
                        className="text-foreground flex items-center justify-start gap-1 font-medium hover:underline"
                    >
                        <SubnetLogo netuid={value} className="h-4 w-4" />
                        {value}
                    </Link>
                ),
            },
            {
                key: 'direction',
                label: 'Type',
                tooltip: 'Buy or Sell direction',
                textAlign: 'right',
                width: '110px',
                format: (value: string) =>
                    value === 'buy' ? (
                        <span className="text-up flex items-center justify-start gap-1">
                            <FiArrowRight className="size-icon-sm" />
                            Buy
                        </span>
                    ) : (
                        <span className="text-down flex items-center justify-start gap-1">
                            <FiArrowLeft className="size-icon-sm" />
                            Sell
                        </span>
                    ),
            },
            {
                key: 'total_amount',
                label: 'Amount',
                tooltip: 'Total amount for the TWAP order',
                textAlign: 'right',
                width: '130px',
                format: (value: number) => (
                    <span className="font-medium">{formatNumber(value, 4)}</span>
                ),
            },
            {
                key: 'frequency',
                label: 'Freq',
                tooltip: 'Execution frequency for the TWAP order',
                textAlign: 'right',
                width: '110px',
                format: (value: string) => <span className="text-xs">{value}</span>,
            },
            {
                key: 'running_time_minutes',
                label: 'Duration',
                tooltip: 'Total running time for the TWAP order',
                textAlign: 'right',
                width: '140px',
                format: (value: number) => (
                    <span className="text-xs">{formatRunningTime(value)}</span>
                ),
            },
            {
                key: 'start_time',
                label: 'Start',
                tooltip: 'When the TWAP order started',
                textAlign: 'right',
                width: '150px',
                format: value => (
                    <span className="font-mono text-xs">
                        {formatTimestamp(value, { mode: timeMode })}
                    </span>
                ),
                headerComponent: () => (
                    <div className="flex items-center justify-end gap-1">
                        <span>Start</span>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={e => {
                                e.preventDefault();
                                e.stopPropagation();
                                toggleTimeDisplayMode();
                            }}
                            className="ml-1 h-5 w-5 rounded-sm border-gray-700 p-0"
                            title={timeDisplayModeTitle(timeMode)}
                        >
                            {timeMode === 'relative' ? (
                                <MdSchedule className="size-icon-md" />
                            ) : timeMode === 'utc' ? (
                                <FiGlobe className="size-icon-md" />
                            ) : (
                                <MdCalendarToday className="size-icon-md" />
                            )}
                        </Button>
                    </div>
                ),
            },

            {
                key: 'completed_orders',
                label: 'Done',
                tooltip: 'Order completion progress (completed/total)',
                textAlign: 'right',
                width: '110px',
                format: (value: number, item?: TWAPOrderResponse) => {
                    const total = item?.total_orders || 0;
                    const completed = value || 0;
                    const remaining = item?.remaining_orders || 0;

                    return (
                        <span className="font-medium">
                            {completed}/{total}
                        </span>
                    );
                },
            },
            {
                key: 'average_filled_price',
                label: 'Avg Price',
                tooltip: 'Average price at which the TWAP order was filled',
                textAlign: 'right',
                width: '150px',
                format: (value: number) => {
                    if (value === null || value === undefined || value === 0) {
                        return null;
                    }
                    return <span className="font-mono text-xs">{value.toFixed(6)}</span>;
                },
            },
            {
                key: 'id' as keyof TWAPOrderResponse,
                label: 'Actions',
                tooltip: 'Pause, resume, cancel, or hide order',
                textAlign: 'right',
                width: '140px',
                format: (value: number, item?: TWAPOrderResponse) => {
                    if (!item) return null;

                    const isActive = item.status === 'active';
                    const isPaused = item.status === 'paused' || item.status === 'failed';
                    const isFailed = item.status === 'failed';
                    const canPause = isActive;
                    const canResume = isPaused;
                    const canViewErrors = isFailed;
                    const isLoading = actionLoading[item.id];

                    if (item.status === 'cancelled' || item.status === 'hidden') return null;

                    if (item.status === 'completed') {
                        return (
                            <div className="flex items-center justify-end gap-1">
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={async () => {
                                                    setActionLoading(prev => ({
                                                        ...prev,
                                                        [item.id]: true,
                                                    }));
                                                    try {
                                                        await hideTWAPOrder(item.id);
                                                        await fetchTWAPOrders();
                                                    } catch (error) {
                                                        console.error(
                                                            'Error hidding order:',
                                                            error
                                                        );
                                                    } finally {
                                                        setActionLoading(prev => ({
                                                            ...prev,
                                                            [item.id]: false,
                                                        }));
                                                    }
                                                }}
                                                disabled={isLoading}
                                                className="hover:bg-warning/20 h-6 w-6 p-0"
                                            >
                                                {isLoading ? (
                                                    <FiLoader className="size-icon-md animate-spin" />
                                                ) : (
                                                    <FiEyeOff className="size-icon-md text-warning" />
                                                )}
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="left">Hide order</TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </div>
                        );
                    }

                    // For other statuses, show full actions including cancel
                    return (
                        <div className="flex items-center justify-end gap-1">
                            {canPause && (
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => handlePauseOrder(item.id)}
                                                disabled={isLoading}
                                                className="hover:bg-warning/20 h-6 w-6 p-0"
                                            >
                                                {isLoading ? (
                                                    <FiLoader className="size-icon-md animate-spin" />
                                                ) : (
                                                    <FiPause className="size-icon-md text-warning" />
                                                )}
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="left">Pause order</TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            )}
                            {canResume && (
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => handleResumeOrder(item.id)}
                                                disabled={isLoading}
                                                className="hover:bg-up/20 h-6 w-6 p-0"
                                            >
                                                {isLoading ? (
                                                    <FiLoader className="size-icon-md animate-spin" />
                                                ) : (
                                                    <FiPlay className="size-icon-md text-up" />
                                                )}
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="left">Resume order</TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            )}
                            {canViewErrors && (
                                <TooltipProvider delayDuration={0}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => handleViewErrors(item.id.toString())}
                                                className="text-down hover:bg-down/20 hover:text-down h-6 w-6 p-0"
                                            >
                                                <FiAlertOctagon className="size-icon-md" />
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent side="left">
                                            View error details
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            )}
                            <TooltipProvider delayDuration={0}>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={async () => {
                                                setActionLoading(prev => ({
                                                    ...prev,
                                                    [item.id]: true,
                                                }));
                                                try {
                                                    await cancelTWAPOrder(item.id);
                                                    await fetchTWAPOrders();
                                                } catch (error) {
                                                    console.error('Error cancelling order:', error);
                                                } finally {
                                                    setActionLoading(prev => ({
                                                        ...prev,
                                                        [item.id]: false,
                                                    }));
                                                }
                                            }}
                                            disabled={isLoading}
                                            className="hover:bg-down/20 h-6 w-6 p-0"
                                        >
                                            {isLoading ? (
                                                <FiLoader className="size-icon-md animate-spin" />
                                            ) : (
                                                <FiXCircle className="size-icon-md text-down" />
                                            )}
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent side="left">Cancel order</TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        </div>
                    );
                },
            },
        ],
        [timeMode]
    );

    const handleSort = (column: keyof TWAPOrderResponse) => {
        const newDirection =
            sortColumn === column ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'asc';
        setSortDirection(newDirection);
        setSortColumn(column);
    };

    // Action handlers
    const handlePauseOrder = async (orderId: number) => {
        setActionLoading(prev => ({ ...prev, [orderId]: true }));
        try {
            await pauseTWAPOrder(orderId);
            await fetchTWAPOrders();
        } catch (error) {
            console.error('Error pausing order:', error);
        } finally {
            setActionLoading(prev => ({ ...prev, [orderId]: false }));
        }
    };

    const handleResumeOrder = async (orderId: number) => {
        setActionLoading(prev => ({ ...prev, [orderId]: true }));
        try {
            await resumeTWAPOrder(orderId);
            await fetchTWAPOrders();
        } catch (error) {
            console.error('Error resuming order:', error);
        } finally {
            setActionLoading(prev => ({ ...prev, [orderId]: false }));
        }
    };

    // Error dialog handlers
    const handleViewErrors = (orderId: string) => {
        setSelectedOrderId(orderId);
        setErrorDialogOpen(true);
    };

    const handleCloseErrorDialog = () => {
        setErrorDialogOpen(false);
        setSelectedOrderId(null);
    };

    const effectiveLoading = isLoading || internalLoading;

    // Show connection message if wallet is not connected
    if (!isConnected || !selectedAccount) {
        return (
            <Card className="w-full">
                <CardHeader className="pb-2">
                    <CardTitle className="text-md flex items-center font-semibold">
                        <FiRadio className="mr-1 h-3 w-3" />
                        TWAP Orders
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="flex items-center justify-center rounded-md border py-16">
                        <div className="flex flex-col items-center text-center">
                            <FiSettings className="text-muted-foreground mx-auto mb-4 h-8 w-8" />
                            <Button onClick={() => openModal()} className="mb-2">
                                Connect Wallet
                            </Button>
                            <p className="text-muted-foreground text-sm">to view TWAP orders</p>
                        </div>
                    </div>
                </CardContent>
            </Card>
        );
    }

    // Prompt for wallet authentication if the session isn't signed in
    if (needsAuth) {
        return (
            <Card className="w-full">
                <CardHeader className="pb-2">
                    <CardTitle className="text-md flex items-center font-semibold">
                        <FiRadio className="mr-1 h-3 w-3" />
                        TWAP Orders
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="flex items-center justify-center rounded-md border py-16">
                        <div className="flex flex-col items-center text-center">
                            <FiSettings className="text-muted-foreground mx-auto mb-4 h-8 w-8" />
                            <Button onClick={handleSignIn} disabled={isSigningIn} className="mb-2">
                                {isSigningIn ? (
                                    <FiLoader className="mr-1 h-3 w-3 animate-spin" />
                                ) : null}
                                {isSigningIn ? 'Signing in...' : 'Sign In'}
                            </Button>
                            <p className="text-muted-foreground text-sm">
                                Sign a message with your wallet to view your TWAP orders
                            </p>
                        </div>
                    </div>
                </CardContent>
            </Card>
        );
    }

    return (
        <>
            <Card className={`w-full ${isMobile ? 'px-0' : ''}`}>
                <CardHeader className={`pb-2 ${isMobile ? 'px-2' : 'px-3'}`}>
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <CardTitle className="text-md flex items-center font-semibold">
                                <FiRadio className="mr-1 h-3 w-3" />
                                TWAP Orders
                            </CardTitle>
                        </div>
                        <div className="flex items-center gap-2">
                            <TooltipProvider delayDuration={0}>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => setShowFilters(!showFilters)}
                                            className={`h-8 border-gray-700 bg-black/20 px-2 ${showFilters ? 'text-primary' : ''}`}
                                        >
                                            <FiFilter className="size-icon-md mr-1" />
                                            Filters
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent side="bottom">
                                        Toggle filter options
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={fetchTWAPOrders}
                                disabled={effectiveLoading}
                                className="h-8 border-gray-700 bg-black/20 px-2"
                            >
                                {effectiveLoading ? (
                                    <FiLoader className="size-icon-md mr-1 animate-spin" />
                                ) : (
                                    <FiRefreshCcw className="size-icon-md mr-1" />
                                )}
                                Refresh
                            </Button>
                        </div>
                    </div>
                </CardHeader>
                <CardContent className={isMobile ? 'px-0' : 'px-3'}>
                    {/* Search and filter controls */}
                    <div className="mb-4 flex flex-col space-y-2">
                        {/* Filter options */}
                        {showFilters && (
                            <div className="flex flex-wrap gap-3 rounded-md border border-gray-800 bg-black/20 p-2">
                                {/* Status filter */}
                                <div className="flex min-w-[140px] flex-col gap-1">
                                    <label className="text-muted-foreground flex items-center text-xs">
                                        <FiTag className="size-icon-sm mr-1" /> Status
                                    </label>
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                className="bg-sunken/30 h-7 justify-between text-xs"
                                            >
                                                {STATUS_FILTERS.find(s => s.value === statusFilter)
                                                    ?.label || 'All statuses'}
                                                <FiArrowDown className="size-icon-md ml-1" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent className="bg-sunken/90 min-w-[140px]">
                                            {STATUS_FILTERS.map(option => (
                                                <DropdownMenuItem
                                                    key={option.value}
                                                    className="cursor-pointer text-xs"
                                                    onClick={() => setStatusFilter(option.value)}
                                                >
                                                    {option.label}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </div>

                                {/* Netuid filter */}
                                <div className="flex min-w-[120px] flex-col gap-1">
                                    <label className="text-muted-foreground flex items-center text-xs">
                                        <FiHash className="size-icon-sm mr-1" /> Subnet ID
                                    </label>
                                    <Input
                                        type="number"
                                        min={0}
                                        max={254}
                                        placeholder="Any"
                                        value={netuidFilter}
                                        onChange={e => setNetuidFilter(e.target.value)}
                                        className="h-7 border-gray-700 bg-black/30 text-xs"
                                    />
                                </div>

                                {/* Hide filter */}
                                <div className="flex min-w-[200px] flex-col gap-1">
                                    <label className="text-muted-foreground flex items-center text-xs">
                                        <FiEyeOff className="size-icon-sm mr-1" /> Hide Orders
                                    </label>
                                    <div className="flex h-7 items-center space-x-2 rounded-md border border-gray-700 bg-black/30 px-2">
                                        <Checkbox
                                            id="hide-cancelled"
                                            checked={hideCancelled}
                                            onCheckedChange={checked => setHideCancelled(!!checked)}
                                            icon={FiEyeOff}
                                            className="data-[state=checked]:bg-primary data-[state=checked]:border-primary h-4 w-4 border-gray-600"
                                        />
                                        <label
                                            htmlFor="hide-cancelled"
                                            className="text-muted-foreground cursor-pointer text-xs"
                                        >
                                            Cancelled
                                        </label>

                                        <Checkbox
                                            id="hide-completed"
                                            checked={hideCompleted}
                                            onCheckedChange={checked => setHideCompleted(!!checked)}
                                            icon={FiEyeOff}
                                            className="data-[state=checked]:bg-primary data-[state=checked]:border-primary h-4 w-4 border-gray-600"
                                        />
                                        <label
                                            htmlFor="hide-completed"
                                            className="text-muted-foreground cursor-pointer text-xs"
                                        >
                                            Completed
                                        </label>

                                        <Checkbox
                                            id="hide-hidden"
                                            checked={hideHidden}
                                            onCheckedChange={checked => setHideHidden(!!checked)}
                                            icon={FiEyeOff}
                                            className="data-[state=checked]:bg-primary data-[state=checked]:border-primary h-4 w-4 border-gray-600"
                                        />
                                        <label
                                            htmlFor="hide-hidden"
                                            className="text-muted-foreground cursor-pointer text-xs"
                                        >
                                            Hidden
                                        </label>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    {effectiveLoading && twapOrders.length === 0 ? (
                        <div className="flex items-center justify-center py-8">
                            <FiLoader className="size-icon-2xl animate-spin" />
                        </div>
                    ) : (
                        <DragScrollWrapper className="max-h-[70vh] overflow-y-auto">
                            <Table noScrollWrapper>
                                <TableHeader>
                                    <TableRow>
                                        {COLUMN_DEFINITIONS.map(column => (
                                            <TableHead
                                                key={column.key as string}
                                                className={`font-bold ${column.textAlign === 'left' ? 'text-left' : 'text-right'} ${column.key === 'id' ? 'bg-background sticky right-0 z-20' : ''}`}
                                                style={{
                                                    width: column.width,
                                                    minWidth: column.width,
                                                    maxWidth: column.width,
                                                }}
                                            >
                                                <TooltipProvider delayDuration={0}>
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <span
                                                                role="button"
                                                                tabIndex={0}
                                                                onClick={() =>
                                                                    handleSort(column.key)
                                                                }
                                                                onKeyDown={e => {
                                                                    if (
                                                                        e.key === 'Enter' ||
                                                                        e.key === ' '
                                                                    ) {
                                                                        e.preventDefault();
                                                                        handleSort(column.key);
                                                                    }
                                                                }}
                                                                className={`flex w-full items-center gap-1 rounded-md px-2 py-1.5 select-none hover:bg-zinc-800 ${column.textAlign === 'left' ? 'justify-start' : 'justify-end'} focus:ring-primary focus:ring-2 focus:outline-none`}
                                                                aria-pressed={
                                                                    sortColumn === column.key
                                                                }
                                                            >
                                                                <span className="flex items-center gap-1">
                                                                    {column.headerComponent
                                                                        ? column.headerComponent()
                                                                        : column.label}
                                                                    {sortColumn === column.key ? (
                                                                        <SortArrow
                                                                            direction={
                                                                                sortDirection
                                                                            }
                                                                        />
                                                                    ) : null}
                                                                </span>
                                                            </span>
                                                        </TooltipTrigger>
                                                        {column.tooltip && (
                                                            <TooltipContent>
                                                                {column.tooltip}
                                                            </TooltipContent>
                                                        )}
                                                    </Tooltip>
                                                </TooltipProvider>
                                            </TableHead>
                                        ))}
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {sortedOrders.length > 0 ? (
                                        sortedOrders.map((order, index) => (
                                            <TableRow key={`${order.id}-${index}`}>
                                                {COLUMN_DEFINITIONS.map(column => (
                                                    <TableCell
                                                        key={`${order.id}-${column.key}`}
                                                        className={`overflow-hidden ${column.textAlign === 'left' ? 'text-left' : 'text-right'} ${column.key === 'id' ? 'bg-background sticky right-0 z-10' : ''}`}
                                                        style={{
                                                            width: column.width,
                                                            minWidth: column.width,
                                                            maxWidth: column.width,
                                                        }}
                                                    >
                                                        {column.format
                                                            ? column.format(
                                                                  order[column.key] as string,
                                                                  order
                                                              )
                                                            : (order[
                                                                  column.key
                                                              ] as React.ReactNode)}
                                                    </TableCell>
                                                ))}
                                            </TableRow>
                                        ))
                                    ) : (
                                        <TableRow>
                                            <TableCell
                                                colSpan={COLUMN_DEFINITIONS.length}
                                                className="py-6 text-center"
                                            >
                                                {searchTerm ||
                                                statusFilter !== 'all' ||
                                                netuidFilter.trim() ||
                                                hideCancelled ||
                                                hideCompleted
                                                    ? 'No TWAP order matches your filters.'
                                                    : 'No TWAP order found'}
                                            </TableCell>
                                        </TableRow>
                                    )}
                                </TableBody>
                            </Table>
                        </DragScrollWrapper>
                    )}
                </CardContent>
            </Card>

            {/* Error Details Dialog */}
            <TransactionErrorDialog
                isOpen={errorDialogOpen}
                onClose={handleCloseErrorDialog}
                orderId={selectedOrderId}
            />
        </>
    );
}
