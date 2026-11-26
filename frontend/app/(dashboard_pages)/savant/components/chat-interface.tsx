/**
 * Chat Interface Component
 * Complete chat interface with all components consolidated
 */

import {
    Suspense,
    useState,
    useEffect,
    useRef,
    KeyboardEvent,
    Component,
    ReactNode,
    forwardRef,
    useImperativeHandle,
    useCallback,
} from 'react';
import posthog from 'posthog-js';
import { useWallet } from '@/context/wallet-context';
import { useAuthStatus } from '@/hooks/use-auth-status';
import {
    FiUser,
    FiSmile,
    FiAlertCircle,
    FiRefreshCw,
    FiSend,
    FiAlertTriangle,
    FiMoreVertical,
    FiShare2,
} from 'react-icons/fi';
import { MCPMessage, SessionMemoryAPI } from '@/lib/mcp-types';
import { sendMessageAction, clearConversationAction } from '../actions';
import { submitFeedback } from '@/lib/tao-api-service';
import { createSessionAction, addMessageAction } from '../actions';
import { TransactionConfirmationDialog } from './transaction-confirmation-dialog';
import { stake, taoToRao, unstake } from '@/lib/subtensor-utils';
import React from 'react';
import { PortfolioProvider } from '@/context/portfolio-context';
import { PolkadotPayload } from '@/types';
import { usePlausible } from 'next-plausible';
import { SubnetSwapEvents, SavantChatEvents } from '@/types/analytics';
import { StreamingProgressIndicator } from './streaming-progress-indicator';
import { streamChatMessage } from '@/lib/mcp-client';
import { useSubtensorApi } from '@/hooks';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { TypewriterText, TYPEWRITER_SPEED } from './typewriter-text';
import { renderMarkdown } from './markdown-renderer';
import { FeedbackDialog } from './feedback-dialog';
import { DetailDialog } from './detail-dialog';

// =====================================
// ERROR BOUNDARY COMPONENT
// =====================================

