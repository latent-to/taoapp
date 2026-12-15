'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import posthog from 'posthog-js';
import { ChatInterface, ChatInterfaceHandle } from './chat-interface';
import { SessionHistory, SessionHistoryHandle } from './session-history';
import { ChangelogDialog } from './changelog-dialog';
import { FiSidebar, FiShare2, FiCheck, FiX, FiLoader } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { usePlausible } from 'next-plausible';
import { SavantChatEvents } from '@/types/analytics';
import { getMessagesAction, createShareLinkAction } from '../actions';
import { useAuthStatus } from '@/hooks/use-auth-status';
import { useWallet } from '@/context/wallet-context';
import { AuthCta } from './auth-cta';
import { MCPMessage } from '@/lib/mcp-types';

interface SavantPageClientProps {
    autoSubmitQuery?: string;
}

export function SavantPageClient({ autoSubmitQuery }: SavantPageClientProps) {
    const { authenticated, address: authAddress, refresh: refreshAuth } = useAuthStatus();
    const { isConnected, selectedAccount } = useWallet();
    const connectedAddress = selectedAccount?.address;

    // Detect wallet/auth address mismatch (connected wallet differs from signed-in wallet)
    const hasMismatch =
        Boolean(authenticated) &&
        Boolean(isConnected) &&
        Boolean(connectedAddress) &&
        Boolean(authAddress) &&
        connectedAddress !== authAddress;

    // Only treat the session as active when authenticated AND no mismatch
    const isActiveSession = authenticated && !hasMismatch;

    const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
    const [showSidebar, setShowSidebar] = useState(true);
    const [shareToast, setShareToast] = useState<{
        show: boolean;
        message: string;
        type: 'success' | 'error';
    }>({ show: false, message: '', type: 'success' });
    const [isSharing, setIsSharing] = useState(false);
    const chatRef = useRef<ChatInterfaceHandle>(null);
    const sessionHistoryRef = useRef<SessionHistoryHandle>(null);
    const plausible = usePlausible<SavantChatEvents>();

    // Re-check auth status when wallet disconnects so the UI updates without a page reload
    const prevConnected = useRef(isConnected);
    useEffect(() => {
        if (prevConnected.current && !isConnected) {
            // Wallet was just disconnected — wait for /api/auth/logout to clear the cookie
            const timer = setTimeout(() => refreshAuth(), 300);
            return () => clearTimeout(timer);
        }
        prevConnected.current = isConnected;
    }, [isConnected, refreshAuth]);

    // When wallet/auth mismatch is detected, clear the current chat and session
    // so the user doesn't see another account's conversation history
    useEffect(() => {
        if (hasMismatch) {
            setCurrentSessionId(null);
            chatRef.current?.clearMessages();
            console.log('[Savant] Session cleared (wallet/auth mismatch)');
        }
    }, [hasMismatch]);

    const handleSelectSession = useCallback(
        async (sessionId: string) => {
            if (!authenticated || !authAddress) return;

            setCurrentSessionId(sessionId);
            console.log('[Savant] Loading session:', sessionId);

            try {
                const result = await getMessagesAction({ session_id: sessionId });
                const messages = result.success ? result.data?.messages || [] : [];
                const sessionMemory = result.success ? result.data?.session_memory : undefined;

                // Convert to MCPMessage format
                const mcpMessages = messages.map(msg => ({
                    id: msg.message_id,
                    role: msg.role,
                    content: msg.content,
                    timestamp: new Date(msg.timestamp),
                    metadata: {
                        modelUsed: msg.model_used,
                        toolsUsed: msg.tools_used || undefined,
                        paramsUsed: msg.params_used as JSON[] | undefined,
                    },
                }));

                // Load messages and session memory into chat interface
                chatRef.current?.loadMessages?.(mcpMessages as MCPMessage[], sessionMemory);
                chatRef.current?.setSessionId?.(sessionId);
                console.log(
                    '[Savant] Loaded',
                    messages.length,
                    'messages',
                    sessionMemory ? '(with session memory)' : ''
                );
            } catch (error) {
                console.error('[Savant] Error loading session:', error);
            }
        },
        [authenticated, authAddress]
    );

    const handleNewChat = useCallback(() => {
        setCurrentSessionId(null);
        chatRef.current?.clearMessages();
        console.log('[Savant] Starting new chat');
    }, []);

    const handleSessionCreated = useCallback((sessionId: string) => {
        setCurrentSessionId(sessionId);
        // PostHog: Track new Savant session started
        posthog.capture('savant_session_started', {
            session_id: sessionId,
        });
        // Refresh session history to show the new session
        sessionHistoryRef.current?.refreshSessions();
    }, []);

    const handleShareConversation = async () => {
        if (!authenticated || !currentSessionId) {
            setShareToast({
                show: true,
                message: 'Please start a conversation first',
                type: 'error',
            });
            setTimeout(() => setShareToast(t => ({ ...t, show: false })), 3000);
            return;
        }

        setIsSharing(true);

        // Step 1: Create the share link
        let shareUrl: string;
        try {
            const result = await createShareLinkAction({ session_id: currentSessionId });
            if (!result.success || !result.data) {
                throw new Error(result.error || 'Failed to create share link');
            }
            const origin = window.location.origin.replace('0.0.0.0', 'localhost');
            shareUrl = `${origin}/savant/share/${result.data.share_id}`;
        } catch (err) {
            console.error('Failed to create share link:', err);
            setShareToast({ show: true, message: 'Failed to create share link', type: 'error' });
            setTimeout(() => setShareToast(t => ({ ...t, show: false })), 3000);
            setIsSharing(false);
            return;
        }

        // Step 2: Copy to clipboard (separate error handling)
        let clipboardSuccess = false;
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(shareUrl);
                clipboardSuccess = true;
            } else {
                const textArea = document.createElement('textarea');
                textArea.value = shareUrl;
                textArea.style.position = 'fixed';
                textArea.style.left = '-999999px';
                document.body.appendChild(textArea);
                textArea.select();
                clipboardSuccess = document.execCommand('copy');
                textArea.remove();
            }
        } catch (err) {
            console.error('Failed to copy to clipboard:', err);
        }

        plausible('savant_share_created', { props: {} });
        posthog.capture('savant_share_created', {});

        if (clipboardSuccess) {
            setShareToast({ show: true, message: 'Link copied to clipboard!', type: 'success' });
        } else {
            // Share was created but clipboard failed - show the URL so user can copy manually
            setShareToast({
                show: true,
                message: `Share created! Copy: ${shareUrl}`,
                type: 'success',
            });
        }
        setTimeout(
            () => setShareToast(t => ({ ...t, show: false })),
            clipboardSuccess ? 3000 : 8000
        );
        setIsSharing(false);
    };

    return (
        <>
            {/* Toast Notification */}
            {shareToast.show && (
                <div className="animate-in fade-in slide-in-from-top-2 fixed top-4 left-1/2 z-50 -translate-x-1/2 duration-200">
                    <div
                        className={`flex items-center gap-3 rounded-full px-4 py-2.5 shadow-lg ${
                            shareToast.type === 'success'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-red-600 text-white'
                        }`}
                    >
                        {shareToast.type === 'success' ? (
                            <FiCheck className="size-icon-sm" />
                        ) : (
                            <FiX className="size-icon-sm" />
                        )}
                        <span className="text-sm font-medium">{shareToast.message}</span>
                    </div>
                </div>
            )}

            <div className="flex-none px-4 pt-2 pb-4">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        {isActiveSession && (
                            <Button
                                onClick={() => setShowSidebar(!showSidebar)}
                                size="sm"
                                variant="ghost"
                                className="h-8 w-8 p-0"
                                title={showSidebar ? 'Hide history' : 'Show history'}
                            >
                                <FiSidebar className="size-icon-md" />
                            </Button>
                        )}
                        <h2 className="hidden text-2xl font-bold md:block" suppressHydrationWarning>
                            TAOApp Savant
                        </h2>
                        <h3 className="text-xl font-bold md:hidden" suppressHydrationWarning>
                            TAOApp Savant
                        </h3>
                    </div>
                    <div className="flex items-center gap-2">
                        {isActiveSession && currentSessionId && (
                            <Button
                                onClick={handleShareConversation}
                                size="sm"
                                variant="ghost"
                                className="h-8 gap-1.5 px-3"
                                title="Share conversation"
                                disabled={isSharing}
                            >
                                {isSharing ? (
                                    <FiLoader className="size-icon-md animate-spin" />
                                ) : (
                                    <FiShare2 className="size-icon-md" />
                                )}
                                <span className="hidden md:inline" suppressHydrationWarning>
                                    {isSharing ? 'Sharing...' : 'Share'}
                                </span>
                            </Button>
                        )}
                        <ChangelogDialog />
                    </div>
                </div>
            </div>

            {/* Auth CTA for saving sessions */}
            <AuthCta />

            <div className="flex flex-1 overflow-hidden">
                {/* Session History Sidebar */}
                {isActiveSession && showSidebar && (
                    <div className="border-border ml-0 hidden w-72 flex-shrink-0 border-r pl-0 md:block">
                        <SessionHistory
                            ref={sessionHistoryRef}
                            currentSessionId={currentSessionId}
                            onSelectSession={handleSelectSession}
                            onNewChat={handleNewChat}
                        />
                    </div>
                )}

                {/* Main Chat Area */}
                <div className="flex-1 overflow-hidden">
                    <ChatInterface
                        ref={chatRef}
                        autoSubmitQuery={autoSubmitQuery}
                        onSessionCreated={handleSessionCreated}
                    />
                </div>
            </div>
        </>
    );
}
