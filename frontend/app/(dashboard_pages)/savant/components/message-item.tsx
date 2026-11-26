import { FiUser, FiSmile, FiSend, FiMoreVertical, FiShare2 } from 'react-icons/fi';
import { MCPMessage } from '@/lib/mcp-types';
import { renderMarkdown } from './markdown-renderer';
import { TypewriterText, TYPEWRITER_SPEED } from './typewriter-text';

export interface MessageItemProps {
    message: MCPMessage;
    /** Label for user messages (e.g., "You" or "User") */
    userLabel?: string;
    /** Callback when feedback button is clicked */
    onFeedback?: (messageId: string, messageContent: string) => void;
    /** Callback when detail button is clicked */
    onDetail?: (messageId: string, messageContent: string, metadata?: any) => void;
    /** Callback when share button is clicked */
    onShare?: (query: string, messageId: string) => void;
    /** Whether to show the "Link copied!" tooltip */
    showCopiedTooltip?: boolean;
    /** Whether this message is currently streaming (typewriter effect) */
    isStreaming?: boolean;
}

export function MessageItem({
    message,
    userLabel = 'You',
    onFeedback,
    onDetail,
    onShare,
    showCopiedTooltip = false,
    isStreaming = false,
}: MessageItemProps) {
    const isUser = message.role === 'user';
    const isAssistant = message.role === 'assistant';

    return (
        <div className="px-2 py-0.5 sm:px-4 sm:py-0.5">
            <div className="mx-auto max-w-4xl">
                <div
                    className={`${isAssistant ? 'bg-secondary/20 rounded-lg p-2 sm:p-3' : 'p-2 sm:p-3'}`}
                >
                    {/* Mobile layout: icon inline with name */}
                    <div className="sm:hidden">
                        <div className="mb-1 flex items-center gap-2">
                            {isUser ? (
                                <div className="bg-primary/10 text-primary flex h-5 w-5 items-center justify-center rounded-full">
                                    <FiUser size={11} />
                                </div>
                            ) : (
                                <div className="bg-primary text-primary-foreground flex h-5 w-5 items-center justify-center rounded-full">
                                    <FiSmile size={11} />
                                </div>
                            )}
                            <span className="text-sm font-medium">
                                {isUser ? userLabel : 'TAOApp Savant'}
                            </span>
                            <span className="text-muted-foreground text-xs">
                                {message.timestamp.toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                })}
                            </span>
                        </div>
                        <div className="text-sm leading-snug break-words">
                            {isAssistant ? (
                                isStreaming ? (
                                    <TypewriterText
                                        text={message.content}
                                        speed={TYPEWRITER_SPEED}
                                        renderContent={text => renderMarkdown(text)}
                                    />
                                ) : (
                                    <div>{renderMarkdown(message.content)}</div>
                                )
                            ) : (
                                <div className="whitespace-pre-wrap">{message.content}</div>
                            )}
                        </div>

                        {message.metadata?.error && (
                            <div className="text-destructive mt-1 text-xs">
                                Error: {message.metadata.error}
                            </div>
                        )}

                        {/* Action buttons for assistant messages - Mobile */}
                        {isAssistant && (onFeedback || onDetail) && (
                            <div className="mt-1 flex justify-end gap-2">
                                {onDetail && (
                                    <button
                                        onClick={() =>
                                            onDetail(message.id, message.content, message.metadata)
                                        }
                                        className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
                                        title="View details"
                                    >
                                        <FiMoreVertical size={12} />
                                        <span>Details</span>
                                    </button>
                                )}
                                {onFeedback && (
                                    <button
                                        onClick={() => onFeedback(message.id, message.content)}
                                        className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
                                        title="Provide feedback"
                                    >
                                        <FiSend size={12} />
                                        <span>Feedback</span>
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Action buttons for user messages - Mobile */}
                        {isUser && onShare && (
                            <div className="relative mt-1 flex justify-end gap-2">
                                <button
                                    onClick={() => onShare(message.content, message.id)}
                                    className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
                                    title="Share query"
                                >
                                    <FiShare2 size={12} />
                                    <span>Share</span>
                                </button>
                                {showCopiedTooltip && (
                                    <div className="animate-in fade-in slide-in-from-bottom-1 bg-foreground text-background absolute -top-8 right-0 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap shadow-lg">
                                        Link copied!
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Desktop layout: icon separate from name */}
                    <div className="hidden sm:flex sm:items-start sm:gap-3">
                        <div className="mt-0.5 flex-none">
                            {isUser ? (
                                <div className="bg-primary/10 text-primary flex h-6 w-6 items-center justify-center rounded-full">
                                    <FiUser size={14} />
                                </div>
                            ) : (
                                <div className="bg-primary text-primary-foreground flex h-6 w-6 items-center justify-center rounded-full">
                                    <FiSmile size={14} />
                                </div>
                            )}
                        </div>
                        <div className="min-w-0 flex-grow">
                            <div className="mb-0.5 flex items-center gap-2">
                                <span className="text-sm font-medium">
                                    {isUser ? userLabel : 'TAOApp Savant'}
                                </span>
                                <span className="text-muted-foreground text-xs">
                                    {message.timestamp.toLocaleTimeString([], {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                    })}
                                </span>
                            </div>
                            <div className="text-sm leading-relaxed break-words">
                                {isAssistant ? (
                                    isStreaming ? (
                                        <TypewriterText
                                            text={message.content}
                                            speed={TYPEWRITER_SPEED}
                                            renderContent={text => renderMarkdown(text)}
                                        />
                                    ) : (
                                        <div>{renderMarkdown(message.content)}</div>
                                    )
                                ) : (
                                    <div className="whitespace-pre-wrap">{message.content}</div>
                                )}
                            </div>

                            {message.metadata?.error && (
                                <div className="text-destructive mt-1 text-xs">
                                    Error: {message.metadata.error}
                                </div>
                            )}

                            {/* Action buttons for assistant messages - Desktop */}
                            {isAssistant && (onFeedback || onDetail) && (
                                <div className="mt-2 flex justify-end gap-4">
                                    {onDetail && (
                                        <button
                                            onClick={() =>
                                                onDetail(
                                                    message.id,
                                                    message.content,
                                                    message.metadata
                                                )
                                            }
                                            className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
                                            title="View details"
                                        >
                                            <FiMoreVertical size={14} />
                                            <span>Details</span>
                                        </button>
                                    )}
                                    {onFeedback && (
                                        <button
                                            onClick={() => onFeedback(message.id, message.content)}
                                            className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
                                            title="Provide feedback"
                                        >
                                            <FiSend size={14} />
                                            <span>Feedback</span>
                                        </button>
                                    )}
                                </div>
                            )}

                            {/* Action buttons for user messages - Desktop */}
                            {isUser && onShare && (
                                <div className="relative mt-2 flex justify-end gap-4">
                                    <button
                                        onClick={() => onShare(message.content, message.id)}
                                        className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
                                        title="Share query"
                                    >
                                        <FiShare2 size={14} />
                                        <span>Share</span>
                                    </button>
                                    {showCopiedTooltip && (
                                        <div className="animate-in fade-in slide-in-from-bottom-1 bg-foreground text-background absolute -top-8 right-0 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap shadow-lg">
                                            Link copied!
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

/**
 * Adapter component for API messages (MCPMessageAPI type from shared conversations)
 * Converts API message format to MCPMessage format for the MessageItem component
 */
export interface APIMessageItemProps {
    message: {
        message_id: string;
        role: 'user' | 'assistant';
        content: string;
        timestamp: string;
    };
    userLabel?: string;
}

export function APIMessageItem({ message, userLabel = 'User' }: APIMessageItemProps) {
    // Convert API message to MCPMessage format
    const mcpMessage: MCPMessage = {
        id: message.message_id,
        role: message.role,
        content: message.content,
        timestamp: new Date(message.timestamp),
    };

    return <MessageItem message={mcpMessage} userLabel={userLabel} />;
}
