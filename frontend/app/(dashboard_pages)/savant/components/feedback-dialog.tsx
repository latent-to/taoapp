import { useState, useEffect } from 'react';
import { FiX, FiAlertCircle } from 'react-icons/fi';

export interface FeedbackDialogProps {
    isOpen: boolean;
    onClose: () => void;
    messageId: string;
    messageContent: string;
    onSubmitFeedback: (messageId: string, feedback: string) => Promise<void>;
}

export function FeedbackDialog({
    isOpen,
    onClose,
    messageId,
    messageContent,
    onSubmitFeedback,
}: FeedbackDialogProps) {
    const [feedback, setFeedback] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState(false);

    // Reset states when dialog opens
    useEffect(() => {
        if (isOpen) {
            setFeedback('');
            setError(null);
            setSuccess(false);
            setIsSubmitting(false);
        }
    }, [isOpen]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!feedback.trim()) return;

        setIsSubmitting(true);
        setError(null);
        setSuccess(false);
        try {
            await onSubmitFeedback(messageId, feedback.trim());
            setSuccess(true);
            setFeedback('');
            // Auto-close after showing success message
            setTimeout(() => {
                onClose();
            }, 1500);
        } catch (error) {
            console.error('Failed to submit feedback:', error);
            setError(error instanceof Error ? error.message : 'Failed to submit feedback');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleClose = () => {
        setFeedback('');
        setError(null);
        setSuccess(false);
        onClose();
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-background border-border w-full max-w-md rounded-lg border shadow-lg">
                <div className="flex items-center justify-between border-b p-4">
                    <h3 className="text-lg font-semibold">Provide Feedback</h3>
                    <button
                        onClick={handleClose}
                        className="text-muted-foreground hover:text-foreground"
                        disabled={isSubmitting || success}
                    >
                        <FiX size={20} />
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4 p-4">
                    {/* Message preview */}
                    <div>
                        <div className="mb-2 text-sm font-medium">Assistant Response:</div>
                        <div className="bg-secondary/20 rounded-lg p-3">
                            <div className="text-muted-foreground line-clamp-3 text-sm">
                                {messageContent.length > 150
                                    ? `${messageContent.substring(0, 150)}...`
                                    : messageContent}
                            </div>
                        </div>
                    </div>

                    {/* Error display */}
                    {error && (
                        <div className="bg-destructive/10 border-destructive/20 rounded-lg border p-3">
                            <div className="flex items-start gap-2">
                                <FiAlertCircle
                                    className="text-destructive mt-0.5 flex-none"
                                    size={14}
                                />
                                <div className="text-destructive text-sm">{error}</div>
                            </div>
                        </div>
                    )}

                    {/* Success display */}
                    {success && (
                        <div className="rounded-lg border border-green-200 bg-green-50 p-3">
                            <div className="flex items-start gap-2">
                                <FiAlertCircle
                                    className="mt-0.5 flex-none text-green-600"
                                    size={14}
                                />
                                <div className="text-sm text-green-700">
                                    Feedback submitted successfully! Thank you for helping us
                                    improve.
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Feedback text */}
                    <div>
                        <label htmlFor="feedback" className="mb-2 block text-sm font-medium">
                            What could be improved? <span className="text-destructive">*</span>
                        </label>
                        <textarea
                            id="feedback"
                            value={feedback}
                            onChange={e => setFeedback(e.target.value)}
                            placeholder="Feel free to leave your Discord handle or email address so we can get back to you."
                            className="border-input bg-background ring-offset-background placeholder:text-muted-foreground focus-visible:ring-ring w-full rounded-md border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                            rows={4}
                            required
                            disabled={isSubmitting || success}
                        />
                    </div>

                    {/* Actions */}
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={handleClose}
                            className="border-input bg-background hover:bg-accent hover:text-accent-foreground rounded-md border px-4 py-2 text-sm transition-colors"
                            disabled={isSubmitting || success}
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={!feedback.trim() || isSubmitting || success}
                            className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground rounded-md px-4 py-2 text-sm transition-colors disabled:cursor-not-allowed"
                        >
                            {success ? 'Success!' : isSubmitting ? 'Submitting...' : 'Submit'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
