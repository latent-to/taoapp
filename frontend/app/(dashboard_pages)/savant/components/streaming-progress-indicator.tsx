import { useState, useEffect } from 'react';
import { FiSmile, FiLoader, FiCheckCircle } from 'react-icons/fi';

interface StreamingProgressIndicatorProps {
    className?: string;
    isVisible: boolean;
    currentMessage?: string;
    updateType?: string;
}

export function StreamingProgressIndicator({
    className = '',
    isVisible,
    currentMessage = 'Savant is thinking',
    updateType = 'progress',
}: StreamingProgressIndicatorProps) {
    const [dots, setDots] = useState('');

    // Animate dots while still processing (acknowledgment + progress)
    useEffect(() => {
        if (!isVisible || updateType === 'complete') return;

        const interval = setInterval(() => {
            setDots(prev => {
                if (prev.length >= 3) return '';
                return prev + '.';
            });
        }, 500);

        return () => clearInterval(interval);
    }, [isVisible, updateType]);

    if (!isVisible) return null;

    const getIcon = () => {
        switch (updateType) {
            case 'complete':
                return <FiCheckCircle size={11} className="text-green-500" />;
            case 'error':
                return <FiSmile size={11} className="text-red-500" />;
            default:
                return <FiLoader size={11} className="animate-spin" />;
        }
    };

    const getDesktopIcon = () => {
        switch (updateType) {
            case 'complete':
                return <FiCheckCircle size={14} className="text-green-500" />;
            case 'error':
                return <FiSmile size={14} className="text-red-500" />;
            default:
                return <FiLoader size={14} className="animate-spin" />;
        }
    };

    return (
        <div className={`px-2 py-0.5 sm:px-4 sm:py-0.5 ${className}`}>
            <div className="mx-auto max-w-4xl">
                <div className="bg-secondary/20 rounded-lg p-2 sm:p-3">
                    {/* Mobile layout: icon inline with name */}
                    <div className="sm:hidden">
                        <div className="mb-1 flex items-center gap-2">
                            <div className="bg-primary text-primary-foreground flex h-5 w-5 items-center justify-center rounded-full">
                                {getIcon()}
                            </div>
                            <span className="text-sm font-medium">Savant</span>
                            <span className="text-muted-foreground flex items-center text-xs">
                                {currentMessage}
                                {updateType !== 'complete' && (
                                    <span className="ml-1 inline-block w-4 text-left">{dots}</span>
                                )}
                            </span>
                        </div>
                    </div>

                    {/* Desktop layout: icon separate from name */}
                    <div className="hidden sm:flex sm:items-start sm:gap-3">
                        <div className="mt-0.5 flex-none">
                            <div className="bg-primary text-primary-foreground flex h-6 w-6 items-center justify-center rounded-full">
                                {getDesktopIcon()}
                            </div>
                        </div>
                        <div className="flex-grow">
                            <div className="flex items-center gap-2">
                                <span className="text-sm font-medium">Savant</span>
                                <span className="text-muted-foreground flex items-center text-xs">
                                    {currentMessage}
                                    {updateType !== 'complete' && (
                                        <span className="ml-1 inline-block w-4 text-left">
                                            {dots}
                                        </span>
                                    )}
                                </span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
