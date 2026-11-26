import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SAVANT_ENABLED } from '@/lib/constants';
import { fetchSharedSessionMessages } from '@/lib/tao-api-service';
import { pageMetadata } from '@/lib/site-metadata';
import { SharedConversationClient } from './shared-conversation-client';

interface PageProps {
    params: Promise<{ sessionId: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    if (!SAVANT_ENABLED) notFound();
    const { sessionId } = await params;
    const { messages } = await fetchSharedSessionMessages({ share_id: sessionId });

    const firstUserMsg = messages.find(m => m.role === 'user');
    const prompt = firstUserMsg?.content || '';

    // Description: show the prompt (110-160 chars optimal)
    const truncatedPrompt = prompt.length > 140 ? `${prompt.slice(0, 137)}...` : prompt;
    const description =
        truncatedPrompt || 'Explore this Bittensor conversation powered by Savant on TAOApp';

    // The route's opengraph-image.tsx supplies the social image.
    return pageMetadata({
        title: 'Savant Conversation',
        description,
        path: `/savant/share/${encodeURIComponent(sessionId)}`,
    });
}

export default async function SharedConversationPage({ params }: PageProps) {
    if (!SAVANT_ENABLED) notFound();
    const { sessionId } = await params;
    const { messages, error } = await fetchSharedSessionMessages({ share_id: sessionId });
    return <SharedConversationClient messages={messages} error={error} />;
}
