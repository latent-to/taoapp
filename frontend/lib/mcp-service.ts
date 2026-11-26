'use server';

/**
 * MCP (Model Context Protocol) Service
 *
 * This file provides a complete API service for MCP chat functionality:
 * 1. Low-level MCP API endpoint functions
 * 2. Higher-level chat and conversation management
 * 3. Tool discovery and health checking
 *
 * The file is structured in layers:
 * - Private utility functions (non-exported)
 * - Base MCP API endpoint functions (exported)
 * - High-level service functions (exported)
 */

import {
    MCPChatRequest,
    MCPChatResponse,
    MCPToolsResponse,
    MCPHealthResponse,
    MCPApiResponse,
    MCPMessage,
} from './mcp-types';
import { fetchFromApi, API_ENV } from './api-utils';
import { generateMessageId } from './mcp-utils';

// ----------------
// CONFIGURATION
// ----------------

const MCP_SERVER_URL = API_ENV.MCP_SERVER_URL;

// ----------------
// UTILITY FUNCTIONS
// ----------------

/**
 * Builds MCP server URL with endpoint
 *
 * @private
 * @param {string} endpoint - The MCP endpoint
 * @returns {string} - Complete URL
 */
function buildMCPUrl(endpoint: string): string {
    return `${MCP_SERVER_URL}${endpoint}`;
}

/**
 * Handles MCP API errors with proper formatting
 *
 * @private
 * @param {Error} error - The error to handle
 * @param {string} operation - The operation that failed
 * @returns {MCPApiResponse} - Formatted error response
 */
function handleMCPError(error: unknown, operation: string): MCPApiResponse {
    console.error(`[MCP Service] Error in ${operation}:`, error);

    return {
        success: false,
        error: {
            code: 'MCP_ERROR',
            message: error instanceof Error ? error.message : `Unknown error in ${operation}`,
            details: { operation },
        },
    };
}

// ----------------
// BASE MCP API FUNCTIONS
// ----------------

/**
 * Sends a chat message to the MCP server
 *
 * @param {MCPChatRequest} request - The chat request
 * @returns {Promise<MCPApiResponse<MCPChatResponse>>} - Promise resolving to chat response
 */
export async function sendMCPMessage(
    request: MCPChatRequest
): Promise<MCPApiResponse<MCPChatResponse>> {
    try {
        const response = await fetch(buildMCPUrl('/api/query'), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(request),
            cache: 'no-store',
        });

        if (!response.ok) {
            throw new Error(`MCP server error: ${response.status} ${response.statusText}`);
        }

        const data = await response.json();

        return {
            success: true,
            data: {
                response: data.response || 'No response received',
                conversation_id: request.user_id || 'default',
                tools_used: data.tools_used || [],
                params_used: data.params_used || [],
                model_used: data.model_used || 'unknown',
                transaction_data: data.transaction_data || null,
                session_memory: data.session_memory || null,
            },
        };
    } catch (error) {
        return handleMCPError(error, 'sendMCPMessage');
    }
}

/**
 * Streams a chat response from the MCP server
 *
 * @param {MCPChatRequest} request - The chat request with streaming enabled
 * @returns {Promise<MCPApiResponse<ReadableStream>>} - Promise resolving to stream
 */
export async function streamMCPMessage(
    request: MCPChatRequest
): Promise<MCPApiResponse<ReadableStream>> {
    try {
        const response = await fetch(buildMCPUrl('/api/query/stream'), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(request),
            cache: 'no-store',
        });

        if (!response.ok) {
            throw new Error(`MCP server error: ${response.status} ${response.statusText}`);
        }

        if (!response.body) {
            throw new Error('No response body received from MCP server');
        }

        return {
            success: true,
            data: response.body,
        };
    } catch (error) {
        return handleMCPError(error, 'streamMCPMessage');
    }
}

/**
 * Fetches available MCP tools
 *
 * @returns {Promise<MCPApiResponse<MCPToolsResponse>>} - Promise resolving to tools list
 */
