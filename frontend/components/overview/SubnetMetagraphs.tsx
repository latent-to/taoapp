'use client';

import React, { useState, useEffect } from 'react';
import { FiChevronDown, FiFilter } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { MechanismData } from '@/types';
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { getMechanismData } from '@/lib/subtensor/metagraph';
import SubnetMetagraph from './SubnetMetagraph';
import { SubnetInfo } from '@/types';
import { ApiPromise } from '@polkadot/api';

interface SubnetMetagraphProps {
    isMobile: boolean;
    netuid: number;
    timestamp?: string;
    subnetInfo?: SubnetInfo;
}

export default function SubnetMetagraphs({
    isMobile,
    netuid,
    timestamp,
    subnetInfo,
}: SubnetMetagraphProps) {
    const [mechanisms, setMechanisms] = useState<number>(1);
    const [mechanismData, setMechanismData] = useState<MechanismData | undefined>();
    const [selectedMechanisms, setSelectedMechanisms] = useState<Set<number>>(new Set());
    const [showAllMechanisms, setShowAllMechanisms] = useState<boolean>(true);
    const { api, isConnected: isSubtensorApiConnected } = useSubtensorApi();

    useEffect(() => {
        const fetchData = async (api: ApiPromise) => {
            const mechanismData = await getMechanismData(api, netuid);
            setMechanisms(mechanismData.mechanismCount);
            setMechanismData(mechanismData);
            // Initialize with all mechanisms selected
            setSelectedMechanisms(
                new Set(Array.from({ length: mechanismData.mechanismCount }, (_, i) => i))
            );
        };

        if (api && isSubtensorApiConnected && api.isConnected) {
            fetchData(api);
        }
    }, [api, isSubtensorApiConnected, netuid]);

    if (mechanisms === 1)
        return (
            <SubnetMetagraph
                isMobile
                netuid={netuid}
                timestamp={timestamp}
                subnetInfo={subnetInfo}
            />
        );

    function formatEmissionSplit(emissionSplit: number) {
        return (emissionSplit * 100).toFixed(2) + '%';
    }

    if (mechanisms === 1)
        return (
            // Return early
            <SubnetMetagraph
                isMobile
                netuid={netuid}
                timestamp={timestamp}
                subnetInfo={subnetInfo}
            />
        );

    const handleToggleAllMechanisms = () => {
        if (showAllMechanisms) {
            // Don't allow deselecting all - keep everything selected
            return;
        } else {
            // If not showing all, select all
            setSelectedMechanisms(new Set(Array.from({ length: mechanisms }, (_, i) => i)));
            setShowAllMechanisms(true);
        }
    };

    const handleToggleMechanism = (mechanismId: number) => {
        const newSelected = new Set(selectedMechanisms);
        if (newSelected.has(mechanismId)) {
            newSelected.delete(mechanismId);
            // If nothing is selected, select everything
            if (newSelected.size === 0) {
                setSelectedMechanisms(new Set(Array.from({ length: mechanisms }, (_, i) => i)));
                setShowAllMechanisms(true);
                return;
            }
        } else {
            newSelected.add(mechanismId);
        }
        setSelectedMechanisms(newSelected);
        setShowAllMechanisms(newSelected.size === mechanisms);
    };

    const visibleMechanisms = Array.from({ length: mechanisms }, (_, i) => i).filter(mechanism_i =>
        selectedMechanisms.has(mechanism_i)
    );

    const getSelectionLabel = () => {
        if (showAllMechanisms) {
            return 'All Mechanisms';
        }
        if (selectedMechanisms.size === 0) {
            return 'Select Mechanisms';
        }
        if (selectedMechanisms.size === 1) {
            return `Mechanism ${Array.from(selectedMechanisms)[0]}`;
        }
        return `${selectedMechanisms.size} Mechanisms`;
    };

    return (
        <div className="space-y-4">
            <div className="flex items-center gap-4">
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="outline"
                            className="min-w-[240px] justify-between font-medium shadow-sm transition-shadow hover:shadow-md"
                        >
                            <div className="flex items-center gap-2">
                                <FiFilter className="h-4 w-4 opacity-70" />
                                <span>{getSelectionLabel()}</span>
                            </div>
                            <FiChevronDown className="h-4 w-4 opacity-50" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-[280px] p-2">
                        <DropdownMenuLabel className="text-muted-foreground px-2 text-xs font-semibold tracking-wider uppercase">
                            Filter Mechanisms
                        </DropdownMenuLabel>
                        <DropdownMenuSeparator className="my-2" />
                        <DropdownMenuCheckboxItem
                            checked={showAllMechanisms}
                            onCheckedChange={handleToggleAllMechanisms}
                            className="cursor-pointer py-2.5 pr-2 pl-8 font-medium"
                        >
                            All Mechanisms
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuSeparator className="my-2" />
                        <div className="max-h-[300px] overflow-y-auto">
                            {Array.from({ length: mechanisms }, (_, i) => i).map(mechanismId => {
                                const emissionPercent =
                                    mechanismData?.emissionSplit[mechanismId] || 0;
                                return (
                                    <DropdownMenuCheckboxItem
                                        key={mechanismId}
                                        checked={selectedMechanisms.has(mechanismId)}
                                        onCheckedChange={() => handleToggleMechanism(mechanismId)}
                                        className="cursor-pointer py-2.5 pr-2 pl-8"
                                    >
                                        <div className="flex w-full items-center justify-between gap-3">
                                            <span className="font-medium">
                                                Mechanism {mechanismId}
                                            </span>
                                            <span className="bg-primary/10 text-primary border-primary/20 inline-flex items-center border px-2 py-0.5 text-xs font-semibold">
                                                {formatEmissionSplit(emissionPercent)}
                                            </span>
                                        </div>
                                    </DropdownMenuCheckboxItem>
                                );
                            })}
                        </div>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            {/** Only show the first mechanism */}
            {visibleMechanisms.length == 1 && (
                <h3>
                    Mechanism ({visibleMechanisms[0]}){' '}
                    {formatEmissionSplit(
                        mechanismData?.emissionSplit[visibleMechanisms[0]] || 0
                    )}{' '}
                </h3>
            )}
            <SubnetMetagraph
                isMobile
                netuid={netuid}
                timestamp={timestamp}
                mechid={visibleMechanisms}
                subnetInfo={subnetInfo}
            />
        </div>
    );
}
