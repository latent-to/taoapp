/**
 * Savant URL routing utilities
 * Centralizes all URL parsing/generation for future extensibility
 */

import { MCPMessage } from '@/lib/mcp-types';

export interface SavantRouteParams {
    conversationId?: string;
    autoSubmitQuery?: string;
    mode?: 'new' | 'continue' | 'view';
}

export interface ConversationState {
    id?: string;
    messages: MCPMessage[];
    userId: string;
    createdAt: Date;
    updatedAt: Date;
    metadata?: Record<string, any>;
}

/**
 * Parse Savant route parameters from URL
 * Handles both current and future URL schemes
 */
export function parseSavantRoute(
    pathname: string,
    searchParams: URLSearchParams
): SavantRouteParams {
    // Future: /savant/c/[id]
    const conversationMatch = pathname.match(/\/savant\/c\/([^\/]+)/);

    return {
        conversationId: conversationMatch?.[1],
        autoSubmitQuery: searchParams.get('q') || undefined,
        mode: conversationMatch ? 'view' : 'new',
    };
}

/**
 * Generate Savant URL
 * Future-proof URL generation
 */
export function generateSavantUrl(params: { conversationId?: string; query?: string }): string {
    if (params.conversationId) {
        // Future session-based URL
        const base = `/savant/c/${params.conversationId}`;
        return params.query ? `${base}?q=${encodeURIComponent(params.query)}` : base;
    }

    // Current ephemeral query
    return params.query ? `/savant?q=${encodeURIComponent(params.query)}` : '/savant';
}

/**
 * Generate shareable session URL (for future)
 * This will eventually create a backend session
 */
export async function createShareableSession(
    messages: MCPMessage[],
    userId: string
): Promise<{ url: string; sessionId: string } | null> {
    // TODO: Implement backend persistence
    // For now, return null to indicate feature not ready
    return null;

    /* Future implementation:
  const response = await fetch('/api/savant/sessions', {
    method: 'POST',
    body: JSON.stringify({ messages, userId, visibility: 'public' })
  });
  const { sessionId } = await response.json();
  return {
    sessionId,
    url: generateSavantUrl({ conversationId: sessionId })
  };
  */
}