export async function fetchMCPTools(): Promise<MCPApiResponse<MCPToolsResponse>> {
    try {
        const data = await fetchFromApi<MCPToolsResponse>(buildMCPUrl('/api/tools'));

        return {
            success: true,
            data,
        };
    } catch (error) {
        return handleMCPError(error, 'fetchMCPTools');
    }
}

/**
 * Checks MCP server health
 *
 * @returns {Promise<MCPApiResponse<MCPHealthResponse>>} - Promise resolving to health status
 */
export async function checkMCPHealth(): Promise<MCPApiResponse<MCPHealthResponse>> {
    try {
        const data = await fetchFromApi<MCPHealthResponse>(buildMCPUrl('/health'));

        return {
            success: true,
            data,
        };
    } catch (error) {
        return handleMCPError(error, 'checkMCPHealth');
    }
}

/**
 * Clears a conversation (client-side only for now)
 *
 * @param {string} userId - The user ID
 * @returns {Promise<MCPApiResponse<{message: string}>>} - Promise resolving to success message
 */
export async function clearMCPConversation(
    userId: string
): Promise<MCPApiResponse<{ message: string }>> {
    // For now, just return success since the server doesn't store conversation state
    return {
        success: true,
        data: {
            message: 'Conversation cleared successfully',
        },
    };
}

// ----------------
// HIGH-LEVEL SERVICE FUNCTIONS
// ----------------

/**
 * Sends a chat message and returns a formatted response
 * Session memory handles conversation context via session_id (injected by proxy)
 *
 * @param {string} userId - The user ID
 * @param {string} message - The message content
 * @returns {Promise<MCPApiResponse<MCPMessage>>} - Promise resolving to assistant message
 */
export async function sendChatMessage(
    userId: string,
    message: string
): Promise<MCPApiResponse<MCPMessage>> {
    try {
        const request: MCPChatRequest = {
            query: message,
            user_id: userId,
        };

        const result = await sendMCPMessage(request);

        if (!result.success || !result.data) {
            return {
                success: false,
                error: result.error || {
                    code: 'MCP_ERROR',
                    message: 'Failed to send message to MCP server',
                },
            };
        }

        const assistantMessage: MCPMessage = {
            id: generateMessageId(),
            role: 'assistant',
            content: result.data.response,
            timestamp: new Date(),
            metadata: {
                toolsUsed: result.data.tools_used,
                paramsUsed: result.data.params_used as JSON[],
                modelUsed: result.data.model_used,
                transaction_data: result.data.transaction_data,
                sessionMemory: result.data.session_memory || undefined,
            },
        };

        return {
            success: true,
            data: assistantMessage,
        };
    } catch (error) {
        return handleMCPError(error, 'sendChatMessage');
    }
}

/**
 * Note: Streaming functionality has been moved to mcp-client.ts for client-side usage.
 * This keeps the server-side service clean and prevents client/server boundary issues.
 */

/**
 * Validates MCP server connectivity
 *
 * @returns {Promise<boolean>} - Promise resolving to connection status
 */
export async function validateMCPConnection(): Promise<boolean> {
    try {
        const healthResult = await checkMCPHealth();
        return healthResult.success && healthResult.data?.status === 'healthy';
    } catch (error) {
        console.error('[MCP Service] Connection validation failed:', error);
        return false;
    }
}

/**
 * Gets MCP server information for debugging
 *
 * @returns {Promise<MCPApiResponse<{health: MCPHealthResponse, tools: MCPToolsResponse}>>} - Server info
 */
export async function getMCPServerInfo(): Promise<
    MCPApiResponse<{
        health: MCPHealthResponse;
        tools: MCPToolsResponse;
    }>
> {
    try {
        const [healthResult, toolsResult] = await Promise.all([checkMCPHealth(), fetchMCPTools()]);

        if (!healthResult.success || !toolsResult.success) {
            throw new Error('Failed to fetch server information');
        }

        return {
            success: true,
            data: {
                health: healthResult.data!,
                tools: toolsResult.data!,
            },
        };
    } catch (error) {
        return handleMCPError(error, 'getMCPServerInfo');
    }
}
