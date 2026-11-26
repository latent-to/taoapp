'use client';

/**
 * MCP Client-side Service
 *
 * This file provides client-side MCP functionality, particularly for streaming.
 * It should be used from client components for real-time streaming features.
 */

import { MCPChatRequest, MCPMessage, MCPApiResponse } from './mcp-types';
import { generateMessageId } from './mcp-utils';

/**
 * Handles MCP API errors with proper formatting (client-side version)
 *
 * @private
 * @param {Error} error - The error to handle
 * @param {string} operation - The operation that failed
 * @returns {MCPApiResponse} - Formatted error response
 */
function handleMCPError(error: unknown, operation: string): MCPApiResponse {
    console.error(`[MCP Client] Error in ${operation}:`, error);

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
// CLIENT-SIDE STREAMING FUNCTIONS
// ----------------

/**
 * Streams a chat response from the MCP server with user-friendly progress updates (client-side)
 *
 * @param {MCPChatRequest} request - The chat request with streaming enabled
 * @param {function} onUpdate - Callback function to handle streaming updates
 * @returns {Promise<MCPApiResponse<MCPMessage>>} - Promise resolving to final response
 */
export async function streamChatMessage(
    request: MCPChatRequest,
    onUpdate: (type: string, message: string, data?: any) => void
): Promise<MCPApiResponse<MCPMessage>> {
    try {
        const streamUrl = '/api/mcp/stream'; // Use Next.js API route as proxy

        const response = await fetch(streamUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(request),
            cache: 'no-store',
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[MCP Client] Error response:', errorText);
            throw new Error(
                `MCP server error: ${response.status} ${response.statusText} - ${errorText}`
            );
        }

        if (!response.body) {
            throw new Error('No response body received from MCP server');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let finalResult: any = null;
        let updateCount = 0;
        // SSE chunks may split a `data: {...}` line across reads; buffer incomplete lines.
        let sseLineBuffer = '';

        const processSseLine = (rawLine: string) => {
            const line = rawLine.replace(/\r$/, '');
            if (!line.startsWith('data: ')) {
                return;
            }
            try {
                const data = JSON.parse(line.slice(6));

                if (data.type === 'result') {
                    finalResult = data.data;
                } else if (data.type !== 'keepalive') {
                    updateCount++;
                    onUpdate(data.type, data.message, data.data);
                }
            } catch (parseError) {
                console.warn(
                    'Failed to parse SSE data:',
                    parseError,
                    'Raw line length:',
                    line.length
                );
            }
        };

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                sseLineBuffer += decoder.decode(value, { stream: true });
                const lines = sseLineBuffer.split('\n');
                sseLineBuffer = lines.pop() ?? '';

                for (const l of lines) {
                    processSseLine(l);
                }
            }
            if (sseLineBuffer.length > 0) {
                processSseLine(sseLineBuffer);
            }
        } finally {
            reader.releaseLock();
        }

        // Return the final result as an MCPMessage
        if (finalResult) {
            const assistantMessage: MCPMessage = {
                id: generateMessageId(),
                role: 'assistant',
                content: finalResult.response || 'No response received',
                timestamp: new Date(),
                metadata: {
                    toolsUsed: finalResult.tools_used,
                    paramsUsed: finalResult.params_used,
                    modelUsed: finalResult.model_used,
                    transaction_data: finalResult.transaction_data,
                    sessionMemory: finalResult.session_memory || undefined,
                },
            };

            return {
                success: true,
                data: assistantMessage,
            };
        } else {
            throw new Error('No final result received from stream');
        }
    } catch (error) {
        console.error('[MCP Client] Streaming error:', error);
        return handleMCPError(error, 'streamChatMessage');
    }
}
