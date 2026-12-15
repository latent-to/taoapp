'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { FiAlertTriangle, FiCheckCircle, FiRefreshCw } from 'react-icons/fi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TransactionAlert } from '@/components/ui/transaction-alert';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { friendlyIdentityError } from '@/lib/subnet-identity/errors';
import {
    buildBtcliColdkeyIdentityCommand,
    buildColdkeyIdentityExport,
} from '@/lib/subnet-identity/export';
import {
    COLDKEY_IDENTITY_FIELD_ORDER,
    COLDKEY_IDENTITY_LIMITS,
    emptyColdkeyIdentity,
    validateColdkeyIdentityFields,
    type ColdkeyIdentityFields,
} from '@/lib/subnet-identity/identity-fields';
import {
    buildSetColdkeyIdentityTx,
    getColdkeyIdentityRaw,
    hasRegisteredHotkey,
    setColdkeyIdentity,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { formatAddress, isValidSS58 } from '@/lib/wallet-utils';
import { AdminToolFrame } from './AdminToolFrame';
import { ExtrinsicExport } from './ExtrinsicExport';
import { IdentityField } from './IdentityField';

const FIELDS: {
    key: keyof ColdkeyIdentityFields;
    label: string;
    placeholder?: string;
    hint?: string;
    multiline?: boolean;
}[] = [
    { key: 'name', label: 'Display name', placeholder: 'Shown next to your hotkeys and coldkey' },
    { key: 'url', label: 'Website', placeholder: 'https://example.com' },
    { key: 'githubRepo', label: 'GitHub', placeholder: 'https://github.com/org' },
    { key: 'image', label: 'Image URL', placeholder: 'https://example.com/avatar.png' },
    { key: 'discord', label: 'Discord', placeholder: 'https://discord.gg/… or a handle' },
    { key: 'description', label: 'Description', multiline: true },
    { key: 'additional', label: 'Additional', multiline: true },
];

const FIELD_LABELS = Object.fromEntries(FIELDS.map(f => [f.key, f.label])) as Record<
    keyof ColdkeyIdentityFields,
    string
>;

const STATUS_MESSAGES: Partial<Record<TransactionStatus, string>> = {
    preparing: 'Preparing transaction…',
    signing: 'Waiting for your wallet signature…',
    broadcasting: 'Broadcasting to the network…',
    inBlock: 'Included in a block, waiting for finalization…',
    finalized: 'Coldkey identity updated.',
};

/**
 * Coldkey identity tool (`IdentitiesV2` via `setIdentity`). The identity is
 * always written for the coldkey that signs, so the connected account is the
 * subject; any address can be loaded to inspect or to prepare an export for.
 * The chain requires the coldkey to own a hotkey registered on some subnet.
 */
export function ColdkeyIdentityTool() {
    const { api, isConnected: apiConnected } = useSubtensorApi();
    const { isConnected, selectedAccount, accounts, openModal } = useWallet();

    const [coldkey, setColdkey] = useState('');
    const [coldkeyTouched, setColdkeyTouched] = useState(false);
    useEffect(() => {
        if (!coldkeyTouched && selectedAccount) setColdkey(selectedAccount.address);
    }, [selectedAccount, coldkeyTouched]);
    const coldkeyValid = isValidSS58(coldkey);
    const signerIsSubject = Boolean(selectedAccount && selectedAccount.address === coldkey);

    const [fields, setFields] = useState<ColdkeyIdentityFields>(emptyColdkeyIdentity);
    const [chainFields, setChainFields] = useState<ColdkeyIdentityFields | null>(null);
    const [chainLoad, setChainLoad] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
    const [hotkeyRegistered, setHotkeyRegistered] = useState<boolean | undefined>(undefined);
    const loadRequest = useRef(0);

    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [txError, setTxError] = useState('');
    const [txHash, setTxHash] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const loadFromChain = useCallback(async () => {
        if (!api || !coldkeyValid) return;
        const request = ++loadRequest.current;
        setChainLoad('loading');
        const [identity, registered] = await Promise.all([
            getColdkeyIdentityRaw(api, coldkey),
            hasRegisteredHotkey(api, coldkey),
        ]);
        if (request !== loadRequest.current) return;
        setHotkeyRegistered(registered);
        if (identity === undefined) {
            setChainLoad('error');
            return;
        }
        const full: ColdkeyIdentityFields = {
            name: identity?.name ?? '',
            url: identity?.url ?? '',
            githubRepo: identity?.githubRepo ?? '',
            image: identity?.image ?? '',
            discord: identity?.discord ?? '',
            description: identity?.description ?? '',
            additional: identity?.additional ?? '',
        };
        setChainFields(identity === null ? null : full);
        setFields(full);
        setChainLoad('loaded');
    }, [api, coldkey, coldkeyValid]);

    // Reset on subject change, prefill once per coldkey (not on api reconnect).
    const loadedColdkey = useRef<string | null>(null);
    useEffect(() => {
        loadedColdkey.current = null;
        setChainFields(null);
        setChainLoad('idle');
        setHotkeyRegistered(undefined);
        setFields(emptyColdkeyIdentity());
        setTxStatus('idle');
        setTxError('');
        setTxHash(null);
    }, [coldkey]);
    useEffect(() => {
        if (!coldkeyValid || !api || !apiConnected) return;
        if (loadedColdkey.current === coldkey) return;
        loadedColdkey.current = coldkey;
        void loadFromChain();
    }, [coldkey, coldkeyValid, api, apiConnected, loadFromChain]);

    const fieldErrors = validateColdkeyIdentityFields(fields);
    const changedFields = useMemo(
        () =>
            COLDKEY_IDENTITY_FIELD_ORDER.filter(key =>
                chainFields ? chainFields[key] !== fields[key] : fields[key] !== ''
            ),
        [chainFields, fields]
    );

    const callDataHex = useMemo(() => {
        if (!api || fieldErrors.length > 0) return null;
        try {
            return buildSetColdkeyIdentityTx(api, fields).method.toHex();
        } catch (error) {
            console.warn('Could not build setIdentity call data:', error);
            return null;
        }
    }, [api, fields, fieldErrors.length]);
    const btcliCommand = useMemo(() => buildBtcliColdkeyIdentityCommand(fields), [fields]);

    const formValid = fieldErrors.length === 0;
    const canSign =
        formValid &&
        Boolean(api) &&
        apiConnected &&
        isConnected &&
        Boolean(selectedAccount) &&
        signerIsSubject &&
        !isSubmitting &&
        changedFields.length > 0;

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) setTxError(friendlyIdentityError(message));
    }

    async function handleSign() {
        if (!api || !selectedAccount || !formValid || !signerIsSubject) return;
        setIsSubmitting(true);
        setTxError('');
        setTxHash(null);
        setTxStatus('preparing');
        try {
            const hash = await setColdkeyIdentity(api, fields, selectedAccount, {
                account: selectedAccount,
                allAccounts: accounts,
                onStatusChange: handleStatusChange,
            });
            setTxHash(hash);
            setTxStatus('finalized');
            await loadFromChain();
        } catch (error: any) {
            setTxError(friendlyIdentityError(error?.message ?? 'Failed to set identity'));
            setTxStatus('error');
        } finally {
            setIsSubmitting(false);
        }
    }

    const busy = isSubmitting;
    const inProgress = txStatus !== 'idle' && txStatus !== 'finalized' && txStatus !== 'error';

    return (
        <AdminToolFrame
            title="Coldkey identity"
            description="Set the on-chain identity shown for your coldkey and its hotkeys. Sign here, or export the extrinsic and submit it with btcli."
        >
            <div className="bg-card flex w-full flex-col gap-4 rounded-md border p-3 sm:p-4">
                <section className="bg-background border-border space-y-3 rounded-lg border p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-sm font-semibold">Coldkey</h4>
                        <div className="flex items-center gap-2">
                            {coldkeyValid && selectedAccount && (
                                <Badge variant={signerIsSubject ? 'default' : 'outline'}>
                                    {signerIsSubject
                                        ? 'Connected account'
                                        : 'Read-only: not the connected account'}
                                </Badge>
                            )}
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => void loadFromChain()}
                                disabled={!api || !coldkeyValid || chainLoad === 'loading' || busy}
                                title="Discard edits and reload from chain"
                            >
                                <FiRefreshCw
                                    className={`mr-1 h-3.5 w-3.5 ${chainLoad === 'loading' ? 'animate-spin' : ''}`}
                                />
                                Reload from chain
                            </Button>
                        </div>
                    </div>
                    <div className="max-w-form space-y-1.5">
                        <Label htmlFor="coldkey-address" className="text-xs font-medium">
                            Address
                        </Label>
                        <Input
                            id="coldkey-address"
                            value={coldkey}
                            onChange={e => {
                                setColdkeyTouched(true);
                                setColdkey(e.target.value.trim());
                            }}
                            placeholder="5…"
                            className="font-mono"
                            disabled={busy}
                        />
                        {coldkey && !coldkeyValid && (
                            <p className="text-destructive text-xs">Not a valid SS58 address.</p>
                        )}
                    </div>
                    {!isConnected && (
                        <p className="text-muted-foreground text-xs">
                            Connect a wallet (top right) to load your own identity and to sign.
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
                            This coldkey has no identity on chain yet.
                        </p>
                    )}
                    {hotkeyRegistered === false && (
                        <p className="text-warning flex items-center gap-1 text-xs">
                            <FiAlertTriangle className="size-icon-sm" />
                            None of this coldkey&apos;s hotkeys is registered on a subnet. The chain
                            rejects <code>setIdentity</code> until one is.
                        </p>
                    )}
                </section>

                <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
                    <section className="bg-background border-border min-w-0 space-y-4 rounded-lg border p-4">
                        <h4 className="text-sm font-semibold">Identity fields</h4>
                        <div className="grid gap-4 sm:grid-cols-2">
                            {FIELDS.map(({ key, label, placeholder, hint, multiline }) => (
                                <IdentityField
                                    key={key}
                                    id={`coldkey-${key}`}
                                    label={label}
                                    value={fields[key]}
                                    onChange={value => setFields(f => ({ ...f, [key]: value }))}
                                    limit={COLDKEY_IDENTITY_LIMITS[key]}
                                    placeholder={placeholder}
                                    hint={hint}
                                    multiline={multiline}
                                    disabled={busy}
                                    className={multiline ? 'sm:col-span-2' : undefined}
                                />
                            ))}
                        </div>
                    </section>

                    <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
                        <section className="bg-background border-border space-y-3 rounded-lg border p-4">
                            <h4 className="text-sm font-semibold">Review &amp; sign</h4>
                            {chainLoad === 'loading' ? (
                                <p className="text-muted-foreground text-xs">
                                    Reading current identity…
                                </p>
                            ) : changedFields.length === 0 ? (
                                <p className="text-muted-foreground text-xs">
                                    {chainFields
                                        ? 'No changes from the on-chain identity.'
                                        : 'Nothing to set yet.'}
                                </p>
                            ) : (
                                <div className="text-xs">
                                    <p className="text-muted-foreground mb-1">
                                        {chainFields ? 'Changed fields' : 'Fields to set'} (
                                        {changedFields.length}):
                                    </p>
                                    <ul className="flex flex-wrap gap-1">
                                        {changedFields.map(key => (
                                            <li key={key}>
                                                <Badge variant="secondary">
                                                    {FIELD_LABELS[key]}
                                                </Badge>
                                            </li>
                                        ))}
                                    </ul>
                                    <p className="text-muted-foreground mt-2 text-xs">
                                        The call replaces the whole identity; unchanged fields are
                                        sent as they are.
                                    </p>
                                </div>
                            )}
                            {fieldErrors.length > 0 && (
                                <p className="text-destructive text-xs">
                                    Over the chain limit:{' '}
                                    {fieldErrors.map(e => FIELD_LABELS[e.field]).join(', ')}.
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
                            {isConnected && selectedAccount && coldkeyValid && !signerIsSubject && (
                                <p className="text-muted-foreground text-xs">
                                    The identity is written for the signing coldkey. Switch the
                                    connected account to {formatAddress(coldkey)} to sign, or export
                                    the call.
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
                            <ExtrinsicExport
                                btcliCommand={btcliCommand}
                                callDataHex={callDataHex}
                                buildExportDoc={() =>
                                    buildColdkeyIdentityExport(
                                        fields,
                                        coldkeyValid ? coldkey : null,
                                        callDataHex
                                    )
                                }
                                filename={`coldkey-identity-${coldkeyValid ? coldkey.slice(0, 8) : 'draft'}.json`}
                                disabled={!formValid}
                            />
                        </section>
                    </div>
                </div>
            </div>
        </AdminToolFrame>
    );
}
