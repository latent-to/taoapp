'use client';

import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { SubnetLogo } from '@/components/ui/subnet-logo';

export interface OwnedSubnet {
    netuid: number;
    name: string;
}

interface SubnetPickerProps {
    netuid: number | null;
    onChange: (netuid: number | null) => void;
    /** Subnets whose owner coldkey is the connected account. */
    owned: OwnedSubnet[];
    disabled?: boolean;
}

const OTHER = '__other__';

/**
 * Picks the subnet to edit. Owned subnets are offered first as a convenience;
 * any netuid can be typed because ownership is enforced by the chain, not here.
 */
export function SubnetPicker({ netuid, onChange, owned, disabled }: SubnetPickerProps) {
    const isOwned = netuid !== null && owned.some(s => s.netuid === netuid);
    const [manual, setManual] = useState(false);
    // A netuid that is not in the owned list (from the URL, or typed) switches
    // the picker to manual mode and keeps it there, so the input never
    // vanishes: not when the owned list arrives later, and not while the user
    // clears the field to type another value.
    useEffect(() => {
        if (netuid !== null && owned.length > 0 && !isOwned) setManual(true);
    }, [netuid, owned, isOwned]);
    const showManual = manual || owned.length === 0;

    return (
        <div className="grid gap-4 sm:grid-cols-2">
            {owned.length > 0 && (
                <div className="space-y-1.5">
                    <Label className="text-xs font-medium">Your subnets</Label>
                    <Select
                        value={
                            showManual ? OTHER : netuid !== null && isOwned ? String(netuid) : ''
                        }
                        onValueChange={value => {
                            if (value === OTHER) {
                                setManual(true);
                                return;
                            }
                            setManual(false);
                            onChange(Number(value));
                        }}
                        disabled={disabled}
                    >
                        <SelectTrigger className="h-9">
                            <SelectValue placeholder="Select a subnet you own" />
                        </SelectTrigger>
                        <SelectContent>
                            {owned.map(subnet => (
                                <SelectItem key={subnet.netuid} value={String(subnet.netuid)}>
                                    <span className="flex items-center gap-2">
                                        <SubnetLogo netuid={subnet.netuid} className="h-4 w-4" />
                                        SN{subnet.netuid}
                                        {subnet.name ? ` · ${subnet.name}` : ''}
                                    </span>
                                </SelectItem>
                            ))}
                            <SelectItem value={OTHER}>Another netuid…</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            )}
            {showManual && (
                <div className="space-y-1.5">
                    <Label htmlFor="picker-netuid" className="text-xs font-medium">
                        Netuid
                    </Label>
                    <Input
                        id="picker-netuid"
                        type="number"
                        min={1}
                        step={1}
                        inputMode="numeric"
                        value={netuid ?? ''}
                        onChange={e => {
                            const raw = e.target.value;
                            if (raw === '') {
                                onChange(null);
                                return;
                            }
                            const parsed = Number.parseInt(raw, 10);
                            onChange(Number.isFinite(parsed) && parsed >= 1 ? parsed : null);
                        }}
                        placeholder="e.g. 4"
                        disabled={disabled}
                    />
                </div>
            )}
        </div>
    );
}
