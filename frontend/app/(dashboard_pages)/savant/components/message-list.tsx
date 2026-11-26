/**
 * Message List Component
 * Displays chat messages with proper scrolling and formatting
 */

import { useEffect, useRef } from 'react';
import { FiUser, FiSmile, FiAlertCircle, FiRefreshCw } from 'react-icons/fi';
import { MCPMessage } from '@/lib/mcp-types';

interface MessageListProps {
    messages: MCPMessage[];
    isLoading?: boolean;
    error?: string | null;
    onRetry?: () => void;
}

interface MessageItemProps {
    message: MCPMessage;
}

function MessageItem({ message }: MessageItemProps) {
    const isUser = message.role === 'user';
    const isAssistant = message.role === 'assistant';

    return (
        <div
            className={`flex items-start gap-2 ${
                isAssistant ? 'bg-secondary/20 rounded-lg p-2' : 'p-1'
            }`}
        >
            {/* Avatar */}
            <div className="mt-0.5 flex-none">
                {isUser ? (
                    <div className="bg-primary/10 text-primary flex h-6 w-6 items-center justify-center rounded-full">
                        <FiUser size={12} />
                    </div>
                ) : (
                    <div className="bg-primary text-primary-foreground flex h-6 w-6 items-center justify-center rounded-full">
                        <FiSmile size={12} />
                    </div>
                )}
            </div>

            {/* Message content */}
            <div className="flex-grow">
                {/* Header */}
                <div className="flex items-center gap-2">
                    <span className="text-xs font-medium">{isUser ? 'You' : 'TAOApp Savant'}</span>
                    <span className="text-muted-foreground text-xs">
                        {message.timestamp.toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                        })}
                    </span>
                    {/* Show tools used if available */}
                    {message.metadata?.toolsUsed && message.metadata.toolsUsed.length > 0 && (
                        <span className="text-muted-foreground text-xs">
                            • Used {message.metadata.toolsUsed.length} tool(s)
                        </span>
                    )}
                </div>

                {/* Message text */}
                <div className="text-sm whitespace-pre-wrap">{message.content}</div>

                {/* Processing time if available */}
                {message.metadata?.processingTime && (
                    <div className="text-muted-foreground mt-1 text-xs">
                        Processed in {message.metadata.processingTime}ms
                    </div>
                )}

                {/* Error if available */}
                {message.metadata?.error && (
                    <div className="text-destructive mt-1 text-xs">
                        Error: {message.metadata.error}
                    </div>
                )}
            </div>
        </div>
    );
}

function ErrorMessage({ error, onRetry }: { error: string; onRetry?: () => void }) {
    return (
        <div className="bg-destructive/10 border-destructive/20 mx-2 rounded-lg border p-3">
            <div className="flex items-start gap-2">
                <FiAlertCircle className="text-destructive mt-0.5 flex-none" size={16} />
                <div className="flex-grow">
                    <div className="text-destructive text-sm font-medium">Error</div>
                    <div className="text-destructive/80 text-sm">{error}</div>
                    {onRetry && (
                        <button
                            onClick={onRetry}
                            className="text-destructive hover:text-destructive/80 mt-2 flex items-center gap-1 text-sm underline"
                        >
                            <FiRefreshCw size={12} />
                            Retry
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}

export function MessageList({ messages, isLoading, error, onRetry }: MessageListProps) {
    const messagesEndRef = useRef<HTMLDivElement>(null);

    // Auto-scroll to bottom when messages change
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    return (
        <div className="flex h-full flex-col">
            {/* Messages container */}
            <div className="flex-grow overflow-y-auto p-2">
                <div className="mx-auto max-w-6xl space-y-2">
                    {messages.map(message => (
                        <MessageItem key={message.id} message={message} />
                    ))}

                    {/* Error display */}
                    {error && <ErrorMessage error={error} onRetry={onRetry} />}

                    {/* Scroll anchor */}
                    <div ref={messagesEndRef} />
                </div>
            </div>
        </div>
    );
}
