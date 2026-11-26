import { ImageResponse } from 'next/og';
import type { ExtrinsicPreview } from './extrinsic-preview';
import { extrinsicErrorLabel } from './extrinsic-errors';
import { formatExtrinsicAddress, formatExtrinsicHotkey } from './extrinsic-movements';
import { AddressIcon, readOgLogo } from './og-shared';

function Usd({ value }: { value?: string }) {
    return value ? (
        <span style={{ color: '#87909f', fontSize: 16, fontWeight: 400 }}>{value}</span>
    ) : null;
}

function PriceDetails({
    limit,
    execution,
    usd,
}: {
    limit?: string;
    execution?: string;
    usd?: string;
}) {
    if (!limit && !execution) return null;
    return (
        <div style={{ display: 'flex', gap: 64 }}>
            {limit && (
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        flex: 1,
                        minWidth: 0,
                        gap: 6,
                    }}
                >
                    <span style={{ fontSize: 15, color: '#9baac4' }}>PRICE LIMIT</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <span style={{ fontSize: 22 }}>{limit.replace('≈', '~')}</span>
                        <Usd value={usd} />
                    </div>
                </div>
            )}
            {execution && (
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        flex: 1,
                        minWidth: 0,
                        gap: 6,
                    }}
                >
                    <span style={{ fontSize: 15, color: '#9baac4' }}>EXECUTION PRICE</span>
                    <span style={{ fontSize: 22 }}>{execution.replace('≈', '~')}</span>
                </div>
            )}
        </div>
    );
}

