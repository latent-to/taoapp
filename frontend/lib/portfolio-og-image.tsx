import { ImageResponse } from 'next/og';
import { AVAILABLE_TAO_LABEL } from './constants';
import { AddressIcon, readOgLogo } from './og-shared';
import {
    formatPreviewValue,
    shortenColdkey,
    type PortfolioPreview,
    type PortfolioStats,
} from './portfolio-preview';

// Link previews are often shown a few hundred pixels wide (iMessage, Slack's small card),
// so the card carries few figures in large type: two tiles and the three largest holdings.
const MUTED = '#9baac4';
const FAINT = '#87909f';

function Tile({
    label,
    value,
    detail,
    accent,
}: {
    label: string;
    value: string;
    detail?: string;
    accent: string;
}) {
    return (
        <div
            style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                minWidth: 0,
                gap: 8,
                padding: '16px 28px',
                background: '#141825',
                border: `2px solid ${accent}`,
                borderRadius: 18,
            }}
        >
            <span style={{ fontSize: 24, color: MUTED }}>{label.toUpperCase()}</span>
            <span
                style={{
                    fontSize: value.length > 10 ? 52 : 64,
                    fontWeight: 700,
                    lineHeight: 1.1,
                    whiteSpace: 'nowrap',
                }}
            >
                {value}
            </span>
            {detail && <span style={{ fontSize: 28, color: FAINT }}>{detail}</span>}
        </div>
    );
}

function Stats({ stats }: { stats: PortfolioStats }) {
    const usd = (tao: number) =>
        stats.price === undefined
            ? `${formatPreviewValue(tao)} TAO`
            : formatPreviewValue(tao * stats.price, { prefix: '$' });
    const tao = (value: number) =>
        stats.price === undefined ? undefined : `${formatPreviewValue(value)} TAO`;
    // One column, not a fragment: Satori lays a fragment's children out as a row.
    return (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 20, marginTop: 20 }}>
                <Tile
                    label="Total value"
                    value={usd(stats.totalTao)}
                    detail={tao(stats.totalTao)}
                    accent="#6b63d9"
                />
                <Tile
                    label={AVAILABLE_TAO_LABEL}
                    value={usd(stats.freeTao)}
                    detail={tao(stats.freeTao)}
                    accent="#a67c2a"
                />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', marginTop: 20, gap: 8 }}>
                <div
                    style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 24,
                        color: '#b6ccff',
                    }}
                >
                    <span>{stats.positions === 0 ? 'HOLDINGS' : 'TOP HOLDINGS'}</span>
                    <span>
                        {`${stats.positions} ${stats.positions === 1 ? 'POSITION' : 'POSITIONS'} · ${stats.subnets} ${stats.subnets === 1 ? 'SUBNET' : 'SUBNETS'}`}
                    </span>
                </div>
                {stats.positions === 0 && (
                    <span style={{ fontSize: 30, color: MUTED }}>
                        {stats.freeTao > 0
                            ? 'No stake positions: the whole balance is unstaked TAO'
                            : 'No stake or balance indexed for this wallet'}
                    </span>
                )}
                {stats.holdings.map(holding => (
                    <div
                        key={holding.netuid}
                        style={{ display: 'flex', alignItems: 'center', gap: 20, height: 46 }}
                    >
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'baseline',
                                gap: 12,
                                width: 440,
                                overflow: 'hidden',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            <span style={{ fontSize: 34, fontWeight: 700 }}>
                                {holding.name.length > 18
                                    ? `${holding.name.slice(0, 15)}...`
                                    : holding.name}
                            </span>
                            <span style={{ fontSize: 22, color: MUTED }}>SN{holding.netuid}</span>
                        </div>
                        <div
                            style={{
                                display: 'flex',
                                flex: 1,
                                height: 16,
                                background: '#1f2537',
                                borderRadius: 8,
                                overflow: 'hidden',
                            }}
                        >
                            <div
                                style={{
                                    width: `${Math.max(1, Math.round(holding.share * 100))}%`,
                                    height: '100%',
                                    background: 'linear-gradient(90deg, #8884d8, #b6ccff)',
                                    borderRadius: 8,
                                }}
                            />
                        </div>
                        <span
                            style={{
                                display: 'flex',
                                justifyContent: 'flex-end',
                                width: 300,
                                fontSize: 30,
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {`${formatPreviewValue(holding.taoValue)} TAO · ${(holding.share * 100).toFixed(holding.share < 0.1 ? 1 : 0)}%`}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}

export async function renderPortfolioImage(preview: PortfolioPreview) {
    const logoSrc = await readOgLogo();
    const { coldkey, name, stats } = preview;
    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                padding: '28px 56px 32px',
                background: 'linear-gradient(125deg, #141825 0%, #0c101c 65%)',
                borderTop: '6px solid #8884d8',
                color: '#eef3ff',
                fontFamily: 'sans-serif',
            }}
        >
            <div
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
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
                <span style={{ fontSize: 26, color: MUTED }}>Wallet portfolio</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 22, marginTop: 18 }}>
                <AddressIcon address={coldkey} size={name ? 72 : 60} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                    {name && (
                        <span style={{ fontSize: 46, fontWeight: 700, lineHeight: 1.1 }}>
                            {name.length > 30 ? `${name.slice(0, 27)}...` : name}
                        </span>
                    )}
                    <span
                        style={{
                            fontSize: name ? 28 : 44,
                            fontWeight: name ? 400 : 700,
                            color: name ? MUTED : '#eef3ff',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {shortenColdkey(coldkey)}
                    </span>
                </div>
            </div>
            {stats ? (
                <Stats stats={stats} />
            ) : (
                <div
                    style={{
                        display: 'flex',
                        marginTop: 32,
                        padding: '28px 32px',
                        fontSize: 34,
                        lineHeight: 1.3,
                        color: MUTED,
                        background: '#141825',
                        border: '1px solid #30394d',
                        borderRadius: 18,
                    }}
                >
                    Portfolio data unavailable. Open the link for the latest positions.
                </div>
            )}
        </div>,
        {
            width: 1200,
            height: 630,
            // ImageResponse marks its output immutable for a year by default, which suits a
            // build-hashed metadata route but not this stable URL of live figures: let link
            // unfurlers and CDNs keep it only as long as the preview itself is kept.
            headers: { 'Cache-Control': 'public, max-age=300' },
        }
    );
}
