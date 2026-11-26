import { forwardRef, ComponentPropsWithoutRef, useRef, useEffect } from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { FiCheckCircle, FiAlertCircle, FiLoader } from 'react-icons/fi';

// Safe Dialog component that properly handles cleanup
type SafeDialogProps = ComponentPropsWithoutRef<typeof Dialog> & {
    onClose?: () => void;
};

export const SafeDialog = forwardRef<HTMLDivElement, SafeDialogProps>(
    ({ children, open, onOpenChange, onClose, ...props }, ref) => {
        const originalOverflow = useRef<string>('');

        // Save original body styles when dialog opens
        useEffect(() => {
            if (open) {
                // Save original overflow style
                originalOverflow.current = document.body.style.overflow;
            } else if (originalOverflow.current) {
                // Reset to original style
                setTimeout(() => {
                    // Ensure body is interactive
                    document.body.style.pointerEvents = '';
                }, 10);
            }

            return () => {
                // Cleanup on unmount
                document.body.style.pointerEvents = '';
            };
        }, [open]);

        const handleOpenChange = (newOpen: boolean) => {
            if (!newOpen && onClose) {
                onClose();
            }
            if (onOpenChange) {
                onOpenChange(newOpen);
            }
        };

        return (
            <Dialog open={open} onOpenChange={handleOpenChange} {...props}>
                {children}
            </Dialog>
        );
    }
);
SafeDialog.displayName = 'SafeDialog';

// Status indicator component for payment processes
type StatusIndicatorProps = {
    status: 'idle' | 'error' | 'success' | 'loading';
    message: string;
    submessage?: string;
    progress?: number;
};

export function StatusIndicator({ status, message, submessage, progress }: StatusIndicatorProps) {
    return (
        <div className="space-y-4 py-6">
            <div className="flex items-center gap-4">
                {status === 'error' ? (
                    <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-red-100">
                        <FiAlertCircle className="h-6 w-6 text-red-500" />
                    </div>
                ) : status === 'success' ? (
                    <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-green-100">
                        <FiCheckCircle className="h-6 w-6 text-green-500" />
                    </div>
                ) : (
                    <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-blue-100">
                        <FiLoader className="h-6 w-6 animate-spin text-blue-500" />
                    </div>
                )}
                <div className="flex-grow">
                    <p className="font-medium">{message}</p>
                    {submessage && (
                        <p className="text-muted-foreground mt-1 text-sm">{submessage}</p>
                    )}
                </div>
            </div>

            {progress !== undefined && (
                <div className="bg-muted mt-2 h-2.5 w-full rounded-full">
                    <div
                        className="bg-primary h-2.5 rounded-full"
                        style={{ width: `${progress}%` }}
                    ></div>
                </div>
            )}
        </div>
    );
}

// Loading and error states
export function LoadingState({ message = 'Loading...' }: { message?: string }) {
    return <div className="animate-pulse py-6 text-center">{message}</div>;
}

export function ErrorState({
    message,
    actionLabel,
    onAction,
}: {
    message: string;
    actionLabel?: string;
    onAction?: () => void;
}) {
    return (
        <div className="py-6 text-center">
            <p className="mb-4 text-red-500">{message}</p>
            {actionLabel && onAction && (
                <button
                    onClick={onAction}
                    className="bg-primary text-primary-foreground hover:bg-primary/90 rounded px-4 py-2"
                >
                    {actionLabel}
                </button>
            )}
        </div>
    );
}

// Usage stats display component
type UsageDisplayProps = {
    usage: number;
    quota?: number;
};

export function UsageDisplay({ usage, quota }: UsageDisplayProps) {
    // Calculate percentage if quota exists
    const percentage = quota ? Math.round((usage / quota) * 100) : null;
    const getStatusColor = () => {
        if (!percentage) return 'bg-blue-100 text-blue-800';
        if (percentage > 90) return 'bg-red-100 text-red-800';
        if (percentage > 70) return 'bg-yellow-100 text-yellow-800';
        return 'bg-green-100 text-green-800';
    };

    return (
        <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Usage:</span>
            <span className="font-medium">{usage.toLocaleString()}</span>
            {quota ? (
                <>
                    <span className="text-muted-foreground">/</span>
                    <span>{quota.toLocaleString()}</span>
                    <span
                        className={`rounded-sm px-1.5 py-0.5 text-xs font-medium ${getStatusColor()}`}
                    >
                        {percentage}%
                    </span>
                </>
            ) : null}
        </div>
    );
}
