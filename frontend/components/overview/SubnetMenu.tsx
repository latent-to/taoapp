'use client';

import React, { useState, useEffect, useRef } from 'react';
import { FiSearch } from 'react-icons/fi';
import { DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { SubnetLogo } from '@/components/ui/subnet-logo';

interface Subnet {
    netuid: number;
    name: string;
    color: string;
}

interface SubnetMenuProps {
    subnets: Subnet[];
    onSelect?: (subnet: Subnet) => void;
    selectedSubnet?: number;
    className?: string;
    keepOpen?: boolean;
}

export function SubnetMenu({
    subnets,
    onSelect,
    selectedSubnet,
    className = 'max-h-[220px] w-[calc(100vw-2rem)] max-w-[350px] min-w-[320px] sm:w-auto',
    keepOpen = false,
}: SubnetMenuProps) {
    const [search, setSearch] = useState('');
    const searchInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        // We use a timeout to ensure that the focus is set after any potential DOM updates
        setTimeout(() => {
            searchInputRef.current?.focus();
        }, 0);
    });

    // Filter subnets based on search
    const filteredSubnets = subnets.filter(subnet => {
        if (!search) return true;
        const searchTerm = search.toLowerCase();
        return (
            subnet.name.toLowerCase().includes(searchTerm) ||
            subnet.netuid.toString().includes(searchTerm)
        );
    });

    return (
        <DropdownMenuContent
            className={`${className} border-[#334155] bg-[#0c101c]`}
            align="start"
            onCloseAutoFocus={e => {
                if (keepOpen) e.preventDefault();
            }}
        >
            <div className="border-b border-[#334155] bg-[#0c101c] px-3 py-2">
                <div className="relative">
                    <FiSearch className="text-muted-foreground absolute top-2 left-2 h-3 w-3" />
                    <input
                        ref={searchInputRef}
                        type="text"
                        placeholder="Search subnets..."
                        className="focus:ring-primary h-7 w-full rounded border border-[#334155] bg-[#0c101c] px-2 py-1 pr-2 pl-7 text-xs text-white focus:ring-1 focus:outline-none"
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        onMouseDown={e => e.stopPropagation()}
                        onKeyDown={e => e.stopPropagation()}
                    />
                </div>
            </div>

            <div className="max-h-[400px] overflow-y-auto py-1">
                {filteredSubnets.length === 0 ? (
                    <div className="text-muted-foreground p-2 text-center text-xs">
                        {subnets.length === 0 ? 'No subnets available' : 'No results found'}
                    </div>
                ) : (
                    filteredSubnets.map(subnet => (
                        <DropdownMenuItem
                            key={subnet.netuid}
                            className="cursor-pointer border-b border-[#334155] bg-[#0c101c] px-2 py-2 text-xs last:border-b-0 hover:bg-[#1a2233]"
                            onSelect={e => {
                                if (keepOpen) e.preventDefault();
                            }}
                            onClick={() => onSelect?.(subnet)}
                        >
                            <div className="flex items-center gap-2">
                                <SubnetLogo netuid={subnet.netuid} size="sm" />
                                <div className="flex flex-col">
                                    <span className="truncate font-medium">{subnet.name}</span>
                                    <span className="text-muted-foreground font-mono text-xs">
                                        Subnet {subnet.netuid}
                                    </span>
                                </div>
                            </div>
                        </DropdownMenuItem>
                    ))
                )}
            </div>
        </DropdownMenuContent>
    );
}
