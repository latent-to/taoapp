'use client';

import { useState } from 'react';
import { FiExternalLink } from 'react-icons/fi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useSubnetContext } from '@/context/subnet-context';
import { FINNEY_GENESIS_HASH } from '@/lib/constants';
import type { GammaReceipt } from '@/lib/gamma-receipts';
import { gammaServiceHref } from '@/lib/gamma-operations';
import {
    finishedSubnetAdminReceipt,
    GammaActivity,
    GammaSavedTransactions,
    GammaUnresolvedTransactions,
} from './GammaActivity';
import { GammaDeposits } from './GammaDeposits';
import { GammaMintForm, type GammaMintSelection } from './GammaMintForm';
import { GammaSpendForm } from './GammaSpendForm';
import { GammaWorkspace } from './GammaWorkspace';
import { GammaAddress, GammaFact, GammaReadError, useGammaNetwork } from './gamma-ui';

export function GammaHome() {
    const { at, network, services } = useGammaNetwork();
    const { subnetScreenerItems } = useSubnetContext();
    const [tab, setTab] = useState('services');
    const [mint, setMint] = useState<GammaMintSelection | null>(null);
    const [spend, setSpend] = useState(false);
    const mainnetSubnets = at?.genesisHash === FINNEY_GENESIS_HASH ? subnetScreenerItems : [];
    const enabled = services.data?.gamma_enabled;
    const canMint = (netuid: number) =>
        services.isSuccess &&
        enabled === true &&
        services.data.subnets.some(
            subnet => subnet.netuid === netuid && subnet.subnet_gamma_enabled
        );
    const enabledSubnets = (services.data?.subnets ?? [])
        .filter(subnet => canMint(subnet.netuid))
        .map(subnet => {
            const name = mainnetSubnets.find(row => row.netuid === subnet.netuid)?.subnet_name;
            return {
                value: String(subnet.netuid),
                label: `SN${subnet.netuid}${name ? ` · ${name}` : ''}`,
            };
        });

    function onSucceeded(receipt: GammaReceipt) {
        if (receipt.intent.kind === 'mint') {
            setMint(null);
            setTab('deposits');
        }
    }

    return (
        <div className="mx-auto grid w-full max-w-5xl gap-5">
            <header>
                <h1 className="text-xl font-bold">Gamma</h1>
                <p className="text-muted-foreground text-sm">
                    Mint Gamma for subnet services and manage your on-chain deposits.
                </p>
            </header>
            {at && network ? (
                <GammaWorkspace
                    at={at}
                    network={network}
                    onSucceeded={onSucceeded}
                    showResult={spend || tab !== 'activity'}
                >
                    {controls => (
                        <>
                            <div>
                                <Button
                                    type="button"
                                    variant={spend ? 'secondary' : 'outline'}
                                    size="sm"
                                    disabled={controls.busy}
                                    aria-expanded={spend}
                                    onClick={() => {
                                        setMint(null);
                                        setSpend(!spend);
                                    }}
                                >
                                    {spend ? 'Back to Gamma' : 'Spend Gamma'}
                                </Button>
                            </div>
                            {spend ? (
                                <section className="grid gap-3" aria-label="Spend Gamma">
                                    <h2 className="text-base font-semibold">Spend Gamma</h2>
                                    <GammaSpendForm
                                        key={`${at.genesisHash}:${controls.account}`}
                                        at={at}
                                        controls={controls}
                                    />
                                    <GammaSavedTransactions
                                        controls={controls}
                                        exclude={finishedSubnetAdminReceipt}
                                    />
                                </section>
                            ) : (
                                <>
                                    <Tabs
                                        value={tab}
                                        onValueChange={value => {
                                            if (!controls.busy) {
                                                setMint(null);
                                                setTab(value);
                                            }
                                        }}
                                    >
                                        <TabsList aria-label="Gamma sections">
                                            <TabsTrigger value="services" disabled={controls.busy}>
                                                Services
                                            </TabsTrigger>
                                            <TabsTrigger value="deposits" disabled={controls.busy}>
                                                My deposits
                                            </TabsTrigger>
                                            <TabsTrigger value="activity" disabled={controls.busy}>
                                                Activity
                                            </TabsTrigger>
                                        </TabsList>
                                        {mint && (
                                            <div className="mt-3">
                                                <GammaMintForm
                                                    key={`${at.genesisHash}:${controls.account}:${mint.netuid}:${mint.suggestedSpender}:${mint.deposit?.hotkey}`}
                                                    selection={mint}
                                                    at={at}
                                                    controls={controls}
                                                    enabledSubnets={enabledSubnets}
                                                    close={() => setMint(null)}
                                                    mintAvailable={
                                                        mint.netuid === undefined
                                                            ? enabledSubnets.length > 0
                                                            : canMint(mint.netuid)
                                                    }
                                                />
                                            </div>
                                        )}
                                        <TabsContent value="services" className="grid gap-3">
                                            {services.isPending && (
                                                <p role="status" className="text-sm">
                                                    Loading Gamma services…
                                                </p>
                                            )}
                                            {services.isError && (
                                                <GammaReadError
                                                    label="Gamma services"
                                                    error={services.error}
                                                    retry={() => void services.refetch()}
                                                />
                                            )}
                                            {services.isSuccess && (
                                                <>
                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                        <p className="text-muted-foreground text-sm">
                                                            {enabled
                                                                ? 'You can mint on an enabled subnet without a service listing.'
                                                                : 'Gamma minting is disabled on this network.'}
                                                        </p>
                                                        <Button
                                                            type="button"
                                                            size="sm"
                                                            disabled={
                                                                !enabledSubnets.length ||
                                                                controls.busy ||
                                                                mint !== null
                                                            }
                                                            onClick={() => setMint({})}
                                                        >
                                                            Mint Gamma
                                                        </Button>
                                                    </div>
                                                    {services.data.services.length === 0 && (
                                                        <p className="text-muted-foreground text-sm">
                                                            No services have been published on this
                                                            network.
                                                        </p>
                                                    )}
                                                    <div className="grid gap-3 sm:grid-cols-2">
                                                        {services.data.services.map(service => {
                                                            const href = gammaServiceHref(
                                                                service.url
                                                            );
                                                            const name = mainnetSubnets.find(
                                                                row => row.netuid === service.netuid
                                                            )?.subnet_name;
                                                            return (
                                                                <Card
                                                                    key={`${service.netuid}:${service.hotkey}`}
                                                                    className="grid min-w-0 gap-3 p-4"
                                                                >
                                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                                        <div className="flex min-w-0 items-center gap-2">
                                                                            {at.genesisHash ===
                                                                                FINNEY_GENESIS_HASH && (
                                                                                <SubnetLogo
                                                                                    netuid={
                                                                                        service.netuid
                                                                                    }
                                                                                    className="h-5 w-5"
                                                                                />
                                                                            )}
                                                                            <h3 className="text-sm font-semibold">
                                                                                SN{service.netuid}
                                                                                {name
                                                                                    ? ` · ${name}`
                                                                                    : ''}
                                                                            </h3>
                                                                        </div>
                                                                        <Badge variant="outline">
                                                                            {canMint(service.netuid)
                                                                                ? 'Minting enabled'
                                                                                : 'Minting unavailable'}
                                                                        </Badge>
                                                                    </div>
                                                                    <dl className="grid gap-2">
                                                                        <GammaFact label="Service hotkey">
                                                                            <GammaAddress
                                                                                address={
                                                                                    service.hotkey
                                                                                }
                                                                            />
                                                                        </GammaFact>
                                                                        <GammaFact label="Published spender">
                                                                            <GammaAddress
                                                                                address={
                                                                                    service.spender
                                                                                }
                                                                            />
                                                                        </GammaFact>
                                                                        <GammaFact label="Provider-published link">
                                                                            {href ? (
                                                                                <a
                                                                                    href={href}
                                                                                    target="_blank"
                                                                                    rel="noopener noreferrer"
                                                                                    className="text-primary underline"
                                                                                >
                                                                                    {
                                                                                        new URL(
                                                                                            href
                                                                                        ).host
                                                                                    }{' '}
                                                                                    <FiExternalLink
                                                                                        className="inline size-3"
                                                                                        aria-hidden
                                                                                    />
                                                                                    <span className="sr-only">
                                                                                        {' '}
                                                                                        (opens in a
                                                                                        new tab)
                                                                                    </span>
                                                                                </a>
                                                                            ) : (
                                                                                'No usable link published'
                                                                            )}
                                                                        </GammaFact>
                                                                    </dl>
                                                                    <p className="text-muted-foreground text-xs">
                                                                        The service hotkey publishes
                                                                        these details on-chain.
                                                                        TAOApp does not verify the
                                                                        provider.
                                                                    </p>
                                                                    <div>
                                                                        <Button
                                                                            type="button"
                                                                            size="sm"
                                                                            variant="outline"
                                                                            disabled={
                                                                                !canMint(
                                                                                    service.netuid
                                                                                ) ||
                                                                                controls.busy ||
                                                                                mint !== null
                                                                            }
                                                                            onClick={() =>
                                                                                setMint({
                                                                                    netuid: service.netuid,
                                                                                    suggestedSpender:
                                                                                        service.spender,
                                                                                })
                                                                            }
                                                                        >
                                                                            Mint for this subnet
                                                                        </Button>
                                                                    </div>
                                                                </Card>
                                                            );
                                                        })}
                                                    </div>
                                                </>
                                            )}
                                        </TabsContent>
                                        <TabsContent value="deposits">
                                            <GammaDeposits
                                                key={`${at.genesisHash}:${controls.account}`}
                                                at={at}
                                                controls={controls}
                                                canMint={netuid => mint === null && canMint(netuid)}
                                                onMint={deposit =>
                                                    setMint({ netuid: deposit.netuid, deposit })
                                                }
                                            />
                                        </TabsContent>
                                        <TabsContent value="activity">
                                            <GammaActivity at={at} controls={controls} />
                                        </TabsContent>
                                    </Tabs>
                                    {tab !== 'activity' && (
                                        <GammaUnresolvedTransactions controls={controls} />
                                    )}
                                </>
                            )}
                        </>
                    )}
                </GammaWorkspace>
            ) : (
                <p role="status" className="text-muted-foreground text-sm">
                    Connecting to the Gamma network…
                </p>
            )}
        </div>
    );
}
