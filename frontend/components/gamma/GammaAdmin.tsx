'use client';

import { useState } from 'react';
import { AdminToolFrame } from '@/components/tools/AdminToolFrame';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { GammaService } from '@/lib/gamma-client';
import type { GammaIntent } from '@/lib/gamma-operations';
import { GammaSavedTransactions } from './GammaActivity';
import { GammaWorkspace, type GammaControls } from './GammaWorkspace';
import {
    GammaAddress,
    GammaFact,
    GammaInput,
    GammaNetworkBadge,
    GammaReadError,
    gammaInputAddress,
    gammaInputNetuid,
    useGammaNetwork,
} from './gamma-ui';

export function GammaAdmin() {
    const { at, network, services } = useGammaNetwork();

    return (
        <AdminToolFrame
            title="Gamma settings and services"
            description="Manage minting for a subnet or publish service details for a hotkey."
        >
            {!at || !network ? (
                <p role="status" className="text-muted-foreground text-sm">
                    Connecting to the Gamma network…
                </p>
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        <GammaNetworkBadge at={at} network={network} />
                        {services.isSuccess && (
                            <Badge variant="outline">
                                Network Gamma minting{' '}
                                {services.data.gamma_enabled ? 'enabled' : 'disabled'}
                            </Badge>
                        )}
                    </div>
                    {services.isPending && (
                        <p role="status" className="text-sm">
                            Loading Gamma settings…
                        </p>
                    )}
                    {services.isError && (
                        <GammaReadError
                            label="Gamma settings"
                            error={services.error}
                            retry={() => void services.refetch()}
                        />
                    )}
                    {services.isSuccess && (
                        <GammaWorkspace at={at} network={network} connectButton={false}>
                            {controls => (
                                <>
                                    <GammaAdminForms
                                        key={`${at.genesisHash}:${controls.account}`}
                                        controls={controls}
                                        subnets={services.data.subnets}
                                        services={services.data.services}
                                    />
                                    <GammaSavedTransactions controls={controls} />
                                </>
                            )}
                        </GammaWorkspace>
                    )}
                </>
            )}
        </AdminToolFrame>
    );
}

function GammaAdminForms({
    controls,
    subnets,
    services,
}: {
    controls: GammaControls;
    subnets: readonly { netuid: number; subnet_gamma_enabled: boolean }[];
    services: readonly GammaService[];
}) {
    const [netuid, setNetuid] = useState('');
    const id = gammaInputNetuid(netuid);
    const subnet = subnets.find(subnet => subnet.netuid === id);
    const blocked = !controls.canReview || controls.busy;

    return (
        <>
            <div className="max-w-xs">
                <GammaInput
                    label="NetUID"
                    inputMode="numeric"
                    value={netuid}
                    onChange={event => setNetuid(event.target.value)}
                    disabled={controls.busy}
                    hint="Enter the ID of the subnet to manage."
                />
            </div>
            {netuid && !subnet && (
                <p role="status" className="text-sm">
                    Choose a NetUID that exists on this network.
                </p>
            )}
            <div className="grid gap-4 lg:grid-cols-2">
                <Card className="grid content-start gap-3 p-4">
                    <h3 className="font-semibold">Subnet minting</h3>
                    <p className="text-muted-foreground text-sm">
                        Use the subnet owner account or an authorized proxy. Lease beneficiaries act
                        through the lease coldkey.
                    </p>
                    <p className="text-muted-foreground text-sm">
                        The chain checks the owner cooldown and weights window at review.
                    </p>
                    {subnet && (
                        <>
                            <dl>
                                <GammaFact
                                    label={
                                        subnet.netuid === 0
                                            ? 'Root subnet minting (read only)'
                                            : 'Subnet minting is'
                                    }
                                >
                                    {subnet.subnet_gamma_enabled ? 'Enabled' : 'Disabled'}
                                </GammaFact>
                            </dl>
                            <div>
                                <Button
                                    type="button"
                                    disabled={
                                        blocked ||
                                        subnet.netuid === 0 ||
                                        controls.isPending({
                                            kind: 'setEnabled',
                                            netuid: subnet.netuid,
                                        })
                                    }
                                    onClick={() =>
                                        controls.review(() => ({
                                            kind: 'setEnabled',
                                            netuid: subnet.netuid,
                                            enabled: !subnet.subnet_gamma_enabled,
                                        }))
                                    }
                                >
                                    {subnet.subnet_gamma_enabled
                                        ? 'Review disabling Gamma'
                                        : 'Review enabling Gamma'}
                                </Button>
                            </div>
                        </>
                    )}
                </Card>
                <Card className="grid content-start gap-3 p-4">
                    <h3 className="font-semibold">Public service listing</h3>
                    <p className="text-muted-foreground text-sm">
                        Use the coldkey that owns the service hotkey or its authorized proxy. To
                        publish or update, the hotkey must be registered here as the subnet owner’s
                        hotkey or have a validator permit.
                    </p>
                    <p className="text-muted-foreground text-sm">
                        The hotkey owner can remove its listing after deregistration.
                    </p>
                    {subnet && (
                        <GammaServiceForm
                            key={subnet.netuid}
                            netuid={subnet.netuid}
                            controls={controls}
                            services={services}
                        />
                    )}
                </Card>
            </div>
        </>
    );
}

