'use client';

import { useMemo } from 'react';
import { OwnerSubnetAbout, hasOwnerAboutContent } from '@/components/about/OwnerSubnetAbout';
import { SubnetHeader } from '@/components/overview/ui/SubnetHeader';
import { OwnerPayloadChips } from '@/components/overview/ui/OwnerPayloadLinks';
import {
    SUBNET_IDENTITY_FIELD_ORDER,
    type SubnetIdentityFields,
} from '@/lib/subnet-identity/identity-fields';
import type { OwnerPayload } from '@/lib/subnet-identity/schema';
import type { SubnetScreenerItem } from '@/types';

interface IdentityPreviewProps {
    netuid: number;
    fields: SubnetIdentityFields;
    payload: OwnerPayload | null;
    /** Live screener row for the subnet, used for every non-identity column. */
    screenerItem?: SubnetScreenerItem;
}

/**
 * Renders the draft through the real subnet components so the owner sees the
 * tao.app result before signing. The logo comes from the current on-chain
 * identity (the logo component resolves it itself), so a changed logo URL
 * shows up only after the transaction finalizes.
 */
export function IdentityPreview({ netuid, fields, payload, screenerItem }: IdentityPreviewProps) {
    const previewItem = useMemo<SubnetScreenerItem>(
        () =>
            ({
                ...(screenerItem ?? {}),
                netuid,
                subnet_name: fields.subnetName,
                github_repo: fields.githubRepo,
                subnet_contact: fields.subnetContact,
                subnet_url: fields.subnetUrl,
                discord: fields.discord,
                additional: fields.additional,
            }) as SubnetScreenerItem,
        [screenerItem, netuid, fields]
    );

    const about = hasOwnerAboutContent(payload?.about) ? payload?.about : null;

    return (
        <div className="space-y-6">
            <div className="bg-background border-border rounded-lg border p-4">
                <SubnetHeader
                    // SubnetHeader is memoized on netuid only; remount it when the
                    // identity fields change so the preview tracks the draft.
                    key={SUBNET_IDENTITY_FIELD_ORDER.map(k => fields[k]).join(' ')}
                    subnetInfo={previewItem}
                    isMobile={false}
                    isWatchlist={false}
                    onToggleWatchlist={() => undefined}
                    isConnected={false}
                    selectedAccount={null}
                    showTransactions={false}
                    onToggleTransactions={() => undefined}
                    ownerPayload={payload}
                />
                <div className="-mt-2 space-y-2">
                    <OwnerPayloadChips payload={payload} />
                    {fields.description && (
                        <p className="text-muted-foreground text-xs">{fields.description}</p>
                    )}
                </div>
            </div>

            {about ? (
                <div className="bg-background border-border rounded-lg border">
                    <OwnerSubnetAbout
                        subnetInfo={previewItem}
                        about={about}
                        tagline={payload?.tagline}
                        source="preview"
                    />
                </div>
            ) : (
                <p className="text-muted-foreground text-center text-xs italic">
                    Fill in the About page section to preview the About tab.
                </p>
            )}
        </div>
    );
}
