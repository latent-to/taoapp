import Link from 'next/link';
import { FiBarChart2 } from 'react-icons/fi';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { formatNumber, getSubnetDisplayName } from '../utils/formatting';
import type { SubnetScreenerItem } from '@/types';

interface MostTradedCardProps {
    subnets: SubnetScreenerItem[];
    taoPrice: number;
}

/**
 * Card displaying most traded subnets by 1D volume.
 *
 * Replaces "Most traded" section in Explorer.tsx.
 * Benefits:
 * - Encapsulated display logic
 * - Consistent styling
 * - Reusable component
 */
export function MostTradedCard({ subnets, taoPrice }: MostTradedCardProps) {
    return (
        <div className="min-w-[210px] flex-1 rounded bg-[rgb(28,28,28)]/30 p-2 pb-1">
            <div className="mb-1 flex h-5 items-center justify-between">
                <h3 className="flex items-center gap-1 text-xs tracking-wider uppercase">
                    <FiBarChart2 className="h-4 w-4 text-amber-400" />
                    <span>Most traded</span>
                    <span className="text-muted-foreground ml-1 text-xs">1D Vol</span>
                </h3>
            </div>
            <div className="space-y-1">
                {subnets.map(subnet => (
                    <div key={subnet.netuid} className="flex items-center justify-between">
                        <div
                            className="flex items-center truncate pr-2"
                            style={{ maxWidth: '70%' }}
                        >
                            <SubnetLogo
                                netuid={subnet.netuid}
                                size="sm"
                                className="mr-1 flex-shrink-0"
                            />
                            <Link
                                href={`/subnets/${subnet.netuid}`}
                                prefetch={false}
                                className="text-muted-foreground hover:text-primary text-xs whitespace-nowrap hover:underline"
                            >
                                SN {subnet.netuid}
                            </Link>
                            <Link
                                href={`/subnets/${subnet.netuid}`}
                                prefetch={false}
                                className="hover:text-primary ml-2 truncate text-xs hover:underline"
                            >
                                {getSubnetDisplayName(subnet)}
                            </Link>
                        </div>
                        <span className="font-mono text-xs whitespace-nowrap sm:text-sm">
                            ${formatNumber((subnet.total_volume_tao_1d * taoPrice) / 1000000, 2)}M
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}