function GammaServiceForm({
    netuid,
    controls,
    services,
}: {
    netuid: number;
    controls: GammaControls;
    services: readonly GammaService[];
}) {
    const [hotkey, setHotkey] = useState('');
    const [draft, setDraft] = useState<{ url: string; spender: string } | null>(null);
    const address = gammaInputAddress(hotkey);
    const previous = services.find(
        service => service.netuid === netuid && service.hotkey === address
    );
    const url = draft?.url ?? previous?.url ?? '';
    const spender = draft?.spender ?? previous?.spender ?? '';
    const blocked = !controls.canReview || controls.busy;
    const writeKind = previous ? 'updateService' : 'publishService';

    const buildServiceIntent = (): GammaIntent => ({
        kind: writeKind,
        netuid,
        hotkey,
        spender,
        url: url.trim(),
    });

    return (
        <form
            className="grid gap-4"
            onSubmit={event => {
                event.preventDefault();
                controls.review(buildServiceIntent);
            }}
        >
            <fieldset className="grid min-w-0 gap-3" disabled={controls.busy}>
                <GammaInput
                    label="Service hotkey"
                    value={hotkey}
                    onChange={event => {
                        setHotkey(event.target.value);
                        setDraft(null);
                    }}
                    required
                    hint="Enter the public hotkey publishing the listing."
                />
                {address && (
                    <>
                        {previous && (
                            <dl>
                                <GammaFact label="Current published spender">
                                    <GammaAddress address={previous.spender} />
                                </GammaFact>
                            </dl>
                        )}
                        <GammaInput
                            label="Public service URL"
                            type="url"
                            value={url}
                            onChange={event => setDraft({ spender, url: event.target.value })}
                            required
                            hint="Use HTTP or HTTPS, up to 256 UTF-8 bytes, without credentials."
                        />
                        <GammaInput
                            label="Published spender"
                            value={spender}
                            onChange={event => setDraft({ url, spender: event.target.value })}
                            required
                            hint="This tells users which spender the provider recommends for their deposits."
                        />
                    </>
                )}
            </fieldset>
            <div className="flex flex-wrap gap-2">
                <Button
                    type="submit"
                    disabled={
                        blocked ||
                        !address ||
                        controls.isPending({ kind: writeKind, netuid, hotkey: address })
                    }
                >
                    {previous ? 'Review update' : 'Review publication'}
                </Button>
                {previous && (
                    <Button
                        type="button"
                        variant="outline"
                        disabled={
                            blocked ||
                            controls.isPending({
                                kind: 'removeService',
                                netuid,
                                hotkey: previous.hotkey,
                            })
                        }
                        onClick={() =>
                            controls.review(() => ({
                                kind: 'removeService',
                                netuid,
                                hotkey: previous.hotkey,
                            }))
                        }
                    >
                        Review removal
                    </Button>
                )}
            </div>
        </form>
    );
}
