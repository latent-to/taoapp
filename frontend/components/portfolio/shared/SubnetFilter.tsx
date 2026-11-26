import React, { useMemo } from 'react';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { SubnetLogo } from '@/components/ui/subnet-logo';

const ALL_SUBNETS = Array.from({ length: 128 }, (_, i) => i);

interface SubnetFilterProps {
    portfolioSubnets: number[];
    selectedSubnet: string;
    onSubnetChange: (subnet: string) => void;
}

export function SubnetFilter({
    portfolioSubnets,
    selectedSubnet,
    onSubnetChange,
}: SubnetFilterProps) {
    const portfolioSet = useMemo(() => new Set(portfolioSubnets), [portfolioSubnets]);
    const otherSubnets = useMemo(
        () => ALL_SUBNETS.filter(netuid => !portfolioSet.has(netuid)),
        [portfolioSet]
    );

    return (
        <Select
            value={selectedSubnet === 'all' ? 'all' : selectedSubnet.toString()}
            onValueChange={onSubnetChange}
        >
            <SelectTrigger className="h-8 w-[180px]">
                <SelectValue placeholder="Filter by subnet" />
            </SelectTrigger>
            <SelectContent className="max-h-[300px] overflow-y-auto">
                <SelectItem value="all">All Subnets</SelectItem>

                {portfolioSubnets.length > 0 && (
                    <>
                        <SelectSeparator />
                        <div className="text-muted-foreground px-2 py-1.5 text-xs font-medium">
                            In Portfolio
                        </div>
                        {portfolioSubnets.map(netuid => (
                            <SelectItem key={netuid} value={netuid.toString()}>
                                <span className="flex items-center gap-1">
                                    <SubnetLogo netuid={netuid} />
                                    SN {netuid}
                                </span>
                            </SelectItem>
                        ))}
                    </>
                )}

                {otherSubnets.length > 0 && (
                    <>
                        <SelectSeparator />
                        <div className="text-muted-foreground px-2 py-1.5 text-xs font-medium">
                            Other Subnets
                        </div>
                        {otherSubnets.map(netuid => (
                            <SelectItem key={netuid} value={netuid.toString()}>
                                <span className="text-muted-foreground flex items-center gap-1">
                                    <SubnetLogo netuid={netuid} />
                                    SN {netuid}
                                </span>
                            </SelectItem>
                        ))}
                    </>
                )}
            </SelectContent>
        </Select>
    );
}
