import { ImageResponse } from 'next/og';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { notFound } from 'next/navigation';
import { fetchShareInfo } from '@/lib/tao-api-service';
import { SAVANT_ENABLED } from '@/lib/constants';

export const alt = 'Savant Conversation | TAOApp Savant';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

async function getBaseImageDataUrl(): Promise<string> {
    try {
        const imagePath = join(process.cwd(), 'public', 'og', 'savant-share-base.jpg');
        const imageBuffer = await readFile(imagePath);
        const base64 = imageBuffer.toString('base64');
        return `data:image/jpeg;base64,${base64}`;
    } catch {
        return '';
    }
}

export default async function Image({ params }: { params: Promise<{ sessionId: string }> }) {
    if (!SAVANT_ENABLED) notFound();
    const { sessionId } = await params;
    const [{ data }, baseImageUrl] = await Promise.all([
        fetchShareInfo({ share_id: sessionId }),
        getBaseImageDataUrl(),
    ]);

    const sessionTitle = data?.session_title || 'Shared Conversation';
    const messageCount = data?.message_count || 0;
    const displayTitle =
        sessionTitle.length > 70 ? `${sessionTitle.slice(0, 67)}...` : sessionTitle;

    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'flex-start',
                padding: '60px 72px',
                backgroundColor: '#0a0a0f',
                fontFamily: 'monospace',
                position: 'relative',
            }}
        >
            {/* Background image */}
            {baseImageUrl && (
                <img
                    src={baseImageUrl}
                    alt=""
                    width={1200}
                    height={630}
                    style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: 1200,
                        height: 630,
                    }}
                />
            )}
            {/* Content */}
            <div
                style={{
                    display: 'flex',
                    flexDirection: 'column',
                    maxWidth: '50%',
                    gap: 16,
                    position: 'relative',
                    zIndex: 1,
                }}
            >
                {/* Label */}
                <span
                    style={{
                        fontSize: 14,
                        color: '#22d3ee',
                        textTransform: 'uppercase',
                        letterSpacing: '0.2em',
                        fontWeight: 600,
                    }}
                >
                    SHARED CONVERSATION
                </span>

                {/* Title */}
                <span
                    style={{
                        fontSize: 36,
                        fontWeight: 600,
                        color: '#ffffff',
                        lineHeight: 1.3,
                        textTransform: 'uppercase',
                        letterSpacing: '0.02em',
                    }}
                >
                    {displayTitle.toUpperCase()}
                </span>

                {/* Message count */}
                {messageCount > 0 && (
                    <span
                        style={{
                            fontSize: 14,
                            color: 'rgba(255, 255, 255, 0.5)',
                            textTransform: 'uppercase',
                            letterSpacing: '0.15em',
                            marginTop: 8,
                        }}
                    >
                        {messageCount} {messageCount === 1 ? 'MESSAGE' : 'MESSAGES'}
                    </span>
                )}
            </div>
        </div>,
        { ...size }
    );
}
