'use client';

import { useState, useRef, useEffect, KeyboardEvent } from 'react';
import {
    FiExternalLink,
    FiAlertCircle,
    FiMessageCircle,
    FiSend,
    FiRefreshCw,
} from 'react-icons/fi';
import { MCPMessageAPI } from '@/types';
import { MCPMessage } from '@/lib/mcp-types';
import Link from 'next/link';
import { streamChatMessage } from '@/lib/mcp-client';
import { submitFeedback } from '@/lib/tao-api-service';
import { StreamingProgressIndicator } from '../../components/streaming-progress-indicator';
import { TYPEWRITER_SPEED } from '../../components/typewriter-text';
import { MessageItem, APIMessageItem } from '../../components/message-item';
import { FeedbackDialog } from '../../components/feedback-dialog';
import { DetailDialog } from '../../components/detail-dialog';

interface SharedConversationClientProps {
    messages: MCPMessageAPI[];
    error?: string;
}

// Visual divider between shared context and continuation
function ConversationDivider() {
    return (
        <div className="px-4 py-4">
            <div className="mx-auto max-w-4xl">
                <div className="flex items-center gap-3">
                    <div className="bg-border h-px flex-1" />
                    <span className="text-muted-foreground bg-background px-2 text-xs font-medium">
                        Your continuation · only visible to you
                    </span>
                    <div className="bg-border h-px flex-1" />
                </div>
            </div>
        </div>
    );
}

// Message input component for the shared conversation
interface MessageInputProps {
    onSendMessage: (message: string) => void;
    disabled?: boolean;
    placeholder?: string;
}

