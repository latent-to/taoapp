import { useEffect, useState, forwardRef, useImperativeHandle } from 'react';
import { FiMessageSquare, FiPlus, FiClock, FiTrash2 } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { listSessionsAction, deleteSessionAction } from '../actions';
import { MCPSession } from '@/types';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useAuthStatus } from '@/hooks/use-auth-status';
import { parseUtc } from '@/lib/format-date';

export interface SessionHistoryHandle {
    refreshSessions: () => void;
}

interface SessionHistoryProps {
    currentSessionId: string | null;
    onSelectSession: (sessionId: string) => void;
    onNewChat: () => void;
}

const EmptyState = ({ message }: { message: string }) => (
    <div className="flex h-full flex-col items-center justify-center px-4 py-6 text-center">
        <div className="bg-surface mb-2 rounded-full p-2.5">
            <FiMessageSquare className="text-muted-foreground h-5 w-5" />
        </div>
        <p className="text-muted-foreground text-xs">{message}</p>
    </div>
);

export const SessionHistory = forwardRef<SessionHistoryHandle, SessionHistoryProps>(
    ({ currentSessionId, onSelectSession, onNewChat }, ref) => {
        const { authenticated } = useAuthStatus();
        const [sessions, setSessions] = useState<MCPSession[]>([]);
        const [isLoading, setIsLoading] = useState(false);
        const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);

        useEffect(() => {
            if (authenticated) {
                loadSessions();
            } else {
                setSessions([]);
            }
        }, [authenticated]);

        const loadSessions = async () => {
            if (!authenticated) return;

            setIsLoading(true);
            try {
                const result = await listSessionsAction();
                setSessions(result.success ? result.data?.sessions || [] : []);
            } catch (error) {
                console.error('[SessionHistory] Error loading sessions:', error);
                setSessions([]);
            } finally {
                setIsLoading(false);
            }
        };

        const handleDeleteSession = async (sessionId: string, e: React.MouseEvent) => {
            e.stopPropagation(); // Prevent triggering session selection

            if (!authenticated) return;
            if (!confirm('Delete this conversation? This cannot be undone.')) return;

            setDeletingSessionId(sessionId);
            try {
                const result = await deleteSessionAction({
                    session_id: sessionId,
                });
                if (!result.success) throw new Error(result.error || 'Delete failed');

                // Remove from local state
                setSessions(prev => prev.filter(s => s.session_id !== sessionId));

                // If the deleted session was selected, trigger new chat
                if (currentSessionId === sessionId) {
                    onNewChat();
                }
            } catch (error) {
                console.error('[SessionHistory] Error deleting session:', error);
                alert('Failed to delete conversation. Please try again.');
            } finally {
                setDeletingSessionId(null);
            }
        };

        useImperativeHandle(ref, () => ({
            refreshSessions: loadSessions,
        }));

        const formatDate = (dateString: string) => {
            const date = parseUtc(dateString);
            const now = new Date();
            const diffMs = now.getTime() - date.getTime();
            const diffMins = Math.floor(diffMs / 60000);
            const diffHours = Math.floor(diffMs / 3600000);
            const diffDays = Math.floor(diffMs / 86400000);

            if (diffMins < 1) return 'Just now';
            if (diffMins < 60) return `${diffMins}m ago`;
            if (diffHours < 24) return `${diffHours}h ago`;
            if (diffDays < 7) return `${diffDays}d ago`;
            return date.toLocaleDateString();
        };

        if (!authenticated) {
            return <EmptyState message="Sign in to save and manage your chat history" />;
        }

        return (
            <div className="bg-background flex h-full flex-col">
                <div className="border-border flex items-center justify-between border-b px-3 py-2.5">
                    <h3 className="text-sm font-semibold">Chats</h3>
                    <Button
                        onClick={onNewChat}
                        size="sm"
                        variant="ghost"
                        className="hover:bg-interactive-hover h-7 gap-1.5 px-2.5"
                        title="Start a new chat"
                    >
                        <FiPlus className="size-icon-md" />
                        <span className="text-xs font-medium">New</span>
                    </Button>
                </div>

                <ScrollArea className="flex-1">
                    {isLoading ? (
                        <div className="flex flex-col items-center justify-center px-4 py-8">
                            <LoadingSpinner message="Loading chat history..." size="sm" />
                        </div>
                    ) : sessions.length === 0 ? (
                        <EmptyState message="No chats yet. Start a new conversation to get started!" />
                    ) : (
                        <div className="space-y-1 pt-1 pr-1 pb-1">
                            {sessions.map(session => {
                                const isSelected = currentSessionId === session.session_id;
                                return (
                                    <div
                                        key={session.session_id}
                                        onClick={() => onSelectSession(session.session_id)}
                                        className={`group relative mx-0 h-auto w-full cursor-pointer overflow-hidden rounded-md px-2 py-2 text-left transition-all duration-300 ${
                                            isSelected
                                                ? 'before:absolute before:top-0 before:left-0 before:h-full before:w-1 before:bg-gradient-to-b before:from-[#d3e5ff] before:via-[#b6ccff] before:to-[#9beeff] before:content-[""]'
                                                : 'hover:bg-accent/50 hover:shadow-md'
                                        } `}
                                    >
                                        <div className="flex w-full max-w-[264px] flex-col gap-0.5 pl-1">
                                            <span
                                                className={`truncate text-sm leading-tight font-medium transition-colors ${isSelected ? 'text-foreground' : ''}`}
                                            >
                                                {session.session_title}
                                            </span>
                                            <div className="flex items-center gap-2">
                                                <div
                                                    className={`flex items-center gap-1 text-xs transition-colors ${isSelected ? 'text-muted-foreground/90' : 'text-muted-foreground'}`}
                                                >
                                                    <FiClock className="size-icon-sm" />
                                                    {formatDate(session.updated_at)}
                                                </div>
                                                <button
                                                    onClick={e =>
                                                        handleDeleteSession(session.session_id, e)
                                                    }
                                                    disabled={
                                                        deletingSessionId === session.session_id
                                                    }
                                                    className="text-muted-foreground hover:text-destructive flex-shrink-0 opacity-0 transition-all group-hover:opacity-100 disabled:opacity-50"
                                                    title="Delete conversation"
                                                >
                                                    {deletingSessionId === session.session_id ? (
                                                        <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                                                    ) : (
                                                        <FiTrash2 className="size-icon-md" />
                                                    )}
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </ScrollArea>
            </div>
        );
    }
);

SessionHistory.displayName = 'SessionHistory';
