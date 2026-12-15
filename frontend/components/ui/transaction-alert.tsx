import React from 'react';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { FiAlertCircle, FiCheckCircle, FiLoader, FiX, FiExternalLink } from 'react-icons/fi';

type AlertType = 'success' | 'error' | 'warning';

interface TransactionAlertProps {
    type: AlertType;
    title: string;
    message: string;
    link?: string;
    isVisible: boolean;
    onClose: () => void;
}

export function TransactionAlert({
    type,
    title,
    message,
    isVisible,
    link,
    onClose,
}: TransactionAlertProps) {
    if (!isVisible) return null;

    const alertIcons = {
        success: <FiCheckCircle className="size-icon-sm" />,
        error: <FiAlertCircle className="size-icon-sm" />,
        warning: <FiLoader className="size-icon-sm animate-spin" />,
    };

    const alertColors = {
        success: 'bg-emerald-900/75 border-emerald-600 text-emerald-50',
        error: 'bg-red-900/75 border-red-600 text-red-50',
        warning: 'bg-amber-900/75 border-amber-600 text-amber-50',
    };

    return (
        <Alert className={`mb-4 ${alertColors[type]} flex items-start justify-between shadow-md`}>
            <div className="flex min-w-0 flex-1">
                <div className="mr-2 flex-shrink-0">{alertIcons[type]}</div>
                <div className="min-w-0 flex-1">
                    <AlertTitle className="mb-1 truncate font-medium">{title}</AlertTitle>
                    <AlertDescription className="text-xs opacity-90">
                        <span className="block break-words">{message}</span>
                        {link && (
                            <a
                                href={link}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-xs underline transition-all duration-200 hover:no-underline"
                            >
                                <span className="truncate">View transaction</span>
                                <FiExternalLink className="size-icon-md flex-shrink-0" />
                            </a>
                        )}
                    </AlertDescription>
                </div>
            </div>
            <button
                onClick={onClose}
                className="ml-2 flex-shrink-0 p-1 opacity-70 transition-opacity hover:opacity-100"
                aria-label="Close"
            >
                <FiX className="size-icon-md" />
            </button>
        </Alert>
    );
}
