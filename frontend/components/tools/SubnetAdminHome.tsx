'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { FiArrowRight, FiPackage, FiTag, FiUser } from 'react-icons/fi';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { useSubnetContext, useSubnetLiveRefresh } from '@/context/subnet-context';
import { useWallet } from '@/context/wallet-context';
import { ConnectionStrip } from './AdminToolFrame';
import { LogoHealthBadge } from './LogoHealthBadge';
import { useSubnetLogoUrl } from '@/hooks/use-subnet-logo-url';

const TOOLS = [
    {
        href: '/subnet-admin/identity',
        icon: <FiTag size={18} />,
        title: 'Subnet identity',
        description:
            'Name, links, logo and the TAO.app About page for a subnet you own. Sign in the browser or export for btcli.',
        audience: 'Subnet owners',
    },
    {
        href: '/subnet-admin/coldkey',
        icon: <FiUser size={18} />,
        title: 'Coldkey identity',
        description:
            'Name, links and image shown for your coldkey and its hotkeys across explorers. Needs a hotkey registered on a subnet.',
        audience: 'Validators & operators',
    },
    {
        href: '/subnet-admin/gamma',
        icon: <FiPackage size={18} />,
        title: 'Gamma settings and services',
        description:
            'Set subnet Gamma minting and publish service details from an eligible hotkey.',
        audience: 'Subnet owners & validators',
    },
];

/**
 * Landing page for /subnet-admin. Wallet and chain status live here once;
 * the individual tools do not repeat them. With a wallet connected the owned
 * subnets are listed with a logo health verdict each, so a broken logo is
 * visible before the owner opens the tool.
 */
export function SubnetAdminHome() {
    const { selectedAccount, isConnected } = useWallet();
    const { subnetScreenerItems } = useSubnetContext();
    useSubnetLiveRefresh();

    const owned = useMemo(() => {
        if (!selectedAccount) return [];
        return subnetScreenerItems
            .filter(s => s.netuid !== 0 && s.owner_coldkey === selectedAccount.address)
            .sort((a, b) => a.netuid - b.netuid);
    }, [subnetScreenerItems, selectedAccount]);

    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h2 className="text-xl font-bold">Subnet Admin</h2>
                    <p className="max-w-reading text-muted-foreground text-sm">
                        Owner and operator actions that write to the chain.
                    </p>
                </div>
                <ConnectionStrip />
            </div>

            <div className="max-w-form-workspace grid w-full gap-4 sm:grid-cols-2">
                {TOOLS.map(tool => (
                    <Link
                        key={tool.href}
                        href={tool.href}
                        className="bg-card hover:bg-interactive-hover flex flex-col justify-between rounded-md p-4 transition-colors"
                    >
                        <div>
                            <div className="text-foreground mb-2 flex items-center gap-2">
                                {tool.icon}
                                <span className="text-muted-foreground text-xs tracking-wide uppercase">
                                    {tool.audience}
                                </span>
                            </div>
                            <h3 className="font-semibold">{tool.title}</h3>
                            <p className="text-muted-foreground mt-1 text-xs">{tool.description}</p>
                        </div>
                        <span className="text-foreground mt-4 inline-flex items-center gap-1 text-xs font-medium">
                            Open <FiArrowRight className="size-icon-md" />
                        </span>
                    </Link>
                ))}
            </div>

            {isConnected && selectedAccount && (
                <section className="bg-card rounded-md p-4">
                    <h3 className="mb-1 font-semibold">Your subnets</h3>
                    {owned.length === 0 ? (
                        <p className="text-muted-foreground text-xs">
                            The connected account does not own a subnet. Open a tool to see which
                            actions your account can take.
                        </p>
                    ) : (
                        <ul className="divide-y">
                            {owned.map(subnet => (
                                <OwnedSubnetRow
                                    key={subnet.netuid}
                                    netuid={subnet.netuid}
                                    name={subnet.subnet_name ?? ''}
                                />
                            ))}
                        </ul>
                    )}
                </section>
            )}
        </div>
    );
}

function OwnedSubnetRow({ netuid, name }: { netuid: number; name: string }) {
    const logoUrl = useSubnetLogoUrl(netuid);

    return (
        <li className="flex flex-wrap items-center justify-between gap-2 py-2">
            <Link
                href={`/subnet-admin/identity?netuid=${netuid}`}
                className="flex items-center gap-2 hover:underline"
            >
                <SubnetLogo netuid={netuid} className="h-5 w-5" />
                <span className="text-sm font-medium">
                    SN{netuid}
                    {name ? ` · ${name}` : ''}
                </span>
            </Link>
            <div className="flex items-center gap-2">
                {logoUrl !== undefined && <LogoHealthBadge logoUrl={logoUrl} />}
                <Link
                    href={`/subnet-admin/identity?netuid=${netuid}`}
                    className="text-foreground inline-flex items-center gap-1 text-xs font-medium hover:underline"
                >
                    Edit <FiArrowRight className="size-icon-md" />
                </Link>
            </div>
        </li>
    );
}
