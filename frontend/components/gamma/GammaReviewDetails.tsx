'use client';

import type { GammaReview } from '@/lib/gamma-preflight';
import { gammaCapAmount } from '@/lib/gamma-operations';
import type { GammaFeeRow } from '@/lib/gamma-transactions';
import {
    GammaAddress,
    GammaDepositTermsView,
    GammaFact,
    gammaCapLabel,
    gammaQuantity,
} from './gamma-ui';

const FEE_STAGES: Record<GammaFeeRow['stage'], string> = {
    transaction: 'Transaction',
    announcement: 'Proxy announcement',
    announcementReserve: 'Announcement reserve',
    execution: 'Proxy execution',
    mevInner: 'MEV Shield inner transaction',
    mevOuter: 'MEV Shield outer transaction',
    relayPayment: 'Relay payment',
};

const FEE_TYPES: Record<GammaFeeRow['estimate'], string> = {
    fee: 'Estimated fee',
    upperBound: 'Upper fee estimate',
    reservation: 'TAO reserved',
    payment: 'Payment',
};

export function GammaReviewDetails({
    review,
    fees,
    network,
}: {
    review: GammaReview;
    fees: readonly GammaFeeRow[];
    network: string;
}) {
    const { execution, details, intent, call } = review;
    return (
        <div className="grid min-w-0 gap-4">
            <dl className="grid gap-2">
                <GammaFact label="Network">{network}</GammaFact>
                <GammaFact
                    label={
                        intent.kind === 'spend'
                            ? 'Effective spender account'
                            : 'Effective account (coldkey)'
                    }
                >
                    <GammaAddress address={execution.effectiveAccount} full />
                </GammaFact>
                <GammaFact label="Wallet signer">
                    <GammaAddress address={execution.signer} full />
                </GammaFact>
                <GammaFact label="Transaction route">
                    {execution.route === 'relay'
                        ? 'MEV Shield with relay'
                        : execution.route === 'mev'
                          ? 'MEV Shield'
                          : 'Plain'}
                    {execution.proxy && ` · ${execution.proxy.proxyType} proxy`}
                    {execution.proxy?.delay ? ` · ${execution.proxy.delay} block delay` : ''}
                </GammaFact>
                {execution.route === 'relay' && (
                    <GammaFact label="Relay payment recipient">
                        <GammaAddress address={execution.relay.recipient} full />
                    </GammaFact>
                )}
                <GammaFact label="Subnet">SN{intent.netuid}</GammaFact>
                {'hotkey' in intent && (
                    <GammaFact
                        label={details.kind === 'service' ? 'Service hotkey' : 'Deposit hotkey'}
                    >
                        <GammaAddress address={intent.hotkey} full />
                    </GammaFact>
                )}
                {details.kind === 'mint' && call.kind === 'mint' && (
                    <>
                        <GammaFact label="Source">
                            {call.source === 'tao'
                                ? 'Wallet TAO'
                                : 'Existing alpha stake on this subnet'}
                        </GammaFact>
                        {call.source === 'stake' && (
                            <GammaFact label="Source stake hotkey">
                                <GammaAddress address={call.sourceStakeHotkey} full />
                            </GammaFact>
                        )}
                        <GammaFact label="Maximum to use">
                            {gammaQuantity(call.amount, call.source === 'tao' ? 'TAO' : 'alpha')}
                        </GammaFact>
                        <GammaFact label="Estimated Gamma">
                            {gammaQuantity(details.quote.gamma_out)}
                        </GammaFact>
                        <GammaFact label="Minimum Gamma received">
                            {gammaQuantity(call.minGammaOut)}
                        </GammaFact>
                        <GammaDepositTermsView
                            spender={details.terms.spender}
                            cap={details.terms.dailySpendCap}
                            full
                        />
                    </>
                )}
                {details.kind === 'move' && intent.kind === 'move' && (
                    <>
                        <GammaFact label="Destination hotkey">
                            <GammaAddress address={intent.destinationHotkey} full />
                        </GammaFact>
                        <GammaFact label="Move up to">{gammaQuantity(intent.amount)}</GammaFact>
                        <GammaFact label="Estimated move">
                            {gammaQuantity(details.estimatedAmount)}
                        </GammaFact>
                        <GammaFact label="Destination">
                            {details.destination
                                ? 'Existing deposit · keeps its terms'
                                : 'New deposit · inherits the source terms'}
                        </GammaFact>
                        <GammaDepositTermsView
                            spender={details.destinationTerms.spender}
                            cap={details.destinationTerms.dailySpendCap}
                            full
                        />
                    </>
                )}
                {details.kind === 'deposit' && (
                    <>
                        {intent.kind === 'spend' && (
                            <>
                                <GammaFact label="Deposit owner (coldkey)">
                                    <GammaAddress address={details.deposit.coldkey} full />
                                </GammaFact>
                                <GammaFact label="Spendable now">
                                    {gammaQuantity(details.deposit.spendable)}
                                </GammaFact>
                                <GammaFact label="Spend amount">
                                    {gammaQuantity(intent.amount)}
                                </GammaFact>
                                <GammaFact label="Reference">
                                    <span className="font-mono">{intent.reference}</span>
                                </GammaFact>
                            </>
                        )}
                        {intent.kind === 'setCap' && (
                            <>
                                <GammaFact label="Current cap">
                                    {gammaCapLabel(details.deposit.daily_spend_cap)}
                                </GammaFact>
                                <GammaFact label="New cap">
                                    {gammaCapLabel(gammaCapAmount(intent.cap))}
                                </GammaFact>
                            </>
                        )}
                        {intent.kind === 'setSpender' && (
                            <>
                                <GammaFact label="Current spender">
                                    <GammaAddress address={details.deposit.spender} full />
                                </GammaFact>
                                <GammaFact label="New spender">
                                    <GammaAddress address={intent.spender} full />
                                </GammaFact>
                            </>
                        )}
                    </>
                )}
                {intent.kind === 'setEnabled' && (
                    <GammaFact label="Subnet Gamma setting">
                        {intent.enabled ? 'Enable minting' : 'Disable minting'}
                    </GammaFact>
                )}
                {call.kind === 'publishService' || call.kind === 'updateService' ? (
                    <>
                        <GammaFact label="Public service URL">{call.url}</GammaFact>
                        <GammaFact label="Published spender">
                            <GammaAddress address={call.spender} full />
                        </GammaFact>
                    </>
                ) : (
                    call.kind === 'removeService' && (
                        <GammaFact label="Published spender">
                            <GammaAddress address={call.spender} full />
                        </GammaFact>
                    )
                )}
            </dl>
            <div className="text-muted-foreground grid gap-2 text-sm">
                {details.kind === 'mint' && (
                    <>
                        <p>Minting is irreversible. You cannot redeem Gamma for TAO or alpha.</p>
                        {details.deposit && (
                            <p>A top-up keeps the deposit terms and adds no spending allowance.</p>
                        )}
                        {details.existingCapUnguarded && (
                            <p>
                                The chain cannot require an existing cap to stay uncapped while this
                                Mint is pending.
                            </p>
                        )}
                    </>
                )}
                {details.kind === 'move' && (
                    <>
                        {!details.destination &&
                            details.destinationTerms.dailySpendCap !== null && (
                                <p>A new destination starts with the full allowance for its cap.</p>
                            )}
                        {details.estimatedOriginCloses && (
                            <p>
                                The source deposit is expected to close if its full balance moves.
                            </p>
                        )}
                        <p>
                            The amount moved and the destination’s terms depend on the chain state
                            at execution.
                        </p>
                    </>
                )}
                {intent.kind === 'setCap' && (
                    <p>
                        {intent.cap.kind === 'paused'
                            ? 'Spending pauses once the zero cap is finalized.'
                            : intent.cap.kind === 'uncapped'
                              ? 'The spender can use the full deposit balance once the change is finalized.'
                              : 'A finite cap refills over 7,200 blocks. When you resume from paused, the allowance starts at zero.'}
                    </p>
                )}
                {intent.kind === 'setSpender' && (
                    <p>
                        After finalization, the new spender can deduct Gamma up to the deposit’s
                        available allowance.
                    </p>
                )}
                {intent.kind === 'close' && (
                    <p>
                        Closing releases the empty deposit’s hotkey slot. It returns no TAO or
                        alpha.
                    </p>
                )}
                {intent.kind === 'spend' && (
                    <p>
                        Spending burns Gamma. The reference helps you find this spend. Reusing it
                        can spend again.
                    </p>
                )}
                {intent.kind === 'updateService' && (
                    <p>
                        Updating the listing leaves existing deposits and their spenders unchanged.
                    </p>
                )}
                {intent.kind === 'removeService' && (
                    <p>
                        This removes the public listing. Existing deposits keep their spenders and
                        caps.
                    </p>
                )}
            </div>
            <section
                className="grid gap-2 rounded-md border p-3"
                aria-label="Fees and reservations"
            >
                <h3 className="text-sm font-medium">Fees and reservations</h3>
                <ul className="divide-y">
                    {fees.map(row => (
                        <li
                            key={row.stage}
                            className="grid gap-1 py-2 text-xs sm:grid-cols-[1fr_auto]"
                        >
                            <div>
                                <p className="font-medium">{FEE_STAGES[row.stage]}</p>
                                <div className="text-muted-foreground flex flex-wrap items-center gap-x-1">
                                    <span>Payer</span>
                                    {row.userFunded ? (
                                        <GammaAddress address={row.payer} full />
                                    ) : (
                                        row.payer
                                    )}
                                </div>
                            </div>
                            <p className="font-mono">
                                {FEE_TYPES[row.estimate]} ·{' '}
                                {gammaQuantity(row.amountRao, row.currency)}
                            </p>
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
}
