'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useWallet } from '@/context/wallet-context';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { dataErrorMessage, isDataError, logDataError } from '@/lib/data-error';
import { GAMMA_QUERY_KEY, type GammaReadAt } from '@/lib/gamma-client';
import {
    isGammaReviewCurrent,
    normalizeGammaExecution,
    normalizeGammaIntent,
    type GammaExecution,
    type GammaIntent,
} from '@/lib/gamma-operations';
import { checkGammaFunding, prepareGammaReview, type GammaReview } from '@/lib/gamma-preflight';
import { listGammaReceipts, recoverGammaReceipt, type GammaReceipt } from '@/lib/gamma-receipts';
import {
    GAMMA_DELAYED_ROUTE_EXPLANATION,
    GammaFeeReviewRequired,
    resumeGammaAnnouncement,
    estimateGammaFees,
    submitGammaReview,
    type GammaFeeRow,
} from '@/lib/gamma-transactions';
import { relayAvailable, useRelayConfig } from '@/lib/relay-client';
import type { TransactionStatus } from '@/lib/subtensor-utils';
import { GammaReviewDetails } from './GammaReviewDetails';
import { GammaReceiptView, gammaReceiptNeedsRecovery } from './gamma-receipt-view';
import { GAMMA_ACTION_LABELS, gammaInputAddress } from './gamma-ui';

type DraftReview = {
    review: GammaReview;
    fees: GammaFeeRow[];
    source: string | undefined;
    feeReview?: GammaFeeReviewRequired;
};

export type GammaControls = {
    account: string | null;
    busy: boolean;
    canReview: boolean;
    activeReceiptId: string | null;
    isPending: (intent: Pick<GammaIntent, 'netuid' | 'kind'> & { hotkey?: string }) => boolean;
    review: (buildIntent: () => GammaIntent) => void;
    receipts: readonly GammaReceipt[];
    checking: string | null;
    checkStatus: (receipt: GammaReceipt) => void;
};

const SIGNING_STATES = new Set<TransactionStatus>([
    'signing',
    'mev_signing_original',
    'mev_signing_encrypted',
]);
const submissions = new Set<string>();

/**
 * Runs one Gamma submission per account at a time: across tabs where the
 * browser has Web Locks, otherwise within this tab. A saved receipt only
 * blocks a repeat once it has a signed stage, so two tabs could otherwise both
 * pass that check while their wallets are still asking for approval.
 * Returns false when another submission holds the account.
 */
async function withGammaSubmission(scope: string, run: () => Promise<void>) {
    if (submissions.has(scope)) return false;
    submissions.add(scope);
    try {
        const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
        if (!locks) {
            await run();
            return true;
        }
        return await locks.request(
            `gamma-submission:${scope}`,
            { ifAvailable: true },
            async lock => {
                if (!lock) return false;
                await run();
                return true;
            }
        );
    } finally {
        submissions.delete(scope);
    }
}

function gammaErrorText(error: unknown, fallback: string) {
    if (isDataError(error)) {
        logDataError(error);
        return `${fallback} ${dataErrorMessage(error)}`;
    }
    if (error instanceof Error && error.name === 'Error') return error.message;
    logDataError(error, 'Gamma');
    return fallback;
}

function conflicts(
    receipt: GammaReceipt,
    genesisHash: string,
    account: string | null,
    intent: Pick<GammaIntent, 'netuid' | 'kind'> & { hotkey?: string }
) {
    const saved = receipt.intent;
    return (
        (gammaReceiptNeedsRecovery(receipt) || receipt.status === 'announced') &&
        receipt.execution.genesisHash === genesisHash &&
        receipt.execution.effectiveAccount === account &&
        saved.kind === intent.kind &&
        saved.netuid === intent.netuid &&
        (!('hotkey' in saved) || saved.hotkey === intent.hotkey)
    );
}

