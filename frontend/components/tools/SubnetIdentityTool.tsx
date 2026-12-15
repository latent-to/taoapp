'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { FiAlertTriangle, FiCheckCircle, FiEye, FiEyeOff, FiRefreshCw } from 'react-icons/fi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { useSubnetContext, useSubnetLiveRefresh } from '@/context/subnet-context';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { resetSubnetIdentitiesCache } from '@/hooks/use-subnet-identities';
import {
    canonicalPayloadJson,
    decodePayload,
    detectPayloadVersion,
    encodePayload,
    type EncodedPayload,
} from '@/lib/subnet-identity/codec';
import {
    draftFromPayload,
    emptyDraft,
    resolveAdditionalField,
    validateDraft,
    type OwnerPayloadDraft,
} from '@/lib/subnet-identity/draft';
import { friendlyIdentityError } from '@/lib/subnet-identity/errors';
import {
    buildBtcliSubnetIdentityCommand,
    buildSubnetIdentityExport,
} from '@/lib/subnet-identity/export';
import {
    SUBNET_IDENTITY_FIELD_ORDER,
    SUBNET_IDENTITY_LIMITS,
    validateSubnetIdentityFields,
    type SubnetIdentityFields,
} from '@/lib/subnet-identity/identity-fields';
import {
    buildSetSubnetIdentityTx,
    getSubnetIdentityRaw,
    setSubnetIdentity,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { formatAddress } from '@/lib/wallet-utils';
import { AdminToolFrame } from './AdminToolFrame';
import { ExtrinsicExport } from './ExtrinsicExport';
import { LogoHealthBadge } from './LogoHealthBadge';
import { IdentityField } from './IdentityField';
import { IdentityPreview } from './IdentityPreview';
import { OwnerPayloadEditor } from './OwnerPayloadEditor';
import { SubnetPicker, type OwnedSubnet } from './SubnetPicker';

type PlainFields = Omit<SubnetIdentityFields, 'additional'>;
type AdditionalMode = 'payload' | 'raw';

const PLAIN_FIELDS: {
    key: keyof PlainFields;
    label: string;
    placeholder?: string;
    hint?: string;
    multiline?: boolean;
}[] = [
    { key: 'subnetName', label: 'Subnet name', placeholder: 'Targon' },
    { key: 'githubRepo', label: 'GitHub repository', placeholder: 'https://github.com/org/repo' },
    { key: 'subnetContact', label: 'Contact', placeholder: 'team@example.com' },
    { key: 'subnetUrl', label: 'Website', placeholder: 'https://example.com' },
    { key: 'discord', label: 'Discord invite', placeholder: 'https://discord.gg/…' },
    {
        key: 'description',
        label: 'Description',
        multiline: true,
        hint: 'Plain text shown by wallets and explorers. Structured content goes in the TAO.app payload below.',
    },
    {
        key: 'logoUrl',
        label: 'Logo URL',
        placeholder: 'https://example.com/logo.png',
        hint: 'Square image, https only.',
    },
];

/** Logo field hint with a live load check, so a broken URL is caught before signing. */
function LogoHint({ logoUrl }: { logoUrl: string }) {
    return (
        <span className="flex flex-wrap items-center gap-2">
            <span>Square image, https only.</span>
            <LogoHealthBadge logoUrl={logoUrl} />
        </span>
    );
}

const FIELD_LABELS: Record<keyof SubnetIdentityFields, string> = {
    subnetName: 'Subnet name',
    githubRepo: 'GitHub repository',
    subnetContact: 'Contact',
    subnetUrl: 'Website',
    discord: 'Discord',
    description: 'Description',
    logoUrl: 'Logo URL',
    additional: 'Additional (TAO.app payload)',
};

const STATUS_MESSAGES: Partial<Record<TransactionStatus, string>> = {
    preparing: 'Preparing transaction…',
    signing: 'Waiting for your wallet signature…',
    broadcasting: 'Broadcasting to the network…',
    inBlock: 'Included in a block, waiting for finalization…',
    finalized: 'Subnet identity updated.',
};

function emptyPlain(): PlainFields {
    return {
        subnetName: '',
        githubRepo: '',
        subnetContact: '',
        subnetUrl: '',
        discord: '',
        description: '',
        logoUrl: '',
    };
}

interface SubnetIdentityToolProps {
    initialNetuid: number | null;
}

/**
 * Subnet owner tool: edit every field of `SubnetIdentitiesV3`, author the
 * TAOAppv1 payload for `additional`, preview the result, then sign in the
 * browser or export the extrinsic to submit elsewhere. Ownership is enforced
 * by the chain (`NotSubnetOwner`), not by this page.
 */
export function SubnetIdentityTool({ initialNetuid }: SubnetIdentityToolProps) {
    const { api, isConnected: apiConnected } = useSubtensorApi();
    const { isConnected, selectedAccount, accounts, openModal } = useWallet();
    const { subnetScreenerItems, refreshSubnets } = useSubnetContext();
    useSubnetLiveRefresh();

    const owned = useMemo<OwnedSubnet[]>(() => {
        if (!selectedAccount) return [];
        return subnetScreenerItems
            .filter(s => s.netuid !== 0 && s.owner_coldkey === selectedAccount.address)
            .map(s => ({ netuid: s.netuid, name: s.subnet_name ?? '' }))
            .sort((a, b) => a.netuid - b.netuid);
    }, [subnetScreenerItems, selectedAccount]);

    const [netuid, setNetuid] = useState<number | null>(initialNetuid);
    // Default to the first owned subnet exactly once, and only when nothing was
    // chosen (no URL netuid, no user input). Any later change belongs to the
    // user, including clearing the field to type another netuid.
    const netuidChosen = useRef(initialNetuid !== null);
    useEffect(() => {
        if (netuidChosen.current || netuid !== null || owned.length === 0) return;
        netuidChosen.current = true;
        setNetuid(owned[0].netuid);
    }, [netuid, owned]);
    const handleNetuidChange = useCallback((value: number | null) => {
        netuidChosen.current = true;
        setNetuid(value);
    }, []);

    const screenerItem = useMemo(
        () => subnetScreenerItems.find(s => s.netuid === netuid),
        [subnetScreenerItems, netuid]
    );
    const isOwner = Boolean(
        selectedAccount && screenerItem && screenerItem.owner_coldkey === selectedAccount.address
    );

    // ----- form state -----
    const [fields, setFields] = useState<PlainFields>(emptyPlain);
    const [additionalMode, setAdditionalMode] = useState<AdditionalMode>('payload');
    const [rawAdditional, setRawAdditional] = useState('');
    const [draft, setDraft] = useState<OwnerPayloadDraft>(emptyDraft);
    // Bumped whenever the draft is replaced from outside the editor (subnet
    // switch, chain load, reload). Used as the editor's `key` so its own UI
    // state (e.g. the custom-category mode) resets with the draft.
    const [draftEpoch, setDraftEpoch] = useState(0);
    const [encoded, setEncoded] = useState<EncodedPayload | null>(null);
    const [encoding, setEncoding] = useState(false);
    const [showPreview, setShowPreview] = useState(false);

    // ----- transaction -----
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [txError, setTxError] = useState('');
    const [txHash, setTxHash] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    // ----- chain state -----
    const [chainFields, setChainFields] = useState<SubnetIdentityFields | null>(null);
    /** Canonical JSON of the payload currently on chain, or null when it holds none. */
    const [chainPayloadJson, setChainPayloadJson] = useState<string | null>(null);
    const [chainLoad, setChainLoad] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
    const loadRequest = useRef(0);

    const loadFromChain = useCallback(async () => {
        if (!api || netuid === null) return;
        const request = ++loadRequest.current;
        setChainLoad('loading');
        const identity = await getSubnetIdentityRaw(api, netuid);
        if (request !== loadRequest.current) return;
        if (identity === undefined) {
            setChainLoad('error');
            return;
        }
        const full: SubnetIdentityFields = {
            subnetName: identity?.subnetName ?? '',
            githubRepo: identity?.githubRepo ?? '',
            subnetContact: identity?.subnetContact ?? '',
            subnetUrl: identity?.subnetUrl ?? '',
            discord: identity?.discord ?? '',
            description: identity?.description ?? '',
            logoUrl: identity?.logoUrl ?? '',
            additional: identity?.additional ?? '',
        };
        const payload = await decodePayload(full.additional);
        if (request !== loadRequest.current) return;
        setChainFields(identity === null ? null : full);
        setChainPayloadJson(payload ? canonicalPayloadJson(payload) : null);
        const { additional, ...plain } = full;
        setFields(plain);
        // Raw mode always starts from the exact on-chain string, so switching
        // modes without editing can never clear a payload that is on chain.
        setRawAdditional(additional);
        if (payload) {
            setDraft(draftFromPayload(payload));
            setAdditionalMode('payload');
        } else {
            setDraft(emptyDraft());
            setAdditionalMode(additional ? 'raw' : 'payload');
        }
        setDraftEpoch(epoch => epoch + 1);
        setChainLoad('loaded');
    }, [api, netuid]);

    // Reset the form when the subnet changes, then prefill once per netuid.
    // Keyed on netuid (not on the api object) so a chain reconnect mid-edit
    // does not overwrite what the owner has typed; "Reload from chain" is the
    // explicit way to discard edits.
    const loadedNetuid = useRef<number | null>(null);
    useEffect(() => {
        loadedNetuid.current = null;
        setChainFields(null);
        setChainPayloadJson(null);
        setChainLoad('idle');
        setFields(emptyPlain());
        setDraft(emptyDraft());
        setDraftEpoch(epoch => epoch + 1);
        setRawAdditional('');
        setAdditionalMode('payload');
        setTxStatus('idle');
        setTxError('');
        setTxHash(null);
    }, [netuid]);
    useEffect(() => {
        if (netuid === null || !api || !apiConnected) return;
        if (loadedNetuid.current === netuid) return;
        loadedNetuid.current = netuid;
        void loadFromChain();
    }, [netuid, api, apiConnected, loadFromChain]);

    // ----- payload validation + compression -----
    const validation = useMemo(() => validateDraft(draft), [draft]);
    const payloadJson = useMemo(
        () => (validation.payload ? JSON.stringify(validation.payload) : null),
        [validation.payload]
    );
    useEffect(() => {
        if (!payloadJson) {
            setEncoded(null);
            setEncoding(false);
            return;
        }
        let cancelled = false;
        setEncoding(true);
        const timer = setTimeout(() => {
            encodePayload(JSON.parse(payloadJson))
                .then(result => {
                    if (!cancelled) setEncoded(result);
                })
                .catch(error => {
                    console.error('Payload encoding failed:', error);
                    if (!cancelled) setEncoded(null);
                })
                .finally(() => {
                    if (!cancelled) setEncoding(false);
                });
        }, 200);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [payloadJson]);

    // Two encoders can emit different bytes for the same content (pako vs
    // zlib), so in payload mode `additional` counts as changed only when the
    // decoded content differs from what is on chain.
    const currentPayloadJson =
        additionalMode === 'payload' && validation.payload
            ? canonicalPayloadJson(validation.payload)
            : null;
    const payloadUnchanged =
        additionalMode === 'payload' &&
        chainPayloadJson !== null &&
        currentPayloadJson !== null &&
        chainPayloadJson === currentPayloadJson;

    const effectiveAdditional = resolveAdditionalField({
        mode: additionalMode,
        rawAdditional,
        draftEmpty: validation.empty,
        encoded: encoded?.encoded ?? null,
        chainAdditional: chainFields?.additional ?? null,
        payloadUnchanged,
    });
    const fullFields = useMemo<SubnetIdentityFields>(
        () => ({ ...fields, additional: effectiveAdditional }),
        [fields, effectiveAdditional]
    );
    const fieldErrors = validateSubnetIdentityFields(fullFields);
    const payloadIssueCount = Object.keys(validation.issues).length;
    // An unchanged payload submits the chain's own bytes, so the fresh
    // encoding's size is irrelevant and must not block other field edits.
    const payloadBlocked =
        additionalMode === 'payload' &&
        !validation.empty &&
        !payloadUnchanged &&
        (payloadIssueCount > 0 || encoding || !encoded || !encoded.fits);

    const changedFields = useMemo(
        () =>
            SUBNET_IDENTITY_FIELD_ORDER.filter(key =>
                chainFields ? chainFields[key] !== fullFields[key] : fullFields[key] !== ''
            ),
        [chainFields, fullFields]
    );

    const callDataHex = useMemo(() => {
        if (!api || netuid === null || fieldErrors.length > 0 || payloadBlocked) return null;
        try {
            return buildSetSubnetIdentityTx(api, netuid, fullFields).method.toHex();
        } catch (error) {
            console.warn('Could not build setSubnetIdentity call data:', error);
            return null;
        }
    }, [api, netuid, fullFields, fieldErrors.length, payloadBlocked]);

    const btcliCommand = useMemo(
        () => (netuid === null ? '' : buildBtcliSubnetIdentityCommand(netuid, fullFields)),
        [netuid, fullFields]
    );

    const formValid = netuid !== null && fieldErrors.length === 0 && !payloadBlocked;
    const canSign =
        formValid &&
        Boolean(api) &&
        apiConnected &&
        isConnected &&
        Boolean(selectedAccount) &&
        !isSubmitting &&
        changedFields.length > 0;

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) setTxError(friendlyIdentityError(message));
    }

    async function handleSign() {
        if (!api || !selectedAccount || netuid === null || !formValid) return;
        setIsSubmitting(true);
        setTxError('');
        setTxHash(null);
        setTxStatus('preparing');
        try {
            const hash = await setSubnetIdentity(api, netuid, fullFields, selectedAccount, {
                account: selectedAccount,
                allAccounts: accounts,
                onStatusChange: handleStatusChange,
            });
            setTxHash(hash);
            setTxStatus('finalized');
            resetSubnetIdentitiesCache();
            void refreshSubnets();
            await loadFromChain();
        } catch (error: any) {
            setTxError(friendlyIdentityError(error?.message ?? 'Failed to set subnet identity'));
            setTxStatus('error');
        } finally {
            setIsSubmitting(false);
        }
    }

    const busy = isSubmitting;
    const inProgress = txStatus !== 'idle' && txStatus !== 'finalized' && txStatus !== 'error';

    return (
        <AdminToolFrame
            title="Subnet identity"
            description="Set the on-chain identity of a subnet you own. Sign here, or export the extrinsic and submit it with btcli."
        >
            <div className="bg-card flex w-full flex-col gap-4 rounded-md border p-3 sm:p-4">
                <section className="bg-background border-border space-y-3 rounded-lg border p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-sm font-semibold">Subnet</h4>
                        <div className="flex items-center gap-2">
                            {netuid !== null && selectedAccount && (
                                <Badge variant={isOwner ? 'default' : 'outline'}>
                                    {isOwner
                                        ? 'You own this subnet'
                                        : `Owner: ${screenerItem?.owner_coldkey ? formatAddress(screenerItem.owner_coldkey) : 'unknown'}`}
                                </Badge>
                            )}
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => void loadFromChain()}
                                disabled={
                                    !api || netuid === null || chainLoad === 'loading' || busy
                                }
                                title="Discard edits and reload from chain"
                            >
                                <FiRefreshCw
                                    className={`mr-1 h-3.5 w-3.5 ${chainLoad === 'loading' ? 'animate-spin' : ''}`}
                                />
                                Reload from chain
                            </Button>
                        </div>
                    </div>
                    <SubnetPicker
                        netuid={netuid}
                        onChange={handleNetuidChange}
                        owned={owned}
                        disabled={busy}
                    />
                    {!isConnected && (
                        <p className="text-muted-foreground text-xs">
                            Connect a wallet (top right) to list the subnets you own and to sign.
                            Export works without one.
                        </p>
                    )}
                    {chainLoad === 'error' && (
                        <p className="text-warning flex items-center gap-1 text-xs">
                            <FiAlertTriangle className="size-icon-sm" />
                            Could not read the current identity from chain. The form starts empty;
                            signing would replace the whole identity.
                        </p>
                    )}
                    {chainLoad === 'loaded' && chainFields === null && (
                        <p className="text-muted-foreground text-xs">
                            This subnet has no identity on chain yet.
                        </p>
                    )}
                </section>

                <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
                    <div className="min-w-0 space-y-4">
                        <section className="bg-background border-border space-y-4 rounded-lg border p-4">
                            <h4 className="text-sm font-semibold">Identity fields</h4>
                            <div className="grid gap-4 sm:grid-cols-2">
                                {PLAIN_FIELDS.map(
                                    ({ key, label, placeholder, hint, multiline }) => (
                                        <IdentityField
                                            key={key}
                                            id={`identity-${key}`}
                                            label={label}
                                            value={fields[key]}
                                            onChange={value =>
                                                setFields(f => ({ ...f, [key]: value }))
                                            }
                                            limit={SUBNET_IDENTITY_LIMITS[key]}
                                            placeholder={placeholder}
                                            hint={
                                                key === 'logoUrl' ? (
                                                    <LogoHint logoUrl={fields.logoUrl} />
                                                ) : (
                                                    hint
                                                )
                                            }
                                            multiline={multiline}
                                            disabled={busy || netuid === null}
                                            className={multiline ? 'sm:col-span-2' : undefined}
                                        />
                                    )
                                )}
                            </div>
                        </section>

                        <section className="bg-background border-border space-y-4 rounded-lg border p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h4 className="text-sm font-semibold">Additional</h4>
                                    <p className="text-muted-foreground text-xs">
                                        The TAO.app payload lives in this field: tagline, links,
                                        tags and the About page, compressed into 1024 bytes.
                                    </p>
                                </div>
                                <Tabs
                                    value={additionalMode}
                                    onValueChange={value =>
                                        setAdditionalMode(value as AdditionalMode)
                                    }
                                >
                                    <TabsList className="h-8">
                                        <TabsTrigger value="payload" className="text-xs">
                                            TAO.app payload
                                        </TabsTrigger>
                                        <TabsTrigger value="raw" className="text-xs">
                                            Raw text
                                        </TabsTrigger>
                                    </TabsList>
                                </Tabs>
                            </div>
                            {additionalMode === 'payload' ? (
                                <OwnerPayloadEditor
                                    key={draftEpoch}
                                    draft={draft}
                                    onChange={setDraft}
                                    issues={validation.issues}
                                    encoded={validation.empty ? null : encoded}
                                    encoding={encoding}
                                    draftEmpty={validation.empty}
                                    disabled={busy || netuid === null}
                                />
                            ) : (
                                <IdentityField
                                    id="identity-additional-raw"
                                    label="Additional (raw)"
                                    value={rawAdditional}
                                    onChange={setRawAdditional}
                                    limit={SUBNET_IDENTITY_LIMITS.additional}
                                    multiline
                                    rows={4}
                                    hint={
                                        detectPayloadVersion(rawAdditional) !== null
                                            ? 'This is the encoded TAO.app payload currently on chain. Edit it in the TAO.app payload tab, or replace it here with plain text.'
                                            : 'Stored as-is. tao.app renders structured content only from the TAO.app payload.'
                                    }
                                    disabled={busy || netuid === null}
                                />
                            )}
                        </section>
                    </div>

                    <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
                        <section className="bg-background border-border space-y-3 rounded-lg border p-4">
                            <h4 className="text-sm font-semibold">Review &amp; sign</h4>
                            <ChangeSummary
                                changedFields={changedFields}
                                hasChainIdentity={chainFields !== null}
                                chainLoad={chainLoad}
                            />
                            {fieldErrors.length > 0 && (
                                <p className="text-destructive text-xs">
                                    Over the chain limit:{' '}
                                    {fieldErrors.map(e => FIELD_LABELS[e.field]).join(', ')}.
                                </p>
                            )}
                            {additionalMode === 'payload' && payloadIssueCount > 0 && (
                                <p className="text-destructive text-xs">
                                    Fix {payloadIssueCount} payload{' '}
                                    {payloadIssueCount === 1 ? 'issue' : 'issues'} above.
                                </p>
                            )}
                            {additionalMode === 'payload' && encoded && !encoded.fits && (
                                <p className="text-destructive text-xs">
                                    The payload does not fit in 1024 bytes. Shorten the About text.
                                </p>
                            )}

                            {(inProgress || txStatus === 'finalized' || txStatus === 'error') && (
                                <TransactionAlert
                                    type={
                                        txStatus === 'finalized'
                                            ? 'success'
                                            : txStatus === 'error'
                                              ? 'error'
                                              : 'warning'
                                    }
                                    title={
                                        txStatus === 'finalized'
                                            ? 'Finalized'
                                            : txStatus === 'error'
                                              ? 'Transaction failed'
                                              : 'Transaction in progress'
                                    }
                                    message={
                                        txStatus === 'error'
                                            ? txError
                                            : (STATUS_MESSAGES[txStatus] ?? `Status: ${txStatus}`)
                                    }
                                    link={
                                        txStatus === 'finalized' && txHash
                                            ? `/tx/${txHash}`
                                            : undefined
                                    }
                                    isVisible
                                    onClose={() => {
                                        if (!inProgress) setTxStatus('idle');
                                    }}
                                />
                            )}

                            {isConnected && selectedAccount ? (
                                <Button
                                    type="button"
                                    className="w-full"
                                    onClick={handleSign}
                                    disabled={!canSign}
                                >
                                    {isSubmitting ? (
                                        'Signing…'
                                    ) : (
                                        <>
                                            <FiCheckCircle className="size-icon-md mr-1.5" />
                                            Sign with{' '}
                                            {selectedAccount.name ||
                                                formatAddress(selectedAccount.address)}
                                        </>
                                    )}
                                </Button>
                            ) : (
                                <Button type="button" className="w-full" onClick={openModal}>
                                    Connect wallet to sign
                                </Button>
                            )}
                            {isConnected && selectedAccount && !isOwner && netuid !== null && (
                                <p className="text-muted-foreground text-xs">
                                    The chain accepts this call only from the owner coldkey. Proxies
                                    need the <code>Any</code> or <code>Owner</code> proxy type.
                                </p>
                            )}
                        </section>

                        <section className="bg-background border-border space-y-3 rounded-lg border p-4">
                            <div>
                                <h4 className="text-sm font-semibold">Export</h4>
                                <p className="text-muted-foreground text-xs">
                                    Submit the same call from your own machine.
                                </p>
                            </div>
                            {netuid !== null ? (
                                <ExtrinsicExport
                                    btcliCommand={btcliCommand}
                                    callDataHex={callDataHex}
                                    buildExportDoc={() =>
                                        buildSubnetIdentityExport(netuid, fullFields, callDataHex)
                                    }
                                    filename={`subnet-identity-${netuid}.json`}
                                    disabled={!formValid}
                                />
                            ) : (
                                <p className="text-muted-foreground text-xs italic">
                                    Pick a subnet first.
                                </p>
                            )}
                        </section>
                    </div>
                </div>

                <section className="bg-background border-border space-y-4 rounded-lg border p-4">
                    <div className="flex items-center justify-between">
                        <div>
                            <h4 className="text-sm font-semibold">Preview</h4>
                            <p className="text-muted-foreground text-xs">
                                How the subnet page will render this identity.
                            </p>
                        </div>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setShowPreview(v => !v)}
                            disabled={netuid === null}
                        >
                            {showPreview ? (
                                <FiEyeOff className="size-icon-md mr-1.5" />
                            ) : (
                                <FiEye className="size-icon-md mr-1.5" />
                            )}
                            {showPreview ? 'Hide preview' : 'Show preview'}
                        </Button>
                    </div>
                    {showPreview && netuid !== null && (
                        <IdentityPreview
                            netuid={netuid}
                            fields={fullFields}
                            payload={additionalMode === 'payload' ? validation.payload : null}
                            screenerItem={screenerItem}
                        />
                    )}
                </section>
            </div>
        </AdminToolFrame>
    );
}

function ChangeSummary({
    changedFields,
    hasChainIdentity,
    chainLoad,
}: {
    changedFields: (keyof SubnetIdentityFields)[];
    hasChainIdentity: boolean;
    chainLoad: 'idle' | 'loading' | 'loaded' | 'error';
}) {
    if (chainLoad === 'loading') {
        return <p className="text-muted-foreground text-xs">Reading current identity…</p>;
    }
    if (changedFields.length === 0) {
        return (
            <p className="text-muted-foreground text-xs">
                {hasChainIdentity
                    ? 'No changes from the on-chain identity.'
                    : 'Nothing to set yet.'}
            </p>
        );
    }
    return (
        <div className="text-xs">
            <p className="text-muted-foreground mb-1">
                {hasChainIdentity ? 'Changed fields' : 'Fields to set'} ({changedFields.length}):
            </p>
            <ul className="flex flex-wrap gap-1">
                {changedFields.map(key => (
                    <li key={key}>
                        <Badge variant="secondary">{FIELD_LABELS[key]}</Badge>
                    </li>
                ))}
            </ul>
            <p className="text-muted-foreground mt-2 text-xs">
                The call replaces the whole identity; unchanged fields are sent as they are.
            </p>
        </div>
    );
}