export async function renderExtrinsicImage(preview: ExtrinsicPreview) {
    const logoSrc = await readOgLogo();
    const parameters = preview.error && preview.parameters?.length ? preview.parameters : undefined;
    const errorLabel = preview.error ? extrinsicErrorLabel(preview.error) : '';
    const movement = parameters ? undefined : preview.movements?.[0];
    const compactError = !!movement || !!parameters;
    const hasUsd =
        !!preview.priceLimitUsd ||
        !!parameters?.some(p => p.usd) ||
        !!preview.movements?.some(m => m.amountUsd || m.fromUsd || m.toUsd);
    const accounts = [
        ...(movement?.destination
            ? [
                  {
                      label: movement.destinationLabel || 'Destination',
                      address: movement.destination,
                      value: formatExtrinsicAddress(movement.destination, movement.destinationName),
                  },
              ]
            : []),
        ...(movement?.hotkeys || []).map(hotkey => ({
            label: hotkey.label,
            address: hotkey.address,
            value: formatExtrinsicHotkey(hotkey),
        })),
    ];
    const additional = Math.max(0, (preview.movements?.length || 0) - 1);
    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                padding: '28px 56px',
                background: 'linear-gradient(125deg, #141825 0%, #0c101c 65%)',
                borderTop: '5px solid #8884d8',
                color: '#eef3ff',
                fontFamily: 'sans-serif',
            }}
        >
            <div
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 16,
                }}
            >
                {logoSrc ? (
                    // ImageResponse renders the embedded SVG directly; next/image is for browser pages.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={logoSrc} width={190} height={48} alt="TAO.app" />
                ) : (
                    <span style={{ fontSize: 36, fontWeight: 700, lineHeight: '48px' }}>
                        TAO.app
                    </span>
                )}
                {preview.timestamp && (
                    <div
                        style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'flex-end',
                            gap: 5,
                        }}
                    >
                        <span style={{ fontSize: 18, color: '#9baac4' }}>{preview.timestamp}</span>
                        {hasUsd && (
                            <span style={{ fontSize: 12, color: '#87909f' }}>
                                USD estimates at transaction time
                            </span>
                        )}
                    </div>
                )}
            </div>
            <div
                style={{
                    display: 'flex',
                    fontSize: 34,
                    fontWeight: 700,
                    lineHeight: 1.2,
                    height: 44,
                    flexShrink: 0,
                    overflow: 'hidden',
                }}
            >
                {(preview.call || preview.title).length > 52
                    ? `${(preview.call || preview.title).slice(0, 49)}...`
                    : preview.call || preview.title}
            </div>
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 24,
                    marginTop: 10,
                    fontSize: 22,
                }}
            >
                <span>
                    {preview.block
                        ? `Extrinsic ${preview.block}`
                        : 'Transaction details unavailable'}
                </span>
                {preview.status && (
                    <span style={{ color: preview.status === 'Success' ? '#4ade80' : '#f87171' }}>
                        {preview.status}
                    </span>
                )}
            </div>
            {preview.error && (
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        flexShrink: 0,
                        marginTop: 12,
                        padding: compactError ? '10px 20px' : '22px 26px',
                        gap: compactError ? 4 : 10,
                        background: '#2b1b29',
                        border: '1px solid #754052',
                        borderRadius: 12,
                    }}
                >
                    <span style={{ color: '#fda4af', fontSize: compactError ? 20 : 28 }}>
                        {preview.error.source === 'ExtrinsicFailed' ? 'Error: ' : 'Batch error: '}
                        {errorLabel.length > 64 ? `${errorLabel.slice(0, 61)}...` : errorLabel}
                    </span>
                    {preview.error.description && (
                        <span style={{ color: '#eed5df', fontSize: compactError ? 16 : 21 }}>
                            {preview.error.description.length > (compactError ? 110 : 210)
                                ? `${preview.error.description.slice(0, compactError ? 107 : 207)}...`
                                : preview.error.description}
                        </span>
                    )}
                </div>
            )}
            {parameters && (
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 14,
                        marginTop: 10,
                        padding: '14px 26px',
                        background: '#141825',
                        border: '1px solid #30394d',
                        borderRadius: 16,
                    }}
                >
                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            color: '#b6ccff',
                            fontSize: 16,
                        }}
                    >
                        <span>CALL PARAMETERS · REQUESTED</span>
                        {parameters.length > 6 && (
                            <span>+{parameters.length - 6} MORE PARAMETERS</span>
                        )}
                    </div>
                    {[0, 2, 4]
                        .filter(start => start < parameters.length)
                        .map(start => (
                            <div key={start} style={{ display: 'flex', gap: 64 }}>
                                {parameters.slice(start, start + 2).map((parameter, index) => (
                                    <div
                                        key={index}
                                        style={{
                                            display: 'flex',
                                            flexDirection: 'column',
                                            flex: 1,
                                            minWidth: 0,
                                            gap: 6,
                                        }}
                                    >
                                        <span style={{ color: '#9baac4', fontSize: 14 }}>
                                            {parameter.label.toUpperCase()}
                                        </span>
                                        <div
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 12,
                                            }}
                                        >
                                            {parameter.address && (
                                                <AddressIcon
                                                    address={parameter.address}
                                                    size={22}
                                                />
                                            )}
                                            <span style={{ fontSize: 18 }}>
                                                {parameter.value.length > 45
                                                    ? `${parameter.value.slice(0, 42)}...`
                                                    : parameter.value}
                                            </span>
                                            <Usd value={parameter.usd} />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ))}
                </div>
            )}
            {movement && (
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        marginTop: preview.error ? 10 : 18,
                        padding: preview.error ? '10px 26px' : '18px 26px',
                        background: '#141825',
                        border: '1px solid #30394d',
                        borderRadius: 16,
                        gap: preview.error ? 6 : 10,
                    }}
                >
                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 18,
                            color: '#b6ccff',
                        }}
                    >
                        <span>{movement.label.toUpperCase()}</span>
                        {/* The count of further movements shares this line so that a tall box
                            (wrapped amounts, three named accounts) cannot push it into the footer. */}
                        <span>
                            {[
                                movement.route?.replace('→', 'to'),
                                additional > 0
                                    ? `+${additional} MORE ${additional === 1 ? 'MOVEMENT' : 'MOVEMENTS'}`
                                    : undefined,
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </span>
                    </div>
                    {movement.amount ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                            <span
                                style={{
                                    fontSize:
                                        preview.error || movement.amount.length > 36 ? 30 : 40,
                                    fontWeight: 700,
                                }}
                            >
                                {movement.amount.replace('≈', '~')}
                            </span>
                            <Usd value={movement.amountUsd} />
                        </div>
                    ) : (
                        <div
                            style={{
                                display: 'flex',
                                position: 'relative',
                                alignItems: 'center',
                                gap: 64,
                            }}
                        >
                            <div
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    flex: 1,
                                    minWidth: 0,
                                    gap: 8,
                                }}
                            >
                                <span style={{ color: '#9baac4', fontSize: 16 }}>FROM</span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                    <span
                                        style={{
                                            fontSize: (movement.from?.length || 0) > 24 ? 24 : 30,
                                            fontWeight: 700,
                                        }}
                                    >
                                        {movement.from?.replace('≈', '~') || 'Amount unavailable'}
                                    </span>
                                    <Usd value={movement.fromUsd} />
                                </div>
                            </div>
                            <svg
                                width="32"
                                height="32"
                                viewBox="0 0 32 32"
                                style={{
                                    position: 'absolute',
                                    left: '50%',
                                    marginLeft: -16,
                                    top: 36,
                                }}
                            >
                                <path
                                    d="M4 16h24M19 7l9 9-9 9"
                                    fill="none"
                                    stroke="#b6ccff"
                                    strokeWidth="2"
                                />
                            </svg>
                            <div
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    flex: 1,
                                    minWidth: 0,
                                    gap: 8,
                                }}
                            >
                                <span style={{ color: '#9baac4', fontSize: 16 }}>TO</span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                    <span
                                        style={{
                                            fontSize: (movement.to?.length || 0) > 24 ? 24 : 30,
                                            fontWeight: 700,
                                        }}
                                    >
                                        {movement.to?.replace('≈', '~') || 'Amount unavailable'}
                                    </span>
                                    <Usd value={movement.toUsd} />
                                </div>
                            </div>
                        </div>
                    )}
                    <PriceDetails
                        limit={preview.priceLimit}
                        execution={movement.executionPrice}
                        usd={preview.priceLimitUsd}
                    />
                    {accounts.length > 0 && (
                        <div style={{ display: 'flex', gap: 64 }}>
                            {accounts.map((account, index) => (
                                <div
                                    key={index}
                                    style={{
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: 6,
                                        flex: 1,
                                        minWidth: 0,
                                    }}
                                >
                                    <span style={{ color: '#9baac4', fontSize: 16 }}>
                                        {account.label.toUpperCase()}
                                    </span>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                        <AddressIcon
                                            address={account.address}
                                            size={accounts.length > 1 ? 22 : 24}
                                        />
                                        <span
                                            style={{
                                                fontSize: accounts.length > 1 ? 18 : 20,
                                            }}
                                        >
                                            {account.value}
                                        </span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
            {!movement && !parameters && preview.priceLimit && (
                <div style={{ display: 'flex', flexDirection: 'column', marginTop: 24 }}>
                    <PriceDetails limit={preview.priceLimit} usd={preview.priceLimitUsd} />
                </div>
            )}
            <div
                style={{
                    display: 'flex',
                    flexDirection: 'column',
                    marginTop: 'auto',
                    borderTop: '1px solid #30394d',
                    paddingTop: 14,
                    gap: 10,
                }}
            >
                {preview.signer && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                        <span style={{ color: '#9baac4', fontSize: 16 }}>SIGNER</span>
                        <AddressIcon address={preview.signer} size={24} />
                        <span style={{ fontSize: 19 }}>
                            {formatExtrinsicAddress(preview.signer, preview.signerName)}
                        </span>
                    </div>
                )}
                {preview.hash && (
                    <span style={{ color: '#9baac4', fontSize: 16 }}>
                        {preview.hash.slice(0, 66)}
                    </span>
                )}
                {!preview.signer && (
                    <span style={{ color: '#9baac4', fontSize: 24 }}>
                        Explore transactions on the Bittensor network
                    </span>
                )}
            </div>
        </div>,
        { width: 1200, height: 630 }
    );
}
