/**
 * MCP (Model Context Protocol) Types
 * TypeScript definitions for MCP chat functionality
 */

// ----------------
// SESSION MEMORY TYPES (shared across API and frontend)
// ----------------

/** Extracted entities from conversation */
export interface SessionMemoryEntities {
    coldkeys?: string[];
    netuids?: number[];
}

/** LLM-generated summary of conversation */
export interface SessionMemorySummary {
    user_intent?: string;
    turn_summaries?: string[]; // One sentence per turn summarizing what happened
}

/** Session memory as stored/returned by API (snake_case) */
export interface SessionMemoryAPI {
    entities?: SessionMemoryEntities;
    summary?: SessionMemorySummary;
    turn_count?: number;
    last_summary_turn?: number;
}

/** Session memory snapshot for frontend display (camelCase) */
export interface SessionMemorySnapshot {
    entities?: SessionMemoryEntities;
    cachedKeys?: string[];
    turnCount?: number;
    hasSummary?: boolean;
    lastSummaryTurn?: number;
    summary?: SessionMemorySummary;
}

// ----------------
// CORE CHAT TYPES
// ----------------

export interface MCPMessage {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: Date;
    metadata?: {
        toolsUsed?: string[];
        paramsUsed?: JSON[];
        modelUsed?: string;
        processingTime?: number;
        error?: string;
        // Transaction-related metadata
        transaction_data?: any;
        transactionHash?: string;
        transactionStatus?: 'pending' | 'success' | 'failed';
        // Session memory snapshot
        sessionMemory?: SessionMemorySnapshot;
    };
}

export interface MCPConversation {
    id: string;
    userId: string;
    messages: MCPMessage[];
    createdAt: Date;
    updatedAt: Date;
}

// ----------------
// API REQUEST/RESPONSE TYPES
// ----------------

export interface MCPChatRequest {
    query: string;
    user_id?: string;
    session_id?: string; // For session memory persistence
    auth_token?: string; // For authenticated API calls (injected by proxy)
    // Initial context passed by frontend to avoid redundant ClickHouse queries
    initial_context?: {
        messages?: { role: string; content: string }[]; // Rolling window messages
        session_memory?: SessionMemoryAPI;
    };
}

export interface MCPChatResponse {
    response: string;
    conversation_id: string;
    tools_used?: string[];
    params_used?: object[];
    model_used?: string;
    processing_time_ms?: number;
    error?: string;
    transaction_data?: any;
    session_memory?: SessionMemorySnapshot;
}

export interface MCPStreamChunk {
    type: 'token' | 'tool_start' | 'tool_end' | 'error' | 'done';
    content?: string;
    tool_name?: string;
    error?: string;
}

// ----------------
// MCP TOOL TYPES
// ----------------

export interface MCPTool {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: Record<string, any>;
        required: string[];
    };
}

export interface MCPToolsResponse {
    tools: MCPTool[];
    count: number;
}

// ----------------
// HEALTH CHECK TYPES
// ----------------

export interface MCPHealthResponse {
    status: 'healthy' | 'unhealthy';
    mcp_server_connected: boolean;
    tools_available: number;
    uptime_seconds: number;
    version?: string;
}

// ----------------
// ERROR TYPES
// ----------------

export interface MCPError {
    code: string;
    message: string;
    details?: Record<string, any>;
}

export interface MCPApiResponse<T = any> {
    success: boolean;
    data?: T;
    error?: MCPError;
}

// ----------------
// CHAT HOOK TYPES
// ----------------

export interface UseChatOptions {
    initialMessages?: MCPMessage[];
    userId?: string;
    onMessageSent?: (message: MCPMessage) => void;
    onResponseReceived?: (message: MCPMessage) => void;
    onError?: (error: MCPError) => void;
}

export interface UseChatReturn {
    messages: MCPMessage[];
    input: string;
    setInput: (input: string) => void;
    isLoading: boolean;
    error: MCPError | null;
    sendMessage: (message: string) => Promise<void>;
    clearConversation: () => Promise<void>;
    retry: () => Promise<void>;
}

// ----------------
// STREAMING TYPES
// ----------------

export interface UseStreamingOptions {
    onChunk?: (chunk: MCPStreamChunk) => void;
    onComplete?: (fullResponse: string) => void;
    onError?: (error: MCPError) => void;
}

export interface UseStreamingReturn {
    streamResponse: (request: MCPChatRequest) => Promise<void>;
    isStreaming: boolean;
    currentResponse: string;
    error: MCPError | null;
    abort: () => void;
}