interface ErrorBoundaryProps {
    children: ReactNode;
    fallback?: ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error?: Error;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false };
    }

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: any) {
        console.error('[ErrorBoundary] Caught error:', error, errorInfo);
    }

    handleRetry = () => {
        this.setState({ hasError: false, error: undefined });
    };

    render() {
        if (this.state.hasError) {
            if (this.props.fallback) {
                return this.props.fallback;
            }

            return (
                <div className="flex h-full items-center justify-center p-8">
                    <div className="w-full max-w-lg">
                        <div className="bg-card border-border space-y-6 border p-8 text-center backdrop-blur-sm">
                            <div className="flex justify-center">
                                <div className="relative">
                                    <div className="absolute inset-0 bg-red-500/20 blur-xl"></div>
                                    <div className="relative border border-red-500/20 bg-red-500/10 p-4">
                                        <FiAlertTriangle className="text-red-500" size={40} />
                                    </div>
                                </div>
                            </div>

                            <div className="space-y-2">
                                <h2 className="text-2xl font-semibold tracking-tight">
                                    Something went wrong
                                </h2>
                                <p className="text-muted-foreground mx-auto max-w-md text-sm leading-relaxed">
                                    Savant encountered an unexpected error. Please try refreshing
                                    the page or contact us on{' '}
                                    <a
                                        href="https://discord.gg/WJuZU5jbRH"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-blue-500 underline"
                                    >
                                        Discord
                                    </a>{' '}
                                    if the problem persists.
                                </p>
                            </div>

                            <button
                                onClick={this.handleRetry}
                                className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex items-center gap-2 px-6 py-2.5 text-sm font-medium transition-all hover:scale-105 active:scale-95"
                            >
                                <FiRefreshCw size={16} />
                                Try again
                            </button>
                        </div>
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}

// =====================================
// MESSAGE COMPONENTS
// =====================================

function MessageItem({
    message,
    onFeedback,
    onDetail,
    onShare,
    showCopiedTooltip = false,
    isStreaming = false,
    transactionData,
    onApproveTransaction,
    onRejectTransaction,
    isTransactionProcessing = false,
    selectedAccount,
}: {
    message: MCPMessage;
    onFeedback?: (messageId: string, messageContent: string) => void;
    onDetail?: (messageId: string, messageContent: string, metadata?: any) => void;
    onShare?: (query: string, messageId: string) => void;
    showCopiedTooltip?: boolean;
    isStreaming?: boolean;
    transactionData?: any;
    onApproveTransaction?: (selectedValidator?: any) => void;
    onRejectTransaction?: () => void;
    isTransactionProcessing?: boolean;
    selectedAccount?: any;
}) {
    const isUser = message.role === 'user';
    const isAssistant = message.role === 'assistant';
    const hasTransaction = transactionData && message.metadata?.transaction_data;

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
                                {isUser ? 'You' : 'TAOApp Savant'}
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

                        {/* Inline Transaction Confirmation - Mobile */}
                        {hasTransaction && onApproveTransaction && onRejectTransaction && (
                            <PortfolioProvider initialColdkey={selectedAccount?.address}>
                                <TransactionConfirmationDialog
                                    transactionData={transactionData}
                                    onApprove={onApproveTransaction}
                                    onReject={onRejectTransaction}
                                    isProcessing={isTransactionProcessing}
                                />
                            </PortfolioProvider>
                        )}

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
                                    {isUser ? 'You' : 'TAOApp Savant'}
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

                            {/* Inline Transaction Confirmation - Desktop */}
                            {hasTransaction && onApproveTransaction && onRejectTransaction && (
                                <PortfolioProvider initialColdkey={selectedAccount?.address}>
                                    <TransactionConfirmationDialog
                                        transactionData={transactionData}
                                        onApprove={onApproveTransaction}
                                        onReject={onRejectTransaction}
                                        isProcessing={isTransactionProcessing}
                                    />
                                </PortfolioProvider>
                            )}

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

function MessageList({
    messages,
    isLoading,
    error,
    onRetry,
    onFeedback,
    onDetail,
    onShare,
    copiedMessageId,
    streamingMessageId,
    transactionMessageId,
    transactionData,
    onApproveTransaction,
    onRejectTransaction,
    isTransactionProcessing,
    selectedAccount,
    streamingProgress,
}: {
    messages: MCPMessage[];
    isLoading?: boolean;
    error?: string | null;
    onRetry?: () => void;
    onFeedback?: (messageId: string, messageContent: string) => void;
    onDetail?: (messageId: string, messageContent: string, metadata?: any) => void;
    onShare?: (query: string, messageId: string) => void;
    copiedMessageId?: string | null;
    streamingMessageId?: string;
    transactionMessageId?: string;
    transactionData?: any;
    onApproveTransaction?: (selectedValidator?: any) => void;
    onRejectTransaction?: () => void;
    isTransactionProcessing?: boolean;
    selectedAccount?: any;
    streamingProgress?: {
        isVisible: boolean;
        message: string;
        type: string;
    };
}) {
    const messagesEndRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages, isLoading, streamingProgress]);

    return (
        <div className="flex h-full flex-col">
            <div className="flex-grow overflow-y-auto">
                <div className="space-y-0.5">
                    {messages.map(message => (
                        <MessageItem
                            key={message.id}
                            message={message}
                            onFeedback={onFeedback}
                            onDetail={onDetail}
                            onShare={onShare}
                            showCopiedTooltip={message.id === copiedMessageId}
                            isStreaming={message.id === streamingMessageId}
                            transactionData={
                                message.id === transactionMessageId ? transactionData : undefined
                            }
                            onApproveTransaction={
                                message.id === transactionMessageId
                                    ? onApproveTransaction
                                    : undefined
                            }
                            onRejectTransaction={
                                message.id === transactionMessageId
                                    ? onRejectTransaction
                                    : undefined
                            }
                            isTransactionProcessing={
                                message.id === transactionMessageId
                                    ? isTransactionProcessing
                                    : false
                            }
                            selectedAccount={selectedAccount}
                        />
                    ))}
                    {/* Replace TypingIndicator with StreamingProgressIndicator */}
                    {(isLoading || streamingProgress?.isVisible) && (
                        <StreamingProgressIndicator
                            isVisible={true}
                            currentMessage={streamingProgress?.message || 'Savant is thinking'}
                            updateType={streamingProgress?.type || 'progress'}
                        />
                    )}
                    {error && (
                        <div className="px-4 py-1">
                            <div className="mx-auto max-w-4xl">
                                <ErrorMessage error={error} onRetry={onRetry} />
                            </div>
                        </div>
                    )}
                    <div ref={messagesEndRef} />
                </div>
            </div>
        </div>
    );
}

// =====================================
// SAMPLE QUERIES DATA
// =====================================

export const SAMPLE_QUERIES = [
    'Has there been any unusual trading on SN {netuid} recently?',
    'Summarize recent activity for wallet 5F...',
    'What are the latest X posts about SN {netuid}?',
    'What are the latest GitHub developments for SN {netuid}?',
    'What has the community been discussing about SN {netuid}?',
    "Who've been the major buyers of SN {netuid} this past 24h?",
    'What does Subnet {netuid} do?',
    'What did Chutes tweet recently?',
    'Summarize recent activity for this wallet address...',
    'What has the community been discussing in Lium?',
    'Explain TAO halvings',
    'Explain Root Claims',
    'How does liquidity injection work on chain?',
    'What are subnets?',
];

// =====================================
// SAMPLE QUERIES COMPONENT
// =====================================

interface SampleQueriesProps {
    onSelectQuery: (query: string) => void;
    disabled?: boolean;
    isVisible: boolean;
}

function SampleQueries({ onSelectQuery, disabled = false, isVisible }: SampleQueriesProps) {
    const [selectedQueries, setSelectedQueries] = useState<string[]>([]);

    // Process queries with random netuids
    const processQuery = (query: string) => {
        return query.replace(/{netuid}/g, () => String(Math.floor(Math.random() * 99) + 1));
    };

    // Randomly select 3 queries on mount and when refreshed
    useEffect(() => {
        const shuffled = [...SAMPLE_QUERIES].sort(() => 0.5 - Math.random());
        const processed = shuffled.slice(0, 3).map(processQuery);
        setSelectedQueries(processed);
    }, []);

    // Refresh with new random queries
    const refreshQueries = () => {
        const shuffled = [...SAMPLE_QUERIES].sort(() => 0.5 - Math.random());
        const processed = shuffled.slice(0, 3).map(processQuery);
        setSelectedQueries(processed);
    };

    if (!isVisible || selectedQueries.length === 0) {
        return null;
    }

    return (
        <div className="mb-2 space-y-1.5">
            <div className="flex items-center justify-between">
                <h3 className="text-muted-foreground text-xs font-medium" suppressHydrationWarning>
                    Try asking:
                </h3>
                <button
                    onClick={refreshQueries}
                    disabled={disabled}
                    className="text-muted-foreground hover:text-foreground text-xs transition-colors disabled:opacity-50"
                    title="Show different examples"
                >
                    <FiRefreshCw size={12} />
                </button>
            </div>
            <div className="grid gap-1 sm:grid-cols-1 lg:grid-cols-3">
                {selectedQueries.map((query, index) => (
                    <button
                        key={`${query}-${index}`}
                        onClick={() => onSelectQuery(query)}
                        disabled={disabled}
                        className="border-input bg-background hover:bg-accent hover:text-accent-foreground group rounded-md border px-2 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        <span className="leading-snug">{query}</span>
                    </button>
                ))}
            </div>
        </div>
    );
}

// =====================================
// MESSAGE INPUT COMPONENT
// =====================================

interface MessageInputProps {
    placeholder?: string;
    onSendMessage: (message: string) => void;
    onClearConversation: () => void;
    disabled?: boolean;
    error?: string | null;
    messages?: MCPMessage[];
}

const MessageInput = React.forwardRef<HTMLTextAreaElement, MessageInputProps>(
    (
        {
            placeholder = 'Ask anything about Bittensor...',
            onSendMessage,
            onClearConversation,
            disabled = false,
            error,
            messages = [],
        },
        ref
    ) => {
        const [input, setInput] = useState('');
        const textareaRef = useRef<HTMLTextAreaElement>(null);

        // Combine refs
        React.useImperativeHandle(ref, () => textareaRef.current!);

        // Show sample queries only when:
        // 1. Input is empty and not loading
        // 2. There's only the welcome message (no actual dialogue yet)
        const hasDialogue =
            messages.length > 1 || (messages.length === 1 && messages[0].role === 'user');
        const showSampleQueries = !input.trim() && !disabled && !hasDialogue;

        function handleSubmit(e: React.FormEvent) {
            e.preventDefault();
            if (!input.trim() || disabled) return;

            onSendMessage(input.trim());
            setInput('');

            if (textareaRef.current) {
                textareaRef.current.style.height = 'auto';
            }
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

        // Handle sample query selection
        function handleSelectQuery(query: string) {
            setInput(query);
            // Focus the textarea after setting the query
            setTimeout(() => {
                textareaRef.current?.focus();
            }, 0);
        }

        return (
            <div className="space-y-2">
                {error && <div className="text-destructive text-sm">{error}</div>}

                {/* Sample Queries */}
                <SampleQueries
                    onSelectQuery={handleSelectQuery}
                    disabled={disabled}
                    isVisible={showSampleQueries}
                />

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
                        <div
                            className="text-muted-foreground mt-1 hidden text-xs italic md:block"
                            suppressHydrationWarning
                        >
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
            </div>
        );
    }
);

MessageInput.displayName = 'MessageInput';

// =====================================
// MAIN CHAT INTERFACE
// =====================================

export interface ChatInterfaceHandle {
    submitMessage: (message: string) => void;
    clearMessages: () => void;
    loadMessages?: (messages: MCPMessage[], sessionMemory?: SessionMemoryAPI) => void;
    setSessionId?: (sessionId: string) => void;
}

interface ChatInterfaceProps {
    className?: string;
    initialMessages?: MCPMessage[];
    placeholder?: string;
    conversationId?: string;
    autoSubmitQuery?: string;
    onMessageSent?: (message: MCPMessage) => void;
    onResponseReceived?: (message: MCPMessage) => void;
    onSessionCreated?: (sessionId: string) => void;
}

function ChatInterfaceContent(
    {
        className = '',
        initialMessages = [],
        placeholder = 'Ask anything about Bittensor...',
        conversationId,
        autoSubmitQuery,
        onMessageSent,
        onResponseReceived,
        onSessionCreated,
    }: ChatInterfaceProps,
    ref: React.Ref<ChatInterfaceHandle>
) {
    const { isConnected, selectedAccount, accounts: walletAccounts } = useWallet();
    const { authenticated: isAuthenticated, address: authAddress } = useAuthStatus();
    const [messages, setMessages] = useState<MCPMessage[]>(initialMessages);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saveNotice, setSaveNotice] = useState<string | null>(null);
    const [anonymousId] = useState<string>(() => crypto.randomUUID());
    const [streamingMessageId, setStreamingMessageId] = useState<string | undefined>();
    const messageInputRef = useRef<HTMLTextAreaElement>(null);

    // Ref to track latest messages; avoids stale closures for cross-device continuity
    const messagesRef = useRef<MCPMessage[]>(initialMessages);

    // Ref to store loaded session memory for passing to MCP server (avoids redundant queries)
    const sessionMemoryRef = useRef<SessionMemoryAPI | null>(null);

    // Session state for wallet users
    const [sessionId, setSessionId] = useState<string | null>(null);

    const { api } = useSubtensorApi();

    // Add streaming progress state
    const [streamingProgress, setStreamingProgress] = useState<{
        isVisible: boolean;
        message: string;
        type: string;
    }>({
        isVisible: false,
        message: '',
        type: 'progress',
    });

    const plausible = usePlausible<SubnetSwapEvents & SavantChatEvents>();

    // Feedback state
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

    // Transaction confirmation state
    const [transactionDialog, setTransactionDialog] = useState<{
        isOpen: boolean;
        messageId: string;
        transactionData: any;
        isProcessing: boolean;
    }>({
        isOpen: false,
        messageId: '',
        transactionData: null,
        isProcessing: false,
    });

    const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
    const hasAutoSubmitted = useRef(false);

    // Ref to track pending session creation to prevent race conditions
    const pendingSessionCreation = useRef<Promise<string> | null>(null);

    // =====================================
    // HELPER FUNCTIONS
    // =====================================

    // Get user ID (wallet address or anonymous)
    const getUserId = () => {
        return isConnected && selectedAccount
            ? selectedAccount.address
            : `anonymous-${anonymousId}`;
    };

    // Get or create session safely (prevents race conditions)
    const getOrCreateSession = useCallback(
        async (userQuery: string, sessionMemory?: SessionMemoryAPI): Promise<string> => {
            // Persistence is only available for authenticated users
            if (!isAuthenticated || !authAddress) {
                throw new Error('Not authenticated');
            }
            // If we already have a session ID, return it
            if (sessionId) {
                return sessionId;
            }

            // If there's already a pending session creation, wait for it
            if (pendingSessionCreation.current) {
                return await pendingSessionCreation.current;
            }

            // Create new session and store the promise
            const sessionPromise = (async () => {
                try {
                    const result = await createSessionAction({
                        wallet_address: authAddress,
                        user_query: userQuery,
                        session_memory: sessionMemory,
                    });
                    if (!result.success || !result.data) {
                        throw new Error(result.error || 'Failed to create session');
                    }
                    const newSessionId = result.data.session_id;
                    setSessionId(newSessionId);
                    onSessionCreated?.(newSessionId);
                    console.log(
                        '[Savant] Session created:',
                        newSessionId,
                        sessionMemory ? 'with memory' : ''
                    );
                    return newSessionId;
                } finally {
                    // Clear the pending promise when done
                    pendingSessionCreation.current = null;
                }
            })();

            pendingSessionCreation.current = sessionPromise;
            return await sessionPromise;
        },
        [sessionId, authAddress, onSessionCreated, isAuthenticated]
    );

    // Create welcome message (client-side)
    const createWelcomeMessage = (content?: string): MCPMessage => {
        const defaultContent =
            "Hi! I'm your TAOApp Savant. Ask me about TAO metrics, subnets, or wallets.";

        return {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
            role: 'assistant',
            content: content || defaultContent,
            timestamp: new Date(),
        };
    };

    // Create user message
    const createUserMessage = (content: string): MCPMessage => ({
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
        role: 'user',
        content,
        timestamp: new Date(),
    });

    // Automatic feedback submission for tracking (with blank feedback)
    const handleAutomaticFeedback = async (
        userMessage: MCPMessage,
        assistantMessage: MCPMessage
    ) => {
        try {
            const feedbackData = {
                timestamp: new Date().toISOString(),
                walletAddress: isConnected && selectedAccount ? selectedAccount.address : '',
                userQuery: userMessage.content,
                response: assistantMessage.content,
                toolsUsed: assistantMessage.metadata?.toolsUsed || null,
                paramsUsed: assistantMessage.metadata?.paramsUsed || null,
                modelUsed: assistantMessage.metadata?.modelUsed || 'unknown',
                feedback: '', // Blank feedback for automatic tracking
                sessionMemory: assistantMessage.metadata?.sessionMemory || null,
            };

            // Submit feedback to ClickHouse via TAO API service
            const result = await submitFeedback(feedbackData);

            if (!result.success) {
                console.warn('Failed to submit automatic feedback tracking:', result.message);
            }
        } catch (error) {
            console.warn('Failed to save automatic feedback tracking:', error);
            // Don't throw error for automatic feedback to avoid disrupting user experience
        }
    };

    // =====================================
    // MAIN MESSAGE HANDLER
    // =====================================

    // Send message handler with streaming
    const handleSendMessage = useCallback(
        async (content: string) => {
            if (!content.trim() || isLoading) return;

            // PostHog: Track message sent to Savant AI
            posthog.capture('savant_message_sent', {
                message_length: content.length,
                session_id: sessionId,
            });

            const startTime = Date.now();
            const userMessage = createUserMessage(content);

            // Calculate input tokens (rough approximation: ~4 characters per token)
            const inputTokens = Math.ceil(content.length / 4);

            setMessages(prev => [...prev, userMessage]);
            setIsLoading(true);
            setError(null);
            setStreamingProgress({ isVisible: false, message: '', type: 'progress' });

            onMessageSent?.(userMessage);

            try {
                const userId = getUserId();

                // Create streaming update handler
                const handleStreamingUpdate = (type: string, message: string, data?: any) => {
                    setStreamingProgress({
                        isVisible: true,
                        message,
                        type,
                    });

                    // Hide acknowledgment after 2 seconds, keep progress updates visible
                    if (type === 'acknowledgment') {
                        setTimeout(() => {
                            setStreamingProgress(prev => ({
                                ...prev,
                                isVisible: prev.type === 'acknowledgment' ? false : prev.isVisible,
                            }));
                        }, 2000);
                    }
                };

                let result;
                try {
                    // Build initial_context from loaded messages (last 20) to avoid redundant ClickHouse queries
                    const rollingWindowMessages = messagesRef.current
                        .filter(m => m.role === 'user' || m.role === 'assistant')
                        .slice(-20)
                        .map(m => ({
                            role: m.role === 'assistant' ? 'savant' : m.role,
                            content: m.content,
                        }));

                    // Create the request with initial_context
                    const request = {
                        query: content,
                        user_id: userId,
                        session_id: sessionId || undefined,
                        initial_context: {
                            messages: rollingWindowMessages,
                            session_memory: sessionMemoryRef.current || undefined,
                        },
                    };

                    // Use client-side streaming
                    const streamResult = await streamChatMessage(request, handleStreamingUpdate);

                    if (streamResult.success && streamResult.data) {
                        // Convert MCPMessage to expected format
                        result = {
                            success: true,
                            data: {
                                response: streamResult.data.content,
                                metadata: streamResult.data.metadata,
                            },
                        };
                    } else {
                        throw new Error(streamResult.error?.message || 'Streaming failed');
                    }
                } catch (streamingError) {
                    console.warn(
                        '[DEBUG] Client-side streaming failed, falling back to server action:',
                        streamingError
                    );
                    // Fallback to regular server action if streaming fails
                    result = await sendMessageAction(userId, content);
                }

                if (result.success && result.data) {
                    const responseTime = Date.now() - startTime;
                    const outputTokens = Math.ceil(result.data.response.length / 4);

                    // Track prompt analytics
                    plausible('prompt', {
                        props: {
                            input_tokens: inputTokens,
                            output_tokens: outputTokens,
                            response_time_ms: responseTime,
                        },
                    });
                    posthog.capture('savant_prompt_completed', {
                        input_tokens: inputTokens,
                        output_tokens: outputTokens,
                        response_time_ms: responseTime,
                    });

                    const assistantMessage: MCPMessage = {
                        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
                        role: 'assistant',
                        content: result.data.response,
                        timestamp: new Date(),
                        metadata: result.data.metadata,
                    };

                    // Update session memory ref with latest from response for next request
                    if (result.data.metadata?.sessionMemory) {
                        const mem = result.data.metadata.sessionMemory;
                        sessionMemoryRef.current = {
                            entities: mem.entities,
                            summary: mem.summary,
                            turn_count: mem.turnCount,
                            last_summary_turn: mem.lastSummaryTurn,
                        };
                    }

                    setMessages(prev => [...prev, assistantMessage]);

                    // Check if this is a transaction request
                    if (result.data?.metadata?.transaction_data) {
                        // Set up transaction state for inline confirmation
                        setTransactionDialog({
                            isOpen: true,
                            messageId: assistantMessage.id,
                            transactionData: result.data.metadata.transaction_data,
                            isProcessing: false,
                        });
                    } else {
                        // Start streaming effect for regular messages
                        setStreamingMessageId(assistantMessage.id);

                        // Clear streaming after animation completes (estimated time)
                        const streamingDuration = Math.max(
                            result.data.response.length * TYPEWRITER_SPEED,
                            1000
                        );
                        setTimeout(() => {
                            setStreamingMessageId(undefined);
                            // Clear streaming progress when streaming completes
                            // setStreamingProgress({ isVisible: false, message: '', type: 'progress' });
                            // Focus the input after streaming completes
                            setTimeout(() => {
                                messageInputRef.current?.focus();
                            }, 100);
                        }, streamingDuration);
                    }

                    onResponseReceived?.(assistantMessage);

                    // Save messages to session for authenticated users
                    if (isAuthenticated && authAddress) {
                        try {
                            // Get or create a session with latest session memory if needed
                            const currentSessionId = await getOrCreateSession(
                                userMessage.content,
                                sessionMemoryRef.current || undefined
                            );
                            if (!currentSessionId) {
                                setSaveNotice(
                                    "We couldn't save this conversation. Please try again."
                                );
                                // Skip saving but continue with the flow (e.g., feedback submission)
                            }

                            // Save user message
                            if (currentSessionId) {
                                const userSave = await addMessageAction({
                                    session_id: currentSessionId,
                                    wallet_address: authAddress,
                                    content: userMessage.content,
                                    role: 'user',
                                });
                                if (!userSave.success) {
                                    console.warn(
                                        '[Savant] Failed to save user message:',
                                        userSave.error
                                    );
                                }

                                // Save assistant message
                                const assistantSave = await addMessageAction({
                                    session_id: currentSessionId,
                                    wallet_address: authAddress,
                                    content: assistantMessage.content,
                                    role: 'assistant',
                                    model_used: assistantMessage.metadata?.modelUsed || '',
                                    tools_used: assistantMessage.metadata?.toolsUsed || [],
                                    params_used: assistantMessage.metadata?.paramsUsed || [],
                                });
                                if (!assistantSave.success) {
                                    console.warn(
                                        '[Savant] Failed to save assistant message:',
                                        assistantSave.error
                                    );
                                }
                            }

                            console.log('[Savant] Messages saved to session:', currentSessionId);
                        } catch (error) {
                            console.error('[Savant] Error saving messages to session:', error);
                            setSaveNotice('We couldn’t save this conversation. Please try again.');
                            // Do not clear an existing valid session or abort the rest of the flow
                        }
                    }

                    // Automatic feedback submission for tracking (with blank feedback)
                    handleAutomaticFeedback(userMessage, assistantMessage);
                } else {
                    throw new Error(
                        typeof result.error === 'string'
                            ? result.error
                            : 'Failed to get response from assistant'
                    );
                }
            } catch (err) {
                console.error('Error sending message:', err);
                setError(err instanceof Error ? err.message : 'An unknown error occurred');
            } finally {
                setIsLoading(false);
                setStreamingProgress({ isVisible: false, message: '', type: 'progress' });
                // // Only clear streaming progress if not already visible from streaming updates
                // setTimeout(() => {
                //     setStreamingProgress({ isVisible: false, message: '', type: 'progress' });
                // }, 100);
            }
        },
        [
            isLoading,
            messages,
            isConnected,
            selectedAccount,
            anonymousId,
            sessionId,
            onMessageSent,
            onResponseReceived,
            plausible,
            getOrCreateSession,
        ]
    );

    // =====================================
    // HOOKS
    // =====================================

    // Expose imperative handle for external control
    useImperativeHandle(
        ref,
        () => ({
            submitMessage: (message: string) => {
                handleSendMessage(message);
            },
            clearMessages: () => {
                const welcomeMsg = createWelcomeMessage();
                messagesRef.current = [welcomeMsg];
                sessionMemoryRef.current = null; // Clear session memory on new chat
                setMessages([welcomeMsg]);
                setSessionId(null);
                setSaveNotice(null);
                pendingSessionCreation.current = null;
            },
            loadMessages: (loadedMessages: MCPMessage[], sessionMemory?: SessionMemoryAPI) => {
                // Update ref immediately to avoid stale closures; critical for cross-device continuity
                messagesRef.current = loadedMessages;
                // Store session memory for passing to MCP server
                sessionMemoryRef.current = sessionMemory || null;
                setMessages(loadedMessages);
            },
            setSessionId: (id: string) => {
                setSessionId(id);
            },
        }),
        [handleSendMessage]
    );

    // Keep messagesRef in sync with state to ensure handleSendMessage always has latest messages
    useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    // Initialize with welcome message if no initial messages
    useEffect(() => {
        if (initialMessages.length === 0 && messages.length === 0) {
            const welcomeMessage = createWelcomeMessage();
            setMessages([welcomeMessage]);
        }
    }, [initialMessages.length, messages.length]);

    // Clear session when wallet disconnects (but don't auto-create on connect)
    useEffect(() => {
        if (!isConnected && sessionId) {
            // Wallet disconnected - clear session
            setSessionId(null);
            pendingSessionCreation.current = null;
            console.log('[Savant] Session cleared (wallet disconnected)');
        }
    }, [isConnected, sessionId]);

    // Reset auto-submit flag when query changes
    useEffect(() => {
        if (autoSubmitQuery) {
            hasAutoSubmitted.current = false;
        }
    }, [autoSubmitQuery]);

    // Handle auto-submit query from URL
    useEffect(() => {
        if (autoSubmitQuery && !isLoading && messages.length > 0 && !hasAutoSubmitted.current) {
            hasAutoSubmitted.current = true;
            // Small delay to ensure component is ready
            const timer = setTimeout(() => {
                handleSendMessage(autoSubmitQuery);
            }, 100);

            return () => clearTimeout(timer);
        }
    }, [autoSubmitQuery, messages.length, isLoading, handleSendMessage]);

    // =====================================
    // OTHER HANDLERS
    // =====================================

    // Handle feedback submission
    const handleFeedbackSubmit = async (messageId: string, feedback: string) => {
        try {
            // Find the assistant message and the user query that prompted it
            const assistantMessage = messages.find(m => m.id === messageId);
            const assistantIndex = messages.findIndex(m => m.id === messageId);
            const userMessage = assistantIndex > 0 ? messages[assistantIndex - 1] : null;

            const feedbackData = {
                timestamp: new Date().toISOString(),
                walletAddress: isConnected && selectedAccount ? selectedAccount.address : '',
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

            console.log('Feedback submitted successfully:', result.message);
        } catch (error) {
            console.error('Failed to save feedback:', error);
            throw error; // Re-throw to show error in dialog
        }
    };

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

    // Handle transaction approval
    const handleApproveTransaction = async (polkadotPayload: PolkadotPayload) => {
        if (!polkadotPayload || !selectedAccount || !api) {
            return;
        }

        const txData = transactionDialog.transactionData;

        setTransactionDialog(prev => ({ ...prev, isProcessing: true }));

        try {
            // Extract transaction parameters from the MCP transaction data
            const operation = polkadotPayload.operation;
            const hotkey = polkadotPayload.params.hotkey || txData.validator_info?.hotkey;
            const netuid = polkadotPayload.params.netuid;
            const amountTao = polkadotPayload.params.amount;
            const limitPriceTao =
                polkadotPayload.params.limitPrice > 0
                    ? polkadotPayload.params.limitPrice
                    : (() => {
                          // Calculate limit price with 0.5% slippage if not provided
                          const slippageMultiplier =
                              operation.toLowerCase() === 'stake' ? 1.005 : 0.995; // 0.5% slippage up for buying, down for selling
                          return Number(amountTao) * Number(slippageMultiplier);
                      })();
            const allowPartial = polkadotPayload.params.allowPartial || false;

            // Create transaction options with status tracking
            let currentStatus = '';
            const txOptions = {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: (status: string, message?: string) => {
                    currentStatus = status;

                    // Update the transaction dialog with current status
                    if (status === 'preparing') {
                        // Keep processing state
                    } else if (status === 'signing') {
                        // Show signing status in dialog
                    } else if (status === 'broadcasting') {
                        // Show broadcasting status
                    } else if (status === 'finalized') {
                        // Transaction completed successfully
                    } else if (status === 'error') {
                        // Error will be handled in catch block
                    }
                },
            };

            let txHash: string;

            // Execute the appropriate transaction based on operation type
            if (operation === 'stake') {
                txHash = await stake(
                    api,
                    hotkey,
                    netuid,
                    amountTao,
                    taoToRao(limitPriceTao),
                    allowPartial,
                    txOptions
                );

                plausible('stake', {
                    props: {
                        subnet_id: netuid,
                        amount: amountTao,
                        validator_hotkey: hotkey,
                    },
                });
            } else if (operation === 'unstake') {
                txHash = await unstake(
                    api,
                    hotkey,
                    netuid,
                    amountTao,
                    limitPriceTao.toString(),
                    allowPartial,
                    txOptions
                );

                plausible('unstake', {
                    props: {
                        subnet_id: netuid,
                        amount: amountTao,
                        validator_hotkey: hotkey,
                        price: txData.subnet_info?.current_price,
                    },
                });
            } else {
                throw new Error(`Unsupported operation: ${operation}`);
            }

            // Add success message to chat
            const successMessage: MCPMessage = {
                id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
                role: 'assistant',
                content: `✅ **Transaction Successful!**\n\nYour ${operation} transaction has been executed successfully.\n\n**Details:**\n- Operation: ${operation}\n- Subnet: SN${netuid} - ${txData.subnet_info?.name || 'Unknown'}\n- Amount: ${amountTao} ${polkadotPayload.operation === 'unstake' ? txData.subnet_info?.symbol || 'Alpha' : 'TAO'}\n- Transaction Hash: \`${txHash}\``,
                timestamp: new Date(),
                metadata: {
                    transactionHash: txHash,
                    transactionStatus: 'success',
                },
            };

            setMessages(prev => [...prev, successMessage]);

            // Close dialog
            setTransactionDialog({
                isOpen: false,
                messageId: '',
                transactionData: null,
                isProcessing: false,
            });
        } catch (error) {
            console.error('Transaction failed:', error);

            // Add error message to chat
            const errorMessage: MCPMessage = {
                id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
                role: 'assistant',
                content: `❌ **Transaction Failed**\n\nSorry, your transaction could not be completed.\n\n**Error:** ${error instanceof Error ? error.message : 'Unknown error occurred'}\n\nPlease check your wallet connection and try again.`,
                timestamp: new Date(),
                metadata: {
                    transactionStatus: 'failed',
                    error: error instanceof Error ? error.message : 'Unknown error',
                },
            };

            setMessages(prev => [...prev, errorMessage]);

            setTransactionDialog(prev => ({ ...prev, isProcessing: false }));
        }
    };

    // Handle transaction rejection
    const handleRejectTransaction = () => {
        // Add rejection message to chat
        const rejectionMessage: MCPMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
            role: 'assistant',
            content: `Transaction cancelled by user. Let me know if you'd like to try again or if you have any questions!`,
            timestamp: new Date(),
        };

        setMessages(prev => [...prev, rejectionMessage]);

        // Close dialog
        setTransactionDialog({
            isOpen: false,
            messageId: '',
            transactionData: null,
            isProcessing: false,
        });
    };

    // Clear conversation handler
    async function handleClearConversation() {
        try {
            const userId = getUserId();
            const result = await clearConversationAction(userId);

            if (result.success) {
                const welcomeMessage = createWelcomeMessage(
                    'Conversation cleared. How can I help you today? I can remember our new conversation as we chat.'
                );
                setMessages([welcomeMessage]);
                setError(null);
            } else {
                setError(result.error || 'Failed to clear conversation');
            }
        } catch (err) {
            console.error('Error clearing conversation:', err);
            setError(err instanceof Error ? err.message : 'Failed to clear conversation');
        }
    }

    // Retry last message
    function handleRetry() {
        setError(null);
        const lastUserMessage = [...messages].reverse().find(m => m.role === 'user');
        if (lastUserMessage) {
            handleSendMessage(lastUserMessage.content);
        }
    }

    // Handle sharing a query
    const handleShareQuery = async (query: string, messageId: string) => {
        const encodedQuery = encodeURIComponent(query);
        const shareUrl = `${window.location.origin}/savant?q=${encodedQuery}`;

        try {
            await navigator.clipboard.writeText(shareUrl);

            setCopiedMessageId(messageId);
            setTimeout(() => {
                setCopiedMessageId(null);
            }, 2000);
        } catch (error) {
            console.error('Failed to copy to clipboard:', error);
        }

        if (navigator.share) {
            try {
                await navigator.share({
                    title: 'TAOApp Savant',
                    text: query,
                    url: shareUrl,
                });
                return;
            } catch (error) {
                // User cancelled or share failed, fall through to clipboard
                if ((error as Error).name !== 'AbortError') {
                    console.warn('Native share failed:', error);
                }
            }
        }
    };

    // Welcome state: empty messages OR only one assistant welcome message
    const isWelcomeState =
        messages.length === 0 || (messages.length === 1 && messages[0].role === 'assistant');

    // Client-only welcome greeting to avoid hydration mismatch
    // (Date/Math.random differ between server and client renders)
    const [welcomeGreeting, setWelcomeGreeting] = useState('');

    useEffect(() => {
        if (!isWelcomeState) return;

        const hour = new Date().getHours();
        const greetings = {
            lateNight: ['Burning the midnight oil?', 'Late-night staking session?'],
            earlyMorning: ['Early bird catches the alpha.'],
            morning: [
                'What subnet catches your eye today?',
                'Checking your coldkeys this morning?',
                'Ready to hunt for some alpha?',
            ],
            afternoon: [
                'Analyzing subnet performance?',
                'Looking for new TAO trading opportunities?',
            ],
            evening: ['Evening subnet analysis session?', 'Winding down or gearing up?'],
            night: ['Night owl mode activated.', 'Which subnet shall we uncover tonight?'],
        };

        let pool;
        if (hour >= 0 && hour < 5) pool = greetings.lateNight;
        else if (hour >= 5 && hour < 9) pool = greetings.earlyMorning;
        else if (hour >= 9 && hour < 12) pool = greetings.morning;
        else if (hour >= 12 && hour < 17) pool = greetings.afternoon;
        else if (hour >= 17 && hour < 21) pool = greetings.evening;
        else pool = greetings.night;

        setWelcomeGreeting(pool[Math.floor(Math.random() * pool.length)]);
    }, [isWelcomeState]);

    return (
        <div className={`flex h-full flex-col ${className}`}>
            {isWelcomeState && !isLoading ? (
                <div className="flex flex-1 flex-col items-center justify-center px-4">
                    <div className="w-full max-w-2xl space-y-8">
                        <div className="space-y-3 text-center">
                            <h2 className="from-foreground to-foreground/70 bg-gradient-to-r bg-clip-text text-xl font-bold md:text-3xl">
                                {welcomeGreeting}
                            </h2>
                        </div>

                        <div className="w-full">
                            <MessageInput
                                ref={messageInputRef}
                                placeholder={placeholder}
                                onSendMessage={handleSendMessage}
                                onClearConversation={handleClearConversation}
                                disabled={isLoading}
                                error={error}
                                messages={messages}
                            />
                        </div>
                    </div>
                </div>
            ) : (
                <>
                    <div className="flex-grow overflow-hidden">
                        <MessageList
                            messages={messages}
                            isLoading={isLoading}
                            error={error}
                            onRetry={handleRetry}
                            onFeedback={handleOpenFeedback}
                            onDetail={handleOpenDetail}
                            onShare={handleShareQuery}
                            copiedMessageId={copiedMessageId}
                            streamingMessageId={streamingMessageId}
                            transactionMessageId={transactionDialog.messageId}
                            transactionData={transactionDialog.transactionData}
                            onApproveTransaction={
                                transactionDialog.isOpen ? handleApproveTransaction : undefined
                            }
                            onRejectTransaction={
                                transactionDialog.isOpen ? handleRejectTransaction : undefined
                            }
                            isTransactionProcessing={transactionDialog.isProcessing}
                            selectedAccount={selectedAccount}
                            streamingProgress={streamingProgress}
                        />
                    </div>
                    {saveNotice && (
                        <div className="mx-4 mb-2 rounded-md border border-amber-600/50 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                            <div className="mx-auto flex max-w-4xl items-start justify-between gap-2">
                                <span>{saveNotice}</span>
                                <button
                                    className="text-amber-900/70 hover:text-amber-950"
                                    onClick={() => setSaveNotice(null)}
                                    aria-label="Dismiss notice"
                                >
                                    ×
                                </button>
                            </div>
                        </div>
                    )}
                    <div className="border-border flex-none border-t px-4 py-3">
                        <div className="mx-auto max-w-4xl">
                            <MessageInput
                                ref={messageInputRef}
                                placeholder={placeholder}
                                onSendMessage={handleSendMessage}
                                onClearConversation={handleClearConversation}
                                disabled={isLoading}
                                error={error}
                                messages={messages}
                            />
                        </div>
                    </div>
                </>
            )}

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

// Wrap with forwardRef to expose imperative handle
const ChatInterfaceContentWithRef = forwardRef(ChatInterfaceContent);

function ChatInterfaceLoader() {
    return (
        <div className="flex h-full items-center justify-center">
            <LoadingSpinner message="Loading chat interface..." />
        </div>
    );
}

export const ChatInterface = forwardRef<ChatInterfaceHandle, ChatInterfaceProps>((props, ref) => {
    return (
        <ErrorBoundary>
            <Suspense fallback={<ChatInterfaceLoader />}>
                <ChatInterfaceContentWithRef {...props} ref={ref} />
            </Suspense>
        </ErrorBoundary>
    );
});

ChatInterface.displayName = 'ChatInterface';
