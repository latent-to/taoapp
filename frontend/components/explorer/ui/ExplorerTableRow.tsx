import { memo, type ReactNode } from 'react';
import Link from 'next/link';
import { FiStar, FiAlertTriangle } from 'react-icons/fi';
import { TableRow, TableCell } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { isInactiveSubnet, getSubnetDisplayName } from '../utils/formatting';
import type { SubnetScreenerItem } from '@/types';
import type { ColumnAndFormat } from '../utils/constants';

interface ExplorerTableRowProps {
    item: SubnetScreenerItem;
    activeColumns: ColumnAndFormat[];
    watchlist: Set<number>;
    toggleWatchlist: (netuid: number) => void;
}

/**
 * Single row component for the Explorer table.
 * Renders subnet data with star button and dynamic columns.
 *
 * Memoized so parent re-renders only re-render rows whose props changed.
 * toggleWatchlist from useSubnetFilters is stable (useCallback).
 */
function ExplorerTableRowInner({
    item,
    activeColumns,
    watchlist,
    toggleWatchlist,
}: ExplorerTableRowProps) {
    const inactive = isInactiveSubnet(item);

    return (
        <TableRow
            style={{
                boxShadow: 'inset 0 0 0 0 rgba(255, 255, 255, 0)',
                transition: 'box-shadow 150ms ease-out, background-color 150ms ease-out',
            }}
            className={`group !h-[31px] !max-h-[31px] !min-h-[31px] border-gray-800 leading-[18px] transition-all duration-150 ease-out hover:bg-white/[0.02] sm:!h-[41px] sm:!max-h-[41px] sm:!min-h-[41px] sm:leading-[22px] ${inactive ? 'bg-gray-900/20 opacity-80' : ''} `}
            onMouseEnter={e => {
                e.currentTarget.style.boxShadow = 'inset 2px 0 0 0 rgba(59, 130, 246, 0.5)';
            }}
            onMouseLeave={e => {
                e.currentTarget.style.boxShadow = 'inset 0 0 0 0 rgba(255, 255, 255, 0)';
            }}
        >
            {/* Star button - sticky left */}
            <TableCell
                className={`sticky left-0 z-10 w-10 max-w-10 min-w-10 p-1 pr-2 pl-2 transition-colors duration-150 ease-out sm:p-2 sm:pr-3 sm:pl-3 ${inactive ? 'bg-[rgba(28,28,28,0.8)] group-hover:bg-[rgba(38,38,38,0.9)]' : 'bg-[rgb(28,28,28)] group-hover:bg-[rgb(35,35,35)]'} `}
            >
                <button
                    onClick={e => {
                        e.stopPropagation();
                        toggleWatchlist(item.netuid);
                    }}
                    className="focus:ring-primary-500 focus:ring-opacity-50 inline-flex items-center justify-center rounded p-1 transition-colors focus:ring-2 focus:outline-none"
                >
                    <FiStar
                        className={`h-4 w-4 ${watchlist.has(item.netuid) ? 'fill-yellow-400 text-yellow-400' : 'text-gray-500'}`}
                    />
                </button>
            </TableCell>

            {/* Dynamic columns */}
            {activeColumns.map(column => {
                const columnWidth = column.width || '100px';
                // Responsive width for mobile
                const mobileWidth = column.key === 'netuid' ? '30px' : '60px';

                // Sticky positioning for SN column
                const isSnColumn = column.key === 'netuid';
                const stickyStyles = isSnColumn
                    ? {
                          position: 'sticky' as const,
                          left: '40px',
                          zIndex: 10,
                          borderRight: '1px solid rgba(255, 255, 255, 0.1)',
                      }
                    : {};

                // SN column needs special hover class for sticky background
                const snColumnClass = isSnColumn
                    ? `transition-colors duration-150 ease-out ${inactive ? 'bg-[rgba(28,28,28,0.7)] group-hover:bg-[rgba(38,38,38,0.8)]' : 'bg-[rgb(28,28,28)] group-hover:bg-[rgb(35,35,35)]'}`
                    : '';

                return (
                    <TableCell
                        key={`${item.netuid}-${column.key as string}`}
                        className={`overflow-hidden p-1 pr-2 pl-2 text-xs whitespace-nowrap sm:p-2 sm:pr-3 sm:pl-3 sm:text-sm ${column.key === 'sparkline_24h' ? 'flex items-center' : 'text-ellipsis'} ${column.textAlign === 'left' ? 'text-left' : 'text-right'} ${snColumnClass} `}
                        style={{
                            width: columnWidth,
                            minWidth: mobileWidth,
                            maxWidth: columnWidth,
                            ...stickyStyles,
                        }}
                    >
                        {column.key === 'subnet_name' ? (
                            <div className="flex items-center gap-2">
                                <SubnetLogo
                                    netuid={item.netuid}
                                    size="sm"
                                    className="flex-shrink-0"
                                />
                                <Link
                                    href={`/subnets/${item.netuid}`}
                                    prefetch={false}
                                    className="hover:text-primary truncate hover:underline"
                                >
                                    {getSubnetDisplayName(item)}
                                </Link>
                                {inactive && (
                                    <Badge
                                        variant="outline"
                                        className="ml-2 flex h-5 items-center border-yellow-500/50 bg-yellow-500/20 text-[10px] text-yellow-500"
                                    >
                                        <FiAlertTriangle className="mr-1 h-3 w-3" />
                                        Inactive
                                    </Badge>
                                )}
                            </div>
                        ) : column.format ? (
                            column.format(item[column.key], item)
                        ) : (
                            (item[column.key] as ReactNode)
                        )}
                    </TableCell>
                );
            })}
        </TableRow>
    );
}

export const ExplorerTableRow = memo(ExplorerTableRowInner);
