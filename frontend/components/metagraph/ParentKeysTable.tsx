'use client';

import React, { useState, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { FiCheck, FiCopy, FiExternalLink } from 'react-icons/fi';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { TooltipProvider, TooltipTrigger, TooltipContent, Tooltip } from '@/components/ui/tooltip';
import Identicon from '@polkadot/react-identicon';
import { AddressDisplay } from '@/components/ui/address-display';
import { decimalFormatter } from '@/components/charts/chart-utils';
import Link from 'next/link';

export interface StakeData {
    rootStake: number;
    alphaStake: number;
    stakeWeight: number;
}

export interface ParentKeyData extends StakeData {
    percentage: number;
    address: string;
    take: number;
}

export interface ChildValidatorData extends StakeData {
    hotkey: string;
    take: number;
    percentage: number;
}

interface ParentKeysTableProps {
    parentKeys: ParentKeyData[];
    childValidator: ChildValidatorData;
    validatorIdentities: Map<string, string>;
}

export function ParentKeysTable({
    parentKeys,
    childValidator,
    validatorIdentities,
}: ParentKeysTableProps) {
    const [copiedAddress, setCopiedAddress] = useState<string | null>(null);

    // Child validator display data
    const childValidatorDisplay = useMemo(
        () => ({
            address: childValidator.hotkey,
            ...childValidator,
        }),
        [childValidator]
    );

    // Sort parent keys by stake weight (descending)
    const sortedParentKeys = useMemo(() => {
        return [...parentKeys].sort((a, b) => b.stakeWeight - a.stakeWeight);
    }, [parentKeys]);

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

    if (!parentKeys || parentKeys.length === 0) {
        return <div className="py-4 text-center text-sm text-gray-400">No parent keys found</div>;
    }

    return (
        <div className="flex justify-center">
            <div className="w-full overflow-x-auto">
                <Table className="w-full text-xs">
                    <TableHeader>
                        <TableRow>
                            <TableHead className="font-bold">Type</TableHead>
                            <TableHead className="font-bold">Address</TableHead>
                            <TableHead className="text-right font-bold">
                                <div className="flex items-center justify-end gap-1">
                                    Eff. Stake Weight
                                    <ClickableInfoTooltip
                                        content={
                                            <div className="space-y-2">
                                                <div className="text-gray-300">
                                                    18% of Root Stake + Alpha Stake. This is the
                                                    computed total stake value for a validator that
                                                    determines their consensus power and emissions
                                                    in a subnet.
                                                </div>
                                                <div className="text-gray-300">
                                                    This column multiplied by "Proportion" should
                                                    sum up to the value under its "Stake" column
                                                    above.
                                                </div>
                                                <div className="text-gray-300">
                                                    Read more here:{' '}
                                                    <a
                                                        href="https://docs.learnbittensor.org/glossary/#stake-weight"
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="inline-flex items-center gap-1 font-semibold text-blue-400 underline hover:text-blue-300"
                                                    >
                                                        <FiExternalLink className="inline-block h-3 w-3" />
                                                    </a>
                                                </div>
                                            </div>
                                        }
                                    />
                                </div>
                            </TableHead>
                            <TableHead className="text-right font-bold">
                                <div className="flex items-center justify-end gap-1">
                                    Root Stake
                                    <ClickableInfoTooltip
                                        content={
                                            'Amount of TAO staked on the Root subnet (Subnet 0) to this validator'
                                        }
                                    />
                                </div>
                            </TableHead>
                            <TableHead className="text-right font-bold">
                                <div className="flex items-center justify-end gap-1">
                                    Alpha Stake
                                    <ClickableInfoTooltip
                                        content={
                                            'Amount of Alpha (subnet-specific token) staked to this validator on the subnet'
                                        }
                                    />
                                </div>
                            </TableHead>
                            <TableHead className="text-right font-bold">
                                <div className="flex items-center justify-end gap-1">
                                    Take
                                    <ClickableInfoTooltip
                                        content={
                                            <div className="space-y-2">
                                                <div className="text-gray-300">
                                                    The take rate (cut) this key takes before
                                                    passing emissions to its nominators
                                                </div>
                                                <div className="text-gray-300">
                                                    Read more here:{' '}
                                                    <a
                                                        href="https://docs.learnbittensor.org/resources/glossary#nominator"
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="inline-flex items-center gap-1 font-semibold text-blue-400 underline hover:text-blue-300"
                                                    >
                                                        <FiExternalLink className="inline-block h-3 w-3" />
                                                    </a>
                                                </div>
                                            </div>
                                        }
                                    />
                                </div>
                            </TableHead>
                            <TableHead className="text-right font-bold">
                                <div className="flex items-center justify-end gap-1">
                                    Proportion
                                    <ClickableInfoTooltip
                                        content={
                                            <div className="text-gray-300">
                                                Read more here:{' '}
                                                <a
                                                    href="https://docs.learnbittensor.org/validators/child-hotkeys"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-1 font-semibold text-blue-400 underline hover:text-blue-300"
                                                >
                                                    <FiExternalLink className="inline-block h-3 w-3" />
                                                </a>
                                            </div>
                                        }
                                    />
                                </div>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {/* Child Validator Row */}
                        <TableRow className="group border-b-blue-500 bg-blue-900/20">
                            <TableCell className="p-2 text-center font-semibold text-blue-400">
                                Child
                            </TableCell>
                            <TableCell className="p-2">
                                <div className="flex items-center gap-2">
                                    <Identicon value={childValidatorDisplay.address} size={16} />
                                    {(() => {
                                        const validatorName = validatorIdentities.get(
                                            childValidatorDisplay.address
                                        );
                                        const displayText =
                                            validatorName ||
                                            `${childValidatorDisplay.address.substring(0, 8)}...${childValidatorDisplay.address.substring(childValidatorDisplay.address.length - 6)}`;

                                        // Show tooltip only when displaying validator name (not truncated hotkey)
                                        if (validatorName) {
                                            return (
                                                <TooltipProvider delayDuration={300}>
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <Link
                                                                href={`/validator/${childValidatorDisplay.address}`}
                                                                className="font-mono text-blue-400 hover:text-blue-300 hover:underline"
                                                            >
                                                                {displayText}
                                                            </Link>
                                                        </TooltipTrigger>
                                                        <TooltipContent className="font-mono">
                                                            {childValidatorDisplay.address}
                                                        </TooltipContent>
                                                    </Tooltip>
                                                </TooltipProvider>
                                            );
                                        } else {
                                            return (
                                                <AddressDisplay
                                                    address={childValidatorDisplay.address}
                                                    variant="hotkey"
                                                    head={8}
                                                    tail={6}
                                                    avatar={false}
                                                />
                                            );
                                        }
                                    })()}
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="h-4 w-4 p-0 opacity-0 transition-opacity group-hover:opacity-100"
                                        onClick={() =>
                                            copyToClipboard(childValidatorDisplay.address)
                                        }
                                    >
                                        {copiedAddress === childValidatorDisplay.address ? (
                                            <FiCheck size={10} className="text-green-500" />
                                        ) : (
                                            <FiCopy size={10} />
                                        )}
                                    </Button>
                                </div>
                            </TableCell>
                            <TableCell className="p-2 text-right font-mono text-amber-400">
                                {decimalFormatter(childValidatorDisplay.stakeWeight, 2)}
                            </TableCell>
                            <TableCell className="p-2 text-right font-mono">
                                {decimalFormatter(childValidatorDisplay.rootStake, 2)}
                            </TableCell>
                            <TableCell className="p-2 text-right font-mono">
                                {decimalFormatter(childValidatorDisplay.alphaStake, 2)}
                            </TableCell>
                            <TableCell className="p-2 text-right font-mono">
                                {childValidatorDisplay.take === 0
                                    ? '-'
                                    : `${(childValidatorDisplay.take * 100).toFixed(2)}%`}
                            </TableCell>
                            <TableCell className="p-2 text-right font-mono">
                                {(childValidatorDisplay.percentage * 100).toFixed(2)}%
                            </TableCell>
                        </TableRow>

                        {/* Spacer Row */}
                        <TableRow>
                            <TableCell colSpan={7} className="p-0"></TableCell>
                        </TableRow>

                        {/* Parent Keys Rows */}
                        {sortedParentKeys.map((parentKey, index) => (
                            <TableRow
                                key={`${parentKey.address}-${index}`}
                                className="group border-gray-700"
                            >
                                <TableCell className="p-2 text-center text-gray-400">
                                    Parent
                                </TableCell>
                                <TableCell className="p-2">
                                    <div className="flex items-center gap-2">
                                        <Identicon value={parentKey.address} size={16} />
                                        {(() => {
                                            const validatorName = validatorIdentities.get(
                                                parentKey.address
                                            );
                                            const displayText =
                                                validatorName ||
                                                `${parentKey.address.substring(0, 8)}...${parentKey.address.substring(parentKey.address.length - 6)}`;

                                            // Show tooltip only when displaying validator name (not truncated hotkey)
                                            if (validatorName) {
                                                return (
                                                    <TooltipProvider delayDuration={300}>
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <Link
                                                                    href={`/validator/${parentKey.address}`}
                                                                    className="font-mono text-xs text-blue-400 hover:text-blue-300 hover:underline"
                                                                >
                                                                    {displayText}
                                                                </Link>
                                                            </TooltipTrigger>
                                                            <TooltipContent className="font-mono">
                                                                {parentKey.address}
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    </TooltipProvider>
                                                );
                                            } else {
                                                return (
                                                    <AddressDisplay
                                                        address={parentKey.address}
                                                        variant="hotkey"
                                                        head={8}
                                                        tail={6}
                                                        avatar={false}
                                                        textClassName="text-xs"
                                                    />
                                                );
                                            }
                                        })()}
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-4 w-4 p-0 opacity-0 transition-opacity group-hover:opacity-100"
                                            onClick={() => copyToClipboard(parentKey.address)}
                                        >
                                            {copiedAddress === parentKey.address ? (
                                                <FiCheck size={10} className="text-green-500" />
                                            ) : (
                                                <FiCopy size={10} />
                                            )}
                                        </Button>
                                    </div>
                                </TableCell>
                                <TableCell className="p-2 text-right font-mono text-amber-400">
                                    {decimalFormatter(parentKey.stakeWeight, 2)}
                                </TableCell>
                                <TableCell className="p-2 text-right font-mono">
                                    {decimalFormatter(parentKey.rootStake, 2)}
                                </TableCell>
                                <TableCell className="p-2 text-right font-mono">
                                    {decimalFormatter(parentKey.alphaStake, 2)}
                                </TableCell>
                                <TableCell className="p-2 text-right font-mono">
                                    {parentKey.take === 0
                                        ? '-'
                                        : `${(parentKey.take * 100).toFixed(2)}%`}
                                </TableCell>
                                <TableCell className="p-2 text-right font-mono">
                                    {(parentKey.percentage * 100).toFixed(2)}%
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}
