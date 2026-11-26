import { memo } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { FiGithub, FiExternalLink, FiMail, FiStar, FiEye, FiEyeOff, FiTool } from 'react-icons/fi';
import { FaDiscord } from 'react-icons/fa';

import { isValidDiscordUrl } from '@/lib/utils';
import { useOwnerPayload } from '@/hooks/use-owner-payload';
import type { OwnerPayload } from '@/lib/subnet-identity/schema';
import { OwnerPayloadLinks } from './OwnerPayloadLinks';
import { OwnerLogoHealth } from './OwnerLogoHealth';

import type { SubnetScreenerItem } from '@/types';

interface SubnetHeaderProps {
    subnetInfo?: SubnetScreenerItem;
    isMobile: boolean;
    isWatchlist: boolean;
    onToggleWatchlist: (netuid: number) => void;
    isConnected: boolean;
    selectedAccount: { address: string } | null;
    showTransactions: boolean;
    onToggleTransactions: () => void;
    /**
     * Override the decoded TAOAppv1 payload (used by the identity tool preview).
     * When omitted the header resolves it from the screener / chain itself.
     */
    ownerPayload?: OwnerPayload | null;
}

function SubnetHeaderInner({
    subnetInfo,
    isMobile,
    isWatchlist,
    onToggleWatchlist,
    isConnected,
    selectedAccount,
    showTransactions,
    onToggleTransactions,
    ownerPayload,
}: SubnetHeaderProps) {
    const live = useOwnerPayload(ownerPayload === undefined ? subnetInfo?.netuid : undefined);
    const payload = ownerPayload === undefined ? live.payload : ownerPayload;

    return (
        <div className="mb-6 flex flex-wrap items-start justify-between gap-y-2">
            <div className="flex flex-col gap-1">
                <div className="flex items-center gap-4">
                    {isMobile ? (
                        <div className="flex items-center gap-2">
                            <SubnetLogo netuid={subnetInfo?.netuid || 0} className="h-4 w-4" />
                            <h3 className="flex items-center text-xl font-bold">
                                {subnetInfo
                                    ? subnetInfo?.subnet_name
                                        ? `${subnetInfo.subnet_name}`
                                        : `SN ${subnetInfo?.netuid}`
                                    : 'Root'}
                            </h3>
                        </div>
                    ) : (
                        <div className="flex items-center gap-3">
                            <h2 className="flex items-center font-mono text-2xl font-bold tracking-tight">
                                {subnetInfo && subnetInfo.netuid !== 0 && (
                                    <SubnetLogo
                                        netuid={subnetInfo?.netuid || 0}
                                        className="mr-2 h-7 w-7 rounded-full border border-gray-700 bg-black/80 shadow-sm"
                                    />
                                )}
                                {subnetInfo
                                    ? subnetInfo?.subnet_name
                                        ? `Subnet ${subnetInfo?.netuid}: ${subnetInfo.subnet_name}`
                                        : `Subnet ${subnetInfo?.netuid}`
                                    : 'Root'}
                            </h2>
                        </div>
                    )}

                    {/* Watchlist star button */}
                    {subnetInfo && subnetInfo.netuid !== 0 && (
                        <button
                            onClick={e => {
                                e.stopPropagation();
                                onToggleWatchlist(subnetInfo.netuid);
                            }}
                            className="focus:ring-primary-500 focus:ring-opacity-50 inline-flex items-center justify-center rounded p-1 transition-colors focus:ring-2 focus:outline-none"
                            title={isWatchlist ? 'Remove from watchlist' : 'Add to watchlist'}
                        >
                            <FiStar
                                className={`h-5 w-5 ${
                                    isWatchlist
                                        ? 'fill-yellow-400 text-yellow-400'
                                        : 'text-gray-500 hover:text-yellow-400'
                                }`}
                            />
                        </button>
                    )}

                    {/* Transaction display toggle - Only show if wallet is connected and has selected account */}
                    {subnetInfo && subnetInfo.netuid !== 0 && isConnected && selectedAccount && (
                        <div className="flex items-center gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                className="flex items-center gap-1 rounded px-3 py-1 text-xs font-medium"
                                onClick={onToggleTransactions}
                            >
                                {showTransactions ? (
                                    <>
                                        <FiEyeOff className="h-3.5 w-3.5" />
                                        {isMobile ? (
                                            <span>Trades</span>
                                        ) : (
                                            <span>Hide Trade History</span>
                                        )}
                                    </>
                                ) : (
                                    <>
                                        <FiEye className="h-3.5 w-3.5" />
                                        {isMobile ? (
                                            <span>Trades</span>
                                        ) : (
                                            <span>Show Trade History</span>
                                        )}
                                    </>
                                )}
                            </Button>
                        </div>
                    )}

                    {/* Owner-only shortcut to the identity tool. Ownership is enforced on chain; this is a convenience. */}
                    {subnetInfo &&
                        subnetInfo.netuid !== 0 &&
                        selectedAccount &&
                        subnetInfo.owner_coldkey === selectedAccount.address && (
                            <span className="inline-flex items-center gap-1.5">
                                <Link
                                    href={`/subnet-admin/identity?netuid=${subnetInfo.netuid}`}
                                    className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium transition-colors"
                                    title="Edit this subnet's on-chain identity"
                                >
                                    <FiTool className="h-3.5 w-3.5" />
                                    {!isMobile && <span>Manage</span>}
                                </Link>
                                <OwnerLogoHealth netuid={subnetInfo.netuid} />
                            </span>
                        )}
                </div>
                {payload?.tagline && (
                    <p className="text-muted-foreground max-w-2xl text-sm">{payload.tagline}</p>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {subnetInfo?.github_repo && !isMobile && (
                    <a
                        href={subnetInfo.github_repo}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground flex items-center hover:underline"
                    >
                        <FiGithub size={16} className="mr-1" color="#a259ff" />
                        <span>GitHub</span>
                    </a>
                )}
                {isValidDiscordUrl(subnetInfo?.discord) && !isMobile && (
                    <a
                        href={subnetInfo?.discord}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground flex items-center hover:underline"
                    >
                        <FaDiscord size={16} className="mr-1" color="#a259ff" />
                        <span>Discord</span>
                    </a>
                )}
                {subnetInfo?.subnet_url && (
                    <a
                        href={
                            subnetInfo.subnet_url.startsWith('http://') ||
                            subnetInfo.subnet_url.startsWith('https://')
                                ? subnetInfo.subnet_url
                                : `https://${subnetInfo.subnet_url}`
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground flex items-center hover:underline"
                    >
                        <FiExternalLink size={16} className="mr-1" color="#2563eb" />
                        <span>Website</span>
                    </a>
                )}
                {subnetInfo?.subnet_contact && !isMobile && (
                    <div className="text-muted-foreground flex items-center">
                        <FiMail size={16} className="mr-1" color="#ff9100" />
                        <span>{subnetInfo.subnet_contact}</span>
                    </div>
                )}
                <OwnerPayloadLinks
                    links={payload?.links}
                    exclude={[subnetInfo?.github_repo, subnetInfo?.subnet_url]}
                    iconsOnly={isMobile}
                />
            </div>
        </div>
    );
}

export const SubnetHeader = memo(SubnetHeaderInner, (prev, next) => {
    return (
        prev.subnetInfo?.netuid === next.subnetInfo?.netuid &&
        prev.isMobile === next.isMobile &&
        prev.isWatchlist === next.isWatchlist &&
        prev.isConnected === next.isConnected &&
        prev.selectedAccount?.address === next.selectedAccount?.address &&
        prev.showTransactions === next.showTransactions &&
        prev.ownerPayload === next.ownerPayload
    );
});
