'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
    FiCheck,
    FiCopy,
    FiChevronLeft,
    FiChevronRight,
    FiArrowUp,
    FiArrowDown,
    FiSearch,
    FiX,
    FiCheckCircle,
    FiXCircle,
    FiChevronsDown,
    FiChevronsUp,
    FiEdit3,
    FiDroplet,
    FiRefreshCw,
} from 'react-icons/fi';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { TooltipProvider, TooltipTrigger, TooltipContent, Tooltip } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import Identicon from '@polkadot/react-identicon';
import { AddressDisplay } from '@/components/ui/address-display';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useWallet } from '@/context/wallet-context';
import {
    getSubnetLiquidityPositions,
    getSubnetHyperparamsV2,
    getCurrentPrice,
} from '@/lib/subtensor-utils';
import { LiquidityRangeChart } from '@/components/liquidity/LiquidityRangeChart';
import { ModifyLiquidityPositionDialog } from '@/components/liquidity/ModifyLiquidityPositionDialog';
import { AddLiquidityPositionDialog } from '@/components/liquidity/AddLiquidityPositionDialog';
import { dataErrorMessage, logDataError } from '@/lib/data-error';

export interface LiquidityPosition {
    netuid: number;
    coldkey: string;
    id: number;
    feesAlpha: number;
    feesTao: number;
    liquidity: string;
    tickHighPrice: number;
    tickLowPrice: number;
    taoAmount: number;
    alphaAmount: number;
    positionSize: number;
    roi: number;
    inRange: 'below' | 'above' | 'between';
}

interface Column {
    key: keyof LiquidityPosition;
    label: string;
    tooltip?: string | React.ReactNode;
    format?: (value: any, item?: LiquidityPosition) => React.ReactNode;
    textAlign?: 'left' | 'right' | 'center';
    width?: string;
}

type SortableColumn = keyof LiquidityPosition;
type SortDirection = 'asc' | 'desc';

interface SubnetLiquidityProps {
    netuid: number;
    isMobile?: boolean;
}

