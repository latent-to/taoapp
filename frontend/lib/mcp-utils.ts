/**
 * MCP Utilities (Client-Side)
 * Utility functions for creating MCP messages and other client-side operations
 */

/**
 * Generates a unique message ID
 *
 * @returns {string} - Unique message ID
 */
export function generateMessageId(): string {
    return `msg_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}