function MessageInput({
    onSendMessage,
    disabled = false,
    placeholder = 'Continue the conversation...',
}: MessageInputProps) {
    const [input, setInput] = useState('');
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    // Use ref for synchronous submit guard to prevent rapid duplicate submissions
    const isSubmittingRef = useRef(false);

    function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        // Check ref synchronously to prevent race condition with rapid Enter presses
        if (!input.trim() || disabled || isSubmittingRef.current) return;

        isSubmittingRef.current = true;
        onSendMessage(input.trim());
        setInput('');

        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
        }

        // Reset after a microtask to allow the disabled prop to take effect
        queueMicrotask(() => {
            isSubmittingRef.current = false;
        });
    }

    function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSubmit(e);
        }
    }

    function handleInputChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
        const value = e.target.value;
        setInput(value);

        const textarea = e.target;
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.min(textarea.scrollHeight, 100)}px`;
    }

    return (
        <form onSubmit={handleSubmit} className="flex gap-2">
            <div className="flex-grow">
                <textarea
                    ref={textareaRef}
                    value={input}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    placeholder={placeholder}
                    disabled={disabled}
                    rows={1}
                    maxLength={1000}
                    className="border-input bg-background ring-offset-background placeholder:text-muted-foreground focus-visible:ring-ring flex w-full resize-none rounded-lg border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ minHeight: '40px', maxHeight: '100px' }}
                />
                <div className="text-muted-foreground mt-1 hidden text-xs italic md:block">
                    Press Enter to send, Shift+Enter for new line
                </div>
            </div>
            <button
                type="submit"
                disabled={!input.trim() || disabled}
                className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground flex h-10 w-10 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed"
                title="Send message"
            >
                <FiSend size={16} />
            </button>
        </form>
    );
}

// Error message component
function ErrorMessage({ error, onRetry }: { error: string; onRetry?: () => void }) {
    return (
        <div className="bg-destructive/10 border-destructive/20 rounded-lg border p-4">
            <div className="flex items-start gap-3">
                <FiAlertCircle className="text-destructive mt-1 flex-none" size={16} />
                <div className="flex-grow">
                    <div className="text-destructive text-sm font-medium">Error</div>
                    <div className="text-destructive/80 mt-1 text-sm">{error}</div>
                    {onRetry && (
                        <button
                            onClick={onRetry}
                            className="text-destructive hover:text-destructive/80 mt-3 flex items-center gap-1 text-sm underline"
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

export function SharedConversationClient({ messages, error }: SharedConversationClientProps) {
    // State for interactive chat continuation
    const [newMessages, setNewMessages] = useState<MCPMessage[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [chatError, setChatError] = useState<string | null>(null);
    const [streamingMessageId, setStreamingMessageId] = useState<string | undefined>();
    const [streamingProgress, setStreamingProgress] = useState<{
        isVisible: boolean;
        message: string;
        type: string;
    }>({
        isVisible: false,
        message: '',
        type: 'progress',
    });

    // Anonymous user ID for this session
    const [anonymousId] = useState<string>(() => crypto.randomUUID());

    // Ref for scrolling to bottom
    const messagesEndRef = useRef<HTMLDivElement>(null);

    // Feedback dialog state
    const [feedbackDialog, setFeedbackDialog] = useState<{
        isOpen: boolean;
        messageId: string;
        messageContent: string;
    }>({
        isOpen: false,
        messageId: '',
        messageContent: '',
    });

    // Detail dialog state
    const [detailDialog, setDetailDialog] = useState<{
        isOpen: boolean;
        messageId: string;
        messageContent: string;
        metadata?: any;
    }>({
        isOpen: false,
        messageId: '',
        messageContent: '',
        metadata: undefined,
    });

    // Auto-scroll when new messages arrive
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [newMessages, isLoading, streamingProgress]);

    // Create a user message
    const createUserMessage = (content: string): MCPMessage => ({
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
        role: 'user',
        content,
        timestamp: new Date(),
    });

    // Handle opening feedback dialog
    const handleOpenFeedback = (messageId: string, messageContent: string) => {
        setFeedbackDialog({
            isOpen: true,
            messageId,
            messageContent,
        });
    };

    // Handle closing feedback dialog
    const handleCloseFeedback = () => {
        setFeedbackDialog({
            isOpen: false,
            messageId: '',
            messageContent: '',
        });
    };

    // Handle feedback submission
    const handleFeedbackSubmit = async (messageId: string, feedback: string) => {
        try {
            // Find the assistant message in newMessages (feedback is only for continuation messages)
            const assistantMessage = newMessages.find(m => m.id === messageId);
            const assistantIndex = newMessages.findIndex(m => m.id === messageId);
            const userMessage = assistantIndex > 0 ? newMessages[assistantIndex - 1] : null;

            const feedbackData = {
                timestamp: new Date().toISOString(),
                walletAddress: '', // Anonymous users in shared conversations
                userQuery: userMessage?.content || 'Unknown query',
                response: assistantMessage?.content || 'Unknown response',
                toolsUsed: assistantMessage?.metadata?.toolsUsed || null,
                paramsUsed: assistantMessage?.metadata?.paramsUsed || null,
                modelUsed: assistantMessage?.metadata?.modelUsed || 'unknown',
                feedback: feedback.trim(),
                sessionMemory: assistantMessage?.metadata?.sessionMemory || null,
            };

            // Submit feedback to ClickHouse via TAO API service
            const result = await submitFeedback(feedbackData);

            if (!result.success) {
                throw new Error(result.message || 'Failed to submit feedback');
            }

            console.log('[SharedConversation] Feedback submitted successfully:', result.message);
        } catch (error) {
            console.error('[SharedConversation] Failed to submit feedback:', error);
            throw error; // Re-throw to show error in dialog
        }
    };

    // Handle opening detail dialog
    const handleOpenDetail = (messageId: string, messageContent: string, metadata?: any) => {
        setDetailDialog({
            isOpen: true,
            messageId,
            messageContent,
            metadata,
        });
    };

    // Handle closing detail dialog
    const handleCloseDetail = () => {
        setDetailDialog({
            isOpen: false,
            messageId: '',
            messageContent: '',
            metadata: undefined,
        });
    };

    // Send a message
    const handleSendMessage = async (content: string) => {
        if (!content.trim() || isLoading) return;

        const userMessage = createUserMessage(content);

        // Add user message to new messages
        setNewMessages(prev => [...prev, userMessage]);
        setIsLoading(true);
        setChatError(null);
        setStreamingProgress({ isVisible: false, message: '', type: 'progress' });

        try {
            // Handle streaming updates
            const handleStreamingUpdate = (type: string, message: string) => {
                setStreamingProgress({
                    isVisible: true,
                    message,
                    type,
                });

                if (type === 'acknowledgment') {
                    setTimeout(() => {
                        setStreamingProgress(prev => ({
                            ...prev,
                            isVisible: prev.type === 'acknowledgment' ? false : prev.isVisible,
                        }));
                    }, 2000);
                }
            };

            // Create the request (shared conversations don't have session memory)
            const request = {
                query: content,
                user_id: `anonymous-${anonymousId}`,
            };

            // Use client-side streaming
            const streamResult = await streamChatMessage(request, handleStreamingUpdate);

            if (streamResult.success && streamResult.data) {
                const assistantMessage: MCPMessage = {
                    id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
                    role: 'assistant',
                    content: streamResult.data.content,
                    timestamp: new Date(),
                    metadata: streamResult.data.metadata,
                };

                setNewMessages(prev => [...prev, assistantMessage]);

                // Start streaming effect
                setStreamingMessageId(assistantMessage.id);

                // Clear streaming after animation completes
                const streamingDuration = Math.max(
                    streamResult.data.content.length * TYPEWRITER_SPEED,
                    1000
                );
                setTimeout(() => {
                    setStreamingMessageId(undefined);
                }, streamingDuration);
            } else {
                throw new Error(streamResult.error?.message || 'Failed to get response');
            }
        } catch (err) {
            console.error('Error sending message:', err);
            setChatError(err instanceof Error ? err.message : 'An unknown error occurred');
        } finally {
            setIsLoading(false);
            setStreamingProgress({ isVisible: false, message: '', type: 'progress' });
        }
    };

    // Retry last message
    const handleRetry = () => {
        setChatError(null);
        const lastUserMessage = [...newMessages].reverse().find(m => m.role === 'user');
        if (lastUserMessage) {
            // Remove last user message and retry
            setNewMessages(prev => prev.filter(m => m.id !== lastUserMessage.id));
            handleSendMessage(lastUserMessage.content);
        }
    };

    if (error) {
        return (
            <div className="flex h-screen items-center justify-center p-4">
                <div className="max-w-md text-center">
                    <div className="bg-surface mb-4 inline-flex rounded-full p-3">
                        <FiAlertCircle className="size-icon-2xl text-muted-foreground" />
                    </div>
                    <h1 className="mb-2 text-2xl font-bold">Conversation Not Found</h1>
                    <p className="text-muted-foreground mb-6">{error}</p>
                    <Link
                        href="/savant"
                        className="bg-primary text-primary-foreground hover:bg-brand-hover inline-flex items-center gap-2 px-6 py-3 font-medium transition-colors"
                    >
                        Try TAOApp Savant
                        <FiExternalLink className="size-icon-md" />
                    </Link>
                </div>
            </div>
        );
    }

    const hasContinuation = newMessages.length > 0;

    return (
        <div className="flex h-screen flex-col">
            {/* Header with branding */}
            <div className="bg-background sticky top-0 z-10">
                <div className="mx-auto max-w-4xl px-4 py-2">
                    <h2 className="border-0 text-base font-semibold">TAOApp Savant</h2>
                    <p className="text-muted-foreground border-0 text-xs">
                        Shared conversation • {messages.length} messages
                        {hasContinuation && ` + ${newMessages.length} new`}
                    </p>
                </div>
            </div>

            {/* Messages */}
            <div className="flex-grow overflow-y-auto">
                <div className="space-y-0.5">
                    {/* Empty state for shared messages (only show when no shared messages AND no continuation) */}
                    {messages.length === 0 && !hasContinuation && !isLoading && !chatError && (
                        <div className="text-muted-foreground py-12 text-center">
                            This conversation has no messages
                        </div>
                    )}

                    {/* Original shared messages (read-only, no action buttons) */}
                    {messages.map(msg => (
                        <APIMessageItem key={msg.message_id} message={msg} userLabel="User" />
                    ))}

                    {/* Divider when there are continuation messages */}
                    {hasContinuation && <ConversationDivider />}

                    {/* New continuation messages (with action buttons) */}
                    {newMessages.map(msg => (
                        <MessageItem
                            key={msg.id}
                            message={msg}
                            userLabel="You"
                            isStreaming={msg.id === streamingMessageId}
                            onFeedback={msg.role === 'assistant' ? handleOpenFeedback : undefined}
                            onDetail={msg.role === 'assistant' ? handleOpenDetail : undefined}
                        />
                    ))}

                    {/* Streaming progress indicator */}
                    {(isLoading || streamingProgress.isVisible) && (
                        <StreamingProgressIndicator
                            isVisible={true}
                            currentMessage={streamingProgress.message || 'Savant is thinking'}
                            updateType={streamingProgress.type || 'progress'}
                        />
                    )}

                    {/* Error display */}
                    {chatError && (
                        <div className="px-4 py-1">
                            <div className="mx-auto max-w-4xl">
                                <ErrorMessage error={chatError} onRetry={handleRetry} />
                            </div>
                        </div>
                    )}

                    <div ref={messagesEndRef} />
                </div>
            </div>

            {/* Chat input footer */}
            <div className="border-border border-t pb-20 md:pb-0">
                <div className="mx-auto max-w-4xl px-4 py-3">
                    <div className="text-muted-foreground mb-2 flex items-center gap-1.5 text-xs">
                        <FiMessageCircle className="size-icon-sm" />
                        <span>Continue with Savant · replies are not saved</span>
                    </div>
                    <MessageInput
                        onSendMessage={handleSendMessage}
                        disabled={isLoading}
                        placeholder="Ask a follow-up question..."
                    />
                </div>
            </div>

            {/* Feedback Dialog */}
            <FeedbackDialog
                isOpen={feedbackDialog.isOpen}
                onClose={handleCloseFeedback}
                messageId={feedbackDialog.messageId}
                messageContent={feedbackDialog.messageContent}
                onSubmitFeedback={handleFeedbackSubmit}
            />

            {/* Detail Dialog */}
            <DetailDialog
                isOpen={detailDialog.isOpen}
                onClose={handleCloseDetail}
                messageId={detailDialog.messageId}
                messageContent={detailDialog.messageContent}
                metadata={detailDialog.metadata}
            />
        </div>
    );
}