export function SubnetLiquidity({ netuid, isMobile = false }: SubnetLiquidityProps) {
    const [positions, setPositions] = useState<LiquidityPosition[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [userLiquidityEnabled, setUserLiquidityEnabled] = useState<boolean | null>(null);
    const [currentPrice, setCurrentPrice] = useState<number>(0);
    const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
    const [searchTerm, setSearchTerm] = useState('');
    const [debouncedSearchTerm, setDebouncedSearchTerm] = useState('');
    const [currentPage, setCurrentPage] = useState(1);
    const [sortColumn, setSortColumn] = useState<SortableColumn>('inRange');
    const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
    const [modifyingPosition, setModifyingPosition] = useState<LiquidityPosition | null>(null);
    const [isModifyDialogOpen, setIsModifyDialogOpen] = useState(false);
    const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);

    const { api, isConnected: isSubtensorApiConnected, reconnect } = useSubtensorApi();
    const { selectedAccount } = useWallet();
    const pageSize = 50;
    const DEFAULT_LP_ADDRESS = '5EYCAe5jXJkWTv6niXygVnxL26GtURKkJCHJbswdhGzDESxH';

    // Column definitions
    const COLUMN_DEFINITIONS = useMemo(
        (): Column[] => [
            {
                key: 'id',
                label: 'ID',
                tooltip: 'Unique identifier for the liquidity position',
                textAlign: 'right',
                width: '90px',
                format: (value: number) => value,
            },
            {
                key: 'coldkey',
                label: 'Coldkey',
                tooltip: 'Coldkey address that owns this position',
                textAlign: 'left',
                width: '165px',
                format: (value: string) => {
                    if (value === DEFAULT_LP_ADDRESS) {
                        return 'Default';
                    }
                    return value;
                },
            },
            {
                key: 'taoAmount',
                label: 'TAO',
                tooltip: 'Amount of TAO tokens in this position',
                textAlign: 'right',
                width: '120px',
                format: (value: number) => decimalFormatter(value, 4),
            },
            {
                key: 'alphaAmount',
                label: 'Alpha',
                tooltip: 'Amount of Alpha tokens in this position',
                textAlign: 'right',
                width: '120px',
                format: (value: number) => decimalFormatter(value, 4),
            },
            {
                key: 'positionSize',
                label: 'Size',
                tooltip: 'Total size of the position in TAO',
                textAlign: 'right',
                width: '100px',
                format: (value: number) => decimalFormatter(value, 2),
            },
            {
                key: 'tickLowPrice',
                label: 'Low',
                tooltip: 'Lower bound price of the liquidity range',
                textAlign: 'right',
                width: '90px',
                format: (value: number, position?: LiquidityPosition) => {
                    if (position && position.coldkey === DEFAULT_LP_ADDRESS) {
                        return '0';
                    }
                    return decimalFormatter(value, 6);
                },
            },
            {
                key: 'tickHighPrice',
                label: 'High',
                tooltip: 'Upper bound price of the liquidity range',
                textAlign: 'right',
                width: '90px',
                format: (value: number, position?: LiquidityPosition) => {
                    if (position && position.coldkey === DEFAULT_LP_ADDRESS) {
                        return 'MAX';
                    }
                    if (value > 18446000000000000) {
                        return 'MAX';
                    }
                    return decimalFormatter(value, 6);
                },
            },
            {
                key: 'inRange',
                label: 'Range?',
                tooltip: (
                    <div className="space-y-2">
                        <div className="text-muted-foreground">
                            Position relative to current price:
                        </div>
                        <div className="flex items-center gap-2">
                            <FiChevronsDown className="size-icon-md text-brand" />
                            <span className="text-muted-foreground">
                                Below - Current price below range
                            </span>
                        </div>
                        <div className="flex items-center gap-2">
                            <FiCheckCircle className="size-icon-sm text-up" />
                            <span className="text-muted-foreground">
                                Between - Earning fees (active)
                            </span>
                        </div>
                        <div className="flex items-center gap-2">
                            <FiChevronsUp className="size-icon-md text-brand" />
                            <span className="text-muted-foreground">
                                Above - Current price above range
                            </span>
                        </div>
                    </div>
                ),
                textAlign: 'center',
                width: '80px',
                format: (value: 'below' | 'above' | 'between') => {
                    const config = {
                        below: { icon: FiChevronsDown, color: 'text-blue-300', label: 'Below' },
                        between: { icon: FiCheckCircle, color: 'text-green-400', label: 'Active' },
                        above: { icon: FiChevronsUp, color: 'text-blue-500', label: 'Above' },
                    };
                    const { icon: Icon, color } = config[value];
                    return (
                        <span className={`flex items-center justify-center ${color}`}>
                            <Icon className="size-icon-sm" />
                        </span>
                    );
                },
            },
            {
                key: 'feesAlpha',
                label: 'Alpha Fees',
                tooltip: 'Claimable Alpha fees from this position',
                textAlign: 'right',
                width: '100px',
                format: (value: number, item?: LiquidityPosition) => {
                    if (item && item.coldkey === DEFAULT_LP_ADDRESS) {
                        return '';
                    }
                    return decimalFormatter(value, 6);
                },
            },
            {
                key: 'feesTao',
                label: 'TAO Fees',
                tooltip: 'Claimable TAO fees from this position',
                textAlign: 'right',
                width: '100px',
                format: (value: number, item?: LiquidityPosition) => {
                    if (item && item.coldkey === DEFAULT_LP_ADDRESS) {
                        return '';
                    }
                    return decimalFormatter(value, 6);
                },
            },
            {
                key: 'roi',
                label: 'ROI',
                tooltip:
                    'Total cumulative return (not APY) earned from this liquidity position. The position only earns fees when the price is within the range. The tighter the range and the longer the price is within the range, the higher the ROI.',
                textAlign: 'right',
                width: '80px',
                format: (value: number, item?: LiquidityPosition) => {
                    if (item && item.coldkey === DEFAULT_LP_ADDRESS) {
                        return '';
                    }
                    return decimalFormatter(value * 100, 2, true);
                },
            },
        ],
        []
    );

    // Fetch data function
    const fetchData = async () => {
        if (!api || !isSubtensorApiConnected) return;

        try {
            setLoading(true);
            setError(null);

            const [liquidityPositions, hyperparams, price] = await Promise.all([
                getSubnetLiquidityPositions(api, netuid),
                getSubnetHyperparamsV2(api, netuid),
                getCurrentPrice(api, netuid),
            ]);

            setPositions(liquidityPositions);
            setUserLiquidityEnabled(hyperparams.userLiquidityEnabled);
            setCurrentPrice(price);
        } catch (err: unknown) {
            logDataError(err, 'liquidity positions');
            setError(dataErrorMessage(err, 'liquidity positions'));
        } finally {
            setLoading(false);
        }
    };

    // Fetch data on mount and when dependencies change
    useEffect(() => {
        if (!api || !isSubtensorApiConnected) return;
        fetchData();
    }, [api, netuid, isSubtensorApiConnected]);

    // Debounce search term
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearchTerm(searchTerm);
            setCurrentPage(1);
        }, 300);

        return () => clearTimeout(timer);
    }, [searchTerm]);

    // Filter data based on search term
    const filteredData = useMemo(() => {
        if (!debouncedSearchTerm.trim()) {
            return positions;
        }

        const searchLower = debouncedSearchTerm.toLowerCase();
        return positions.filter(position => {
            return (
                position.coldkey.toLowerCase().includes(searchLower) ||
                position.id.toString().includes(searchLower)
            );
        });
    }, [positions, debouncedSearchTerm]);

    // Sort the data
    const sortedData = useMemo(() => {
        if (!filteredData.length) return [];

        return [...filteredData].sort((a, b) => {
            // Default sorting: prioritize 'between' positions, then sort by positionSize
            if (sortColumn === 'inRange' && sortDirection === 'asc') {
                // First priority: 'between' positions
                if (a.inRange === 'between' && b.inRange !== 'between') return -1;
                if (b.inRange === 'between' && a.inRange !== 'between') return 1;

                // Within 'between' group, sort by positionSize (descending)
                if (a.inRange === 'between' && b.inRange === 'between') {
                    return b.positionSize - a.positionSize;
                }

                // For non-'between' positions, sort by positionSize (descending)
                return b.positionSize - a.positionSize;
            }

            const valueA = a[sortColumn];
            const valueB = b[sortColumn];

            // Special sorting for inRange enum (when not default)
            if (sortColumn === 'inRange') {
                const order = { between: 0, above: 1, below: 2 };
                const orderA = order[valueA as 'below' | 'above' | 'between'];
                const orderB = order[valueB as 'below' | 'above' | 'between'];

                if (sortDirection === 'asc') {
                    return orderA - orderB;
                } else {
                    return orderB - orderA;
                }
            }

            // Standard sorting for other columns
            if (sortDirection === 'asc') {
                return valueA > valueB ? 1 : -1;
            } else {
                return valueA < valueB ? 1 : -1;
            }
        });
    }, [filteredData, sortColumn, sortDirection]);

    // Get current page data
    const currentPositions = useMemo(() => {
        const startIndex = (currentPage - 1) * pageSize;
        return sortedData.slice(startIndex, startIndex + pageSize);
    }, [sortedData, currentPage, pageSize]);

    // Total number of pages
    const totalPages = useMemo(
        () => Math.ceil(sortedData.length / pageSize),
        [sortedData, pageSize]
    );

    // Copy to clipboard function
    const copyToClipboard = (text: string) => {
        navigator.clipboard
            .writeText(text)
            .then(() => {
                setCopiedAddress(text);
                setTimeout(() => {
                    setCopiedAddress(null);
                }, 2000);
            })
            .catch(err => {
                console.error('Failed to copy:', err);
            });
    };

    // Sorting function
    const handleSort = (column: keyof LiquidityPosition) => {
        const newDirection =
            sortColumn === column ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'desc';
        setSortDirection(newDirection);
        setSortColumn(column);

        if (sortColumn !== column) {
            setCurrentPage(1);
        }
    };

    // Get sort icon for column header
    const getSortIcon = (column: keyof LiquidityPosition) => {
        if (sortColumn !== column) return null;
        return sortDirection === 'asc' ? (
            <FiArrowUp className="ml-1 inline" size={12} />
        ) : (
            <FiArrowDown className="ml-1 inline" size={12} />
        );
    };

    // Pagination navigation
    const goToPage = (page: number) => {
        if (page >= 1 && page <= totalPages) {
            setCurrentPage(page);
        }
    };

    // Pagination controls component
    const PaginationControls = () => {
        if (totalPages <= 1) return null;

        return (
            <div className="flex items-center space-x-2">
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(1)}
                    disabled={currentPage === 1}
                    className="h-7 px-2"
                >
                    First
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(currentPage - 1)}
                    disabled={currentPage === 1}
                    className="h-7 px-1"
                >
                    <FiChevronLeft size={14} />
                </Button>
                <span className="text-muted-foreground text-sm">
                    Page {currentPage}/{totalPages}
                </span>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className="h-7 px-1"
                >
                    <FiChevronRight size={14} />
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(totalPages)}
                    disabled={currentPage === totalPages}
                    className="h-7 px-2"
                >
                    Last
                </Button>
            </div>
        );
    };

    // Show loading state
    if (loading) {
        return (
            <div className="flex items-center justify-center py-8">
                <LoadingSpinner message="Loading liquidity positions..." size="md" />
            </div>
        );
    }

    // Show error state
    if (error) {
        return (
            <div className="flex h-32 flex-col items-center justify-center gap-4">
                <div className="text-center">
                    <p className="text-muted-foreground mt-2 text-sm">{error}</p>
                </div>
                <Button size="sm" variant="outline" onClick={fetchData} disabled={loading}>
                    <FiRefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                    Refresh
                </Button>
            </div>
        );
    }

    // Show disabled state if user liquidity is not enabled
    if (userLiquidityEnabled === false) {
        return (
            <div className="flex h-32 items-center justify-center">
                <div className="text-center">
                    <div className="mb-2">
                        <FiXCircle className="text-down mx-auto h-8 w-8" />
                    </div>
                    <p className="text-muted-foreground text-sm">
                        User liquidity provision has not been enabled by this subnet owner
                    </p>
                </div>
            </div>
        );
    }

    // Show empty state
    if (!positions.length) {
        return (
            <div className="flex h-32 items-center justify-center">
                <div className="text-center">
                    <p className="text-muted-foreground mt-2 text-sm">
                        No liquidity positions found
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="w-full space-y-4">
            {/* Modify Position Dialog */}
            <ModifyLiquidityPositionDialog
                isOpen={isModifyDialogOpen}
                onClose={() => {
                    setIsModifyDialogOpen(false);
                    setModifyingPosition(null);
                    fetchData();
                }}
                position={modifyingPosition}
                currentPrice={currentPrice}
            />

            {/* Add Liquidity Position Dialog */}
            <AddLiquidityPositionDialog
                isOpen={isAddDialogOpen}
                onClose={() => {
                    setIsAddDialogOpen(false);
                    fetchData();
                }}
                netuid={netuid}
                currentPrice={currentPrice}
            />

            {/* Liquidity Range Chart */}
            <div className="rounded-lg border border-gray-800 bg-gray-900/20 p-4">
                <LiquidityRangeChart
                    positions={positions}
                    currentPrice={currentPrice}
                    loading={loading}
                />
            </div>

            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center space-x-4">
                    <h4 className="text-base font-semibold">Positions ({positions.length})</h4>
                    {!isMobile && (
                        <Button
                            onClick={() => setIsAddDialogOpen(true)}
                            size="sm"
                            className="animate-pulse-glow relative flex h-8 items-center gap-1.5 bg-blue-600 text-white hover:bg-blue-700"
                            style={{
                                animation: 'pulse-glow 2s ease-in-out infinite',
                            }}
                        >
                            <FiDroplet className="size-icon-md" />
                            Add Liquidity
                        </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={fetchData} disabled={loading}>
                        <FiRefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                        Refresh
                    </Button>
                    <style jsx>{`
                        @keyframes pulse-glow {
                            0%,
                            100% {
                                box-shadow: 0 0 8px rgba(59, 130, 246, 0.4);
                            }
                            50% {
                                box-shadow:
                                    0 0 10px rgba(59, 130, 246, 0.8),
                                    0 0 20px rgba(59, 130, 246, 0.4);
                            }
                        }
                    `}</style>
                    {debouncedSearchTerm && !isMobile && (
                        <span className="text-muted-foreground text-sm">
                            {filteredData.length} result{filteredData.length !== 1 ? 's' : ''} for "
                            {debouncedSearchTerm}"
                        </span>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {/* Mobile search results indicator */}
                    {isMobile && debouncedSearchTerm && (
                        <span className="text-muted-foreground text-sm">
                            {filteredData.length} result{filteredData.length !== 1 ? 's' : ''}
                        </span>
                    )}
                    {/* Search Input */}
                    <div className="relative">
                        <FiSearch className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400" />
                        <Input
                            placeholder={
                                isMobile ? 'Search...' : 'Search coldkeys, position IDs...'
                            }
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            className={`h-8 border-gray-700 bg-[rgb(28,28,28)]/20 pr-8 pl-10 text-sm ${isMobile ? 'w-40' : 'w-80'}`}
                        />
                        {searchTerm && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="absolute top-1/2 right-1 h-6 w-6 -translate-y-1/2 p-0 hover:bg-gray-700"
                                onClick={() => setSearchTerm('')}
                            >
                                <FiX className="h-3 w-3" />
                            </Button>
                        )}
                    </div>
                    <PaginationControls />
                </div>
            </div>

            <div className="max-h-[70vh] overflow-x-auto overflow-y-auto rounded-md border border-gray-800">
                <Table className="w-full table-fixed text-xs">
                    <TableHeader className="sticky top-0 z-10 bg-black/20">
                        <TableRow className="h-8 border-gray-800 hover:bg-black/30">
                            {COLUMN_DEFINITIONS.map(column => (
                                <TableHead
                                    key={column.key as string}
                                    className={`p-2 pr-3 pl-3 text-xs font-bold whitespace-nowrap ${column.textAlign === 'left' ? 'text-left' : column.textAlign === 'center' ? 'text-center' : 'text-right'}`}
                                    style={{
                                        width: column.width || '100px',
                                        minWidth: column.width || '100px',
                                        maxWidth: column.width || '100px',
                                    }}
                                >
                                    <TooltipProvider delayDuration={0}>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Button
                                                    variant="ghost"
                                                    onClick={() => handleSort(column.key)}
                                                    className={`flex h-6 w-full items-center gap-1 px-1 text-xs ${column.textAlign === 'left' ? 'justify-start' : 'justify-end'}`}
                                                >
                                                    <span className="flex items-center">
                                                        {column.label}
                                                        <span className="ml-1 inline-flex h-3 w-3 justify-center">
                                                            {getSortIcon(column.key)}
                                                        </span>
                                                    </span>
                                                </Button>
                                            </TooltipTrigger>
                                            {column.tooltip && (
                                                <TooltipContent className="max-w-[400px]">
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
                        {currentPositions.map((position, index) => (
                            <TableRow
                                key={`${position.id}-${position.coldkey}`}
                                className="group h-6 border-gray-800 hover:bg-black/20"
                            >
                                {COLUMN_DEFINITIONS.map(column => (
                                    <TableCell
                                        key={`${position.id}-${column.key}`}
                                        className={`overflow-hidden p-2 pr-3 pl-3 font-mono text-ellipsis whitespace-nowrap ${column.textAlign === 'left' ? 'text-left' : 'text-right'}`}
                                        style={{
                                            width: column.width || '100px',
                                            minWidth: column.width || '100px',
                                            maxWidth: column.width || '100px',
                                        }}
                                    >
                                        {column.key === 'coldkey' ? (
                                            <div className="flex items-center gap-1">
                                                {position.coldkey === DEFAULT_LP_ADDRESS ? (
                                                    <>
                                                        <Identicon
                                                            value={position.coldkey}
                                                            size={16}
                                                        />
                                                        Default
                                                    </>
                                                ) : (
                                                    <AddressDisplay
                                                        address={position.coldkey}
                                                        textClassName="text-xs"
                                                    />
                                                )}

                                                {selectedAccount?.address === position.coldkey && (
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-5 w-5 animate-pulse p-0"
                                                        onClick={() => {
                                                            setModifyingPosition(position);
                                                            setIsModifyDialogOpen(true);
                                                        }}
                                                    >
                                                        <FiEdit3
                                                            size={12}
                                                            className="text-yellow-400"
                                                        />
                                                    </Button>
                                                )}

                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-4 w-4 p-0 opacity-0 transition-opacity group-hover:opacity-100"
                                                    onClick={() =>
                                                        copyToClipboard(position.coldkey)
                                                    }
                                                >
                                                    {copiedAddress === position.coldkey ? (
                                                        <FiCheck
                                                            size={10}
                                                            className="text-green-500"
                                                        />
                                                    ) : (
                                                        <FiCopy size={10} />
                                                    )}
                                                </Button>
                                            </div>
                                        ) : (
                                            (() => {
                                                const value = position[column.key];
                                                if (
                                                    typeof value === 'number' &&
                                                    value === 0 &&
                                                    column.key !== 'id'
                                                ) {
                                                    return (
                                                        <span className="text-muted-foreground">
                                                            0
                                                        </span>
                                                    );
                                                }
                                                return column.format
                                                    ? column.format(value, position)
                                                    : value;
                                            })()
                                        )}
                                    </TableCell>
                                ))}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}
