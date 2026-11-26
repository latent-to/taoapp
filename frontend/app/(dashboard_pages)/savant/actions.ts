'use server';

/**
 * MCP Assistant Actions
 * Server actions for MCP chat functionality using the new MCP service
 */

import {
    sendChatMessage,
    clearMCPConversation,
    validateMCPConnection,
    getMCPServerInfo,
} from '@/lib/mcp-service';
import { SessionMemoryAPI } from '@/lib/mcp-types';
import type {
    MCPSession,
    MCPMessageAPI,
    MCPSessionCreateResponse,
    MCPMessageCreateResponse,
    MCPSessionsResponse,
    MCPMessagesResponse,
} from '@/types';
import { fetchFromApiAuthed, fetchFromApiWithMethodAuthed, postToApiAuthed } from '@/lib/api-utils';

// Define the ActionResponse type for backward compatibility
export interface ActionResponse<T = any> {
    success: boolean;
    data?: T;
    error?: string;
}

// Validation helpers for safe path interpolation
const SESSION_ID_RE = /^[a-f0-9]{32}$/;
function assertValidSessionId(value: string): void {
    if (typeof value !== 'string' || !SESSION_ID_RE.test(value)) {
        throw new Error('Invalid session_id format');
    }
}

/**
 * Server action to send a message to the MCP assistant
 * Session memory handles conversation context via session_id
 *
 * @param {string} userId - The user ID (wallet address or anonymous ID)
 * @param {string} message - The message content
 * @returns {Promise<ActionResponse<{response: string, metadata?: any}>>} - Response with assistant message
 */
export async function sendMessageAction(
    userId: string,
    message: string
): Promise<ActionResponse<{ response: string; metadata?: any }>> {
    if (!userId || !message) {
        return {
            success: false,
            error: 'Missing required parameters: userId and message',
        };
    }

    try {
        // Validate MCP connection first
        const isConnected = await validateMCPConnection();
        if (!isConnected) {
            return {
                success: false,
                error: 'MCP server is not available. Please try again later.',
            };
        }

        // Send message to MCP service (session memory handles context)
        const result = await sendChatMessage(userId, message);

        if (!result.success || !result.data) {
            return {
                success: false,
                error: result.error?.message || 'Failed to get response from assistant',
            };
        }

        return {
            success: true,
            data: {
                response: result.data.content,
                metadata: result.data.metadata,
            },
        };
    } catch (error) {
        console.error('[Assistant Actions] Error sending message:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'An unknown error occurred',
        };
    }
}

/**
 * Server action to clear a conversation history
 *
 * @param {string} userId - The user ID
 * @returns {Promise<ActionResponse<{message: string}>>} - Success response
 */
export async function clearConversationAction(
    userId: string
): Promise<ActionResponse<{ message: string }>> {
    if (!userId) {
        return {
            success: false,
            error: 'Missing required parameter: userId',
        };
    }

    try {
        const result = await clearMCPConversation(userId);

        if (!result.success) {
            return {
                success: false,
                error: result.error?.message || 'Failed to clear conversation',
            };
        }

        return {
            success: true,
            data: {
                message: result.data?.message || 'Conversation cleared successfully',
            },
        };
    } catch (error) {
        console.error('[Assistant Actions] Error clearing conversation:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'An unknown error occurred',
        };
    }
}

/**
 * Server action to check MCP server health
 *
 * @returns {Promise<ActionResponse<{status: string, details?: any}>>} - Health status
 */
export async function checkMCPHealthAction(): Promise<
    ActionResponse<{ status: string; details?: any }>
> {
    try {
        const result = await getMCPServerInfo();

        if (!result.success) {
            return {
                success: false,
                error: result.error?.message || 'Failed to check MCP server health',
            };
        }

        return {
            success: true,
            data: {
                status: result.data?.health.status || 'unknown',
                details: result.data,
            },
        };
    } catch (error) {
        console.error('[Assistant Actions] Error checking MCP health:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'An unknown error occurred',
        };
    }
}

// ----------------
// MCP SESSION ACTIONS (server-side, uses HttpOnly cookie -> Bearer)
// ----------------

export async function listSessionsAction(): Promise<
    ActionResponse<{ sessions: MCPSession[]; total_count: number }>
> {
    try {
        const data = await fetchFromApiAuthed<MCPSessionsResponse>('/api/beta/mcp/sessions');
        return { success: true, data };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to list sessions',
        };
    }
}

export async function getMessagesAction(params: {
    session_id: string;
    limit?: number;
}): Promise<ActionResponse<MCPMessagesResponse>> {
    try {
        assertValidSessionId(params.session_id);
        const sid = encodeURIComponent(params.session_id);
        const data = await fetchFromApiAuthed<MCPMessagesResponse>(
            `/api/beta/mcp/sessions/${sid}/messages`,
            { limit: params.limit }
        );
        return { success: true, data };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to get messages',
        };
    }
}

export async function createSessionAction(params: {
    wallet_address: string;
    user_query: string;
    session_memory?: SessionMemoryAPI;
}): Promise<ActionResponse<MCPSessionCreateResponse>> {
    try {
        const data = await postToApiAuthed<MCPSessionCreateResponse>(
            '/api/beta/mcp/sessions/create',
            {
                wallet_address: params.wallet_address,
                user_query: params.user_query,
                session_memory: params.session_memory,
            }
        );
        return { success: true, data };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to create session',
        };
    }
}

export async function addMessageAction(params: {
    session_id: string;
    wallet_address: string;
    content: string;
    role: 'user' | 'assistant';
    model_used?: string;
    tools_used?: string[];
    params_used?: object[];
}): Promise<ActionResponse<MCPMessageCreateResponse>> {
    try {
        assertValidSessionId(params.session_id);
        const sid = encodeURIComponent(params.session_id);
        const data = await postToApiAuthed<MCPMessageCreateResponse>(
            `/api/beta/mcp/sessions/${sid}/message`,
            {
                wallet_address: params.wallet_address,
                content: params.content,
                role: params.role,
                model_used: params.model_used || '',
                tools_used: params.tools_used || [],
                params_used: params.params_used || [],
            }
        );
        return { success: true, data };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to add message',
        };
    }
}

export async function deleteSessionAction(params: {
    session_id: string;
}): Promise<ActionResponse<{ success: boolean; message: string }>> {
    try {
        assertValidSessionId(params.session_id);
        const sid = encodeURIComponent(params.session_id);
        const data = await fetchFromApiWithMethodAuthed<{ success: boolean; message: string }>(
            `/api/beta/mcp/sessions/${sid}`,
            {
                method: 'DELETE',
            }
        );
        return { success: true, data };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to delete session',
        };
    }
}

export async function createShareLinkAction(params: {
    session_id: string;
}): Promise<ActionResponse<{ share_id: string; share_url: string }>> {
    try {
        assertValidSessionId(params.session_id);
        const sid = encodeURIComponent(params.session_id);
        const data = await fetchFromApiWithMethodAuthed<{ share_id: string; share_url: string }>(
            `/api/beta/mcp/sessions/${sid}/share`,
            { method: 'POST' }
        );
        return { success: true, data };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to create share link',
        };
    }
}