export function GammaWorkspace({
    at,
    network,
    children,
    onSucceeded,
    showResult = true,
    connectButton = true,
}: {
    at: GammaReadAt;
    network: string;
    children: (controls: GammaControls) => ReactNode;
    onSucceeded?: (receipt: GammaReceipt) => void;
    showResult?: boolean;
    /** Off where the page already has its own wallet control, as Subnet Admin does. */
    connectButton?: boolean;
}) {
    const { api, isConnected } = useSubtensorApi();
    const { selectedAccount, accounts, openModal } = useWallet();
    const settings = useGlobalSettings();
    const relay = useRelayConfig(
        Boolean(
            selectedAccount &&
            settings.isMevShieldOn &&
            settings.isRelayEnabled &&
            !selectedAccount.proxy?.delay
        )
    );
    const queryClient = useQueryClient();
    const id = useId();
    const account = selectedAccount ? gammaInputAddress(selectedAccount.address) : null;
    const signer = selectedAccount ? gammaInputAddress(selectedAccount.signer.address) : null;
    const proxy = selectedAccount?.proxy;
    const wantsRelay = settings.isMevShieldOn && settings.isRelayEnabled;
    const relayConfig = wantsRelay && relayAvailable(relay.data) ? relay.data : null;
    const recipient = relayConfig && gammaInputAddress(relayConfig.feeRecipient);
    const blockedRoute =
        proxy?.delay && settings.isMevShieldOn
            ? 'Turn off MEV Shield to use this delayed proxy.'
            : wantsRelay && (!relayConfig || !recipient)
              ? relay.isPending
                  ? 'Loading the relay fee…'
                  : 'Relay is unavailable. Turn off relay to use MEV Shield without it.'
              : null;

    let execution: GammaExecution | null = null;
    if (account && signer && !blockedRoute && (!proxy || proxy.forceProxyType)) {
        const common = {
            genesisHash: at.genesisHash,
            effectiveAccount: account,
            signer,
            proxy: proxy?.forceProxyType
                ? { proxyType: proxy.forceProxyType, delay: proxy.delay ?? 0 }
                : null,
        };
        execution =
            relayConfig && recipient
                ? {
                      ...common,
                      route: 'relay',
                      relay: { recipient, amountRao: BigInt(relayConfig.fee) },
                  }
                : { ...common, route: settings.isMevShieldOn ? 'mev' : 'plain' };
    }

    const [review, setReview] = useState<DraftReview | null>(null);
    const [busy, setBusy] = useState<'review' | 'submit' | null>(null);
    const [progress, setProgress] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [receiptIssue, setReceiptIssue] = useState<string | null>(null);
    const [result, setResult] = useState<GammaReceipt | null>(null);
    const [receipts, setReceipts] = useState<GammaReceipt[]>([]);
    const [checking, setChecking] = useState<string | null>(null);
    const reviewButton = useRef<HTMLElement | null>(null);
    const request = useRef(false);
    const resultPanel = useRef<HTMLDivElement | null>(null);
    const recovery = useRef(false);
    const live = useRef({ execution, api, isConnected, source: selectedAccount?.source });
    live.current = { execution, api, isConnected, source: selectedAccount?.source };

    useEffect(() => {
        function readReceipts() {
            try {
                setReceipts(listGammaReceipts());
                setReceiptIssue(null);
            } catch (e) {
                setReceiptIssue(gammaErrorText(e, 'Saved Gamma transactions are unavailable.'));
            }
        }
        readReceipts();
        window.addEventListener('storage', readReceipts);
        window.addEventListener('focus', readReceipts);
        return () => {
            window.removeEventListener('storage', readReceipts);
            window.removeEventListener('focus', readReceipts);
        };
    }, []);

    function record(receipt: GammaReceipt) {
        const saved = { ...receipt };
        setResult(saved);
        setReceipts(current => [
            saved,
            ...current.filter(row => row.operationId !== saved.operationId),
        ]);
    }

    function requireNoConflictingReceipt(
        candidate: GammaExecution,
        intent: GammaIntent,
        resuming?: string
    ) {
        if (
            listGammaReceipts().some(
                receipt =>
                    receipt.operationId !== resuming &&
                    conflicts(receipt, candidate.genesisHash, candidate.effectiveAccount, intent)
            )
        ) {
            throw new Error(
                'This action is already pending. Check its status in Activity or Saved transactions.'
            );
        }
    }

    function reviewIsCurrent(candidate: DraftReview) {
        const current = live.current;
        return (
            current.isConnected &&
            current.api === api &&
            current.source === candidate.source &&
            current.execution !== null &&
            isGammaReviewCurrent(candidate.review, current.execution, candidate.review.intent)
        );
    }

    async function openReview(buildIntent: () => GammaIntent) {
        if (!api || !isConnected || !execution || request.current) return;
        request.current = true;
        setBusy('review');
        setError(null);
        setResult(null);
        reviewButton.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        try {
            const intended = normalizeGammaIntent(buildIntent());
            const candidate = normalizeGammaExecution(execution);
            requireNoConflictingReceipt(candidate, intended);
            const draftReview = await prepareGammaReview(api, queryClient, candidate, intended);
            const fees = await estimateGammaFees(api, draftReview);
            checkGammaFunding(
                draftReview,
                fees
                    .filter(row => row.userFunded && row.stage !== 'relayPayment')
                    .map(row => ({
                        payer: row.payer,
                        amountRao: row.amountRao,
                    }))
            );
            const draft = { review: draftReview, fees, source: selectedAccount?.source };
            if (!reviewIsCurrent(draft))
                throw new Error('The wallet, network or route changed. Review the action again.');
            setReview(draft);
        } catch (e) {
            setError(gammaErrorText(e, 'Could not prepare the Gamma review.'));
        } finally {
            setBusy(null);
            request.current = false;
        }
    }

    async function confirm() {
        if (!review || !api || !selectedAccount || request.current || !reviewIsCurrent(review))
            return;
        const reviewing = review;
        const e = reviewing.review.execution;
        const scope = `${e.genesisHash}:${e.effectiveAccount}`;
        request.current = true;
        let ran = false;
        try {
            ran = await withGammaSubmission(scope, () => submit(reviewing, api, selectedAccount));
        } finally {
            request.current = false;
        }
        if (!ran) {
            setError('A Gamma transaction is already in progress for this account.');
            setReview(null);
        }
    }

    async function submit(
        reviewing: DraftReview,
        api: NonNullable<typeof live.current.api>,
        selectedAccount: NonNullable<ReturnType<typeof useWallet>['selectedAccount']>
    ) {
        const e = reviewing.review.execution;
        setBusy('submit');
        setError(null);
        setProgress('Checking the reviewed transaction…');
        let last: GammaReceipt | undefined;
        let nextReview: DraftReview | null = null;
        try {
            const resuming =
                reviewing.feeReview?.stage === 'execution' ? reviewing.feeReview : undefined;
            requireNoConflictingReceipt(e, reviewing.review.intent, resuming?.operationId);
            const options = {
                account: selectedAccount,
                allAccounts: accounts,
                reviewedFees: reviewing.fees,
                onStatusChange: (status: TransactionStatus) =>
                    setProgress(
                        SIGNING_STATES.has(status)
                            ? 'Approve the transaction in your wallet…'
                            : status === 'delay' || status === 'announced'
                              ? 'Waiting for the proxy delay…'
                              : 'Waiting for finalization…'
                    ),
                onReceipt: (receipt: GammaReceipt) => {
                    last = receipt;
                    record(receipt);
                },
            };
            const receipt = resuming
                ? await resumeGammaAnnouncement(api, queryClient, resuming.operationId, {
                      ...options,
                      feeReview: resuming,
                  })
                : await submitGammaReview(api, queryClient, reviewing.review, options);
            record(receipt);
            if (receipt.status === 'succeeded') onSucceeded?.(receipt);
        } catch (e) {
            if (
                e instanceof GammaFeeReviewRequired &&
                (!last?.stages.length ||
                    (e.stage === 'execution' &&
                        last.status === 'announced' &&
                        !last.stages.some(row => row.stage === 'execution')))
            ) {
                nextReview = { ...reviewing, review: e.review, fees: e.fees, feeReview: e };
                if (last?.stages.length) record(last);
                else setResult(null);
            } else if (last && last.stages.length > 0) {
                record(last);
            } else {
                setResult(null);
                setError(gammaErrorText(e, 'Could not submit the Gamma transaction.'));
            }
        } finally {
            if (last?.stages.length) {
                void queryClient.invalidateQueries({ queryKey: [GAMMA_QUERY_KEY, at.genesisHash] });
            }
            setReview(nextReview);
            setBusy(null);
        }
    }

    async function checkStatus(receipt: GammaReceipt) {
        if (
            !api ||
            !isConnected ||
            request.current ||
            recovery.current ||
            !gammaReceiptNeedsRecovery(receipt)
        )
            return;
        recovery.current = true;
        setChecking(receipt.operationId);
        setError(null);
        try {
            const saved =
                listGammaReceipts().find(row => row.operationId === receipt.operationId) ?? receipt;
            const next = gammaReceiptNeedsRecovery(saved)
                ? await recoverGammaReceipt(api, saved)
                : saved;
            record(next);
            if (next.status === 'succeeded') {
                void queryClient.invalidateQueries({ queryKey: [GAMMA_QUERY_KEY, at.genesisHash] });
                onSucceeded?.(next);
            }
        } catch (e) {
            setError(gammaErrorText(e, 'Could not check the saved transaction.'));
        } finally {
            setChecking(null);
            recovery.current = false;
        }
    }

    const canReview = Boolean(api && isConnected && execution && !receiptIssue);
    const savedForAccount = receipts.filter(
        receipt =>
            receipt.stages.length > 0 &&
            receipt.execution.genesisHash === at.genesisHash &&
            receipt.execution.effectiveAccount === account
    );
    const visibleResult =
        showResult &&
        result?.stages.length &&
        result.execution.genesisHash === at.genesisHash &&
        result.execution.effectiveAccount === account
            ? result
            : null;
    return (
        <div className="grid min-w-0 gap-4">
            {selectedAccount ? (
                <section
                    className="bg-card grid gap-3 rounded-md border p-4"
                    aria-label="Gamma signing settings"
                >
                    <div className="flex flex-wrap gap-x-6 gap-y-3">
                        <div className="flex items-center gap-2">
                            <Switch
                                id={`${id}-mev`}
                                checked={settings.isMevShieldOn}
                                onCheckedChange={settings.setIsMevShieldOn}
                                disabled={busy !== null}
                            />
                            <Label htmlFor={`${id}-mev`}>MEV Shield</Label>
                        </div>
                        <div className="flex items-center gap-2">
                            <Switch
                                id={`${id}-relay`}
                                checked={settings.isRelayEnabled}
                                onCheckedChange={settings.setIsRelayEnabled}
                                disabled={busy !== null || !settings.isMevShieldOn}
                            />
                            <Label htmlFor={`${id}-relay`}>
                                Relay
                                {!settings.isMevShieldOn && settings.isRelayEnabled
                                    ? ' (inactive)'
                                    : ''}
                            </Label>
                        </div>
                    </div>
                    {proxy?.delay ? (
                        <p className="text-muted-foreground text-sm">
                            {GAMMA_DELAYED_ROUTE_EXPLANATION}
                        </p>
                    ) : null}
                    {blockedRoute && (
                        <p role="status" className="text-muted-foreground text-sm">
                            {blockedRoute}
                        </p>
                    )}
                    {proxy && !proxy.forceProxyType && (
                        <p role="alert" className="text-sm">
                            Select a wallet account with an explicit proxy grant.
                        </p>
                    )}
                    {receiptIssue && (
                        <p role="alert" className="text-destructive text-sm">
                            {receiptIssue}
                        </p>
                    )}
                </section>
            ) : connectButton ? (
                <div className="flex flex-wrap items-center gap-3">
                    <Button type="button" variant="outline" onClick={openModal}>
                        Connect wallet
                    </Button>
                    <p className="text-muted-foreground text-sm">
                        Connect a wallet to sign Gamma transactions.
                    </p>
                </div>
            ) : (
                <p className="text-muted-foreground text-sm">
                    Connect a wallet (top right) to sign Gamma transactions.
                </p>
            )}
            {visibleResult && (
                <Card className="p-4" ref={resultPanel} tabIndex={-1}>
                    <GammaReceiptView
                        receipt={visibleResult}
                        retry={() => void checkStatus(visibleResult)}
                        checking={checking === visibleResult.operationId}
                        disabled={busy !== null}
                    />
                </Card>
            )}
            {error && (
                <p role="alert" className="text-destructive text-sm">
                    {error}
                </p>
            )}
            {busy === 'review' && (
                <p role="status" className="text-muted-foreground text-sm">
                    Checking Gamma details…
                </p>
            )}
            {children({
                account,
                busy: busy !== null,
                canReview,
                activeReceiptId: visibleResult?.operationId ?? null,
                isPending: intent =>
                    savedForAccount.some(receipt =>
                        conflicts(receipt, at.genesisHash, account, intent)
                    ),
                review: openReview,
                receipts: savedForAccount,
                checking,
                checkStatus,
            })}
            <Dialog
                open={review !== null}
                onOpenChange={open => {
                    if (!open && busy !== 'submit') setReview(null);
                }}
            >
                {review && (
                    <DialogContent
                        className="max-h-[85dvh] overflow-y-auto"
                        onCloseAutoFocus={event => {
                            const target = resultPanel.current ?? reviewButton.current;
                            if (target?.isConnected) {
                                event.preventDefault();
                                target.focus();
                            }
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>
                                Review{' '}
                                {GAMMA_ACTION_LABELS[review.review.intent.kind].replace(
                                    /^./,
                                    letter => letter.toLowerCase()
                                )}
                            </DialogTitle>
                            <DialogDescription>
                                {review.feeReview
                                    ? review.feeReview.message
                                    : 'Check the details before approving in your wallet.'}
                            </DialogDescription>
                        </DialogHeader>
                        <GammaReviewDetails
                            review={review.review}
                            fees={
                                review.feeReview?.stage === 'execution'
                                    ? review.fees.filter(row => row.stage === 'execution')
                                    : review.fees
                            }
                            network={network}
                        />
                        {review.feeReview?.stage === 'execution' && (
                            <p className="text-muted-foreground text-sm">
                                This resumes the existing announcement. Its announcement fee was
                                already paid and its deposit is already reserved.
                            </p>
                        )}
                        {busy === 'submit' && (
                            <p role="status" className="text-sm">
                                {progress}
                            </p>
                        )}
                        {busy !== 'submit' && !reviewIsCurrent(review) && (
                            <p role="alert" className="text-destructive text-sm">
                                The wallet, network or route changed. Review the action again.
                            </p>
                        )}
                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={busy === 'submit'}
                                onClick={() => setReview(null)}
                            >
                                Back
                            </Button>
                            <Button
                                type="button"
                                disabled={busy === 'submit' || !reviewIsCurrent(review)}
                                onClick={() => void confirm()}
                            >
                                {busy === 'submit'
                                    ? 'Transaction in progress…'
                                    : 'Confirm in wallet'}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                )}
            </Dialog>
        </div>
    );
}
