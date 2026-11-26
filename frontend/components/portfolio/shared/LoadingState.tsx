import React from 'react';
import { LoadingSpinner } from '@/components/ui/loading-spinner';

interface EmptyStateProps {
    message: string;
}

interface ErrorStateProps {
    error: string;
}

interface LoadingOverlayProps {
    isVisible: boolean;
}

interface InitialLoadingProps {
    message?: string;
}

export function EmptyState({ message }: EmptyStateProps) {
    return (
        <div className="bg-card border-border rounded-lg border p-4">
            <div className="text-muted-foreground flex items-center justify-center py-8">
                <span>{message}</span>
            </div>
        </div>
    );
}

export function ErrorState({ error }: ErrorStateProps) {
    return (
        <div className="bg-card border-border rounded-lg border p-4">
            <div className="text-destructive flex items-center justify-center py-8">
                <span>Error: {error}</span>
            </div>
        </div>
    );
}

export function LoadingOverlay({ isVisible }: LoadingOverlayProps) {
    if (!isVisible) return null;

    return (
        <div className="bg-background/80 absolute inset-0 z-20 backdrop-blur-sm">
            <LoadingSpinner message="Loading..." size="md" className="h-full" />
        </div>
    );
}

export function InitialLoading({ message = 'Loading...' }: InitialLoadingProps) {
    return (
        <div className="bg-card border-border rounded-lg border p-4">
            <div className="py-8">
                <LoadingSpinner message={message} size="md" />
            </div>
        </div>
    );
}
