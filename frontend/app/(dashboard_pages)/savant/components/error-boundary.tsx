/**
 * Error Boundary Component
 * Catches and handles React errors gracefully
 */

import { Component, ReactNode } from 'react';
import posthog from 'posthog-js';
import { FiAlertTriangle, FiRefreshCw } from 'react-icons/fi';

interface ErrorBoundaryProps {
    children: ReactNode;
    fallback?: ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error?: Error;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false };
    }

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: any) {
        console.error('[ErrorBoundary] Caught error:', error, errorInfo);
        // PostHog: Track error boundary triggered and capture the exception
        posthog.capture('error_boundary_triggered', {
            error_message: error.message,
            error_name: error.name,
            component_stack: errorInfo?.componentStack,
        });
        posthog.captureException(error);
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
                <div className="flex h-full items-center justify-center p-4">
                    <div className="bg-destructive/10 border-destructive/20 max-w-md rounded-lg border p-6 text-center">
                        <div className="text-destructive mb-4 flex justify-center">
                            <FiAlertTriangle size={48} />
                        </div>

                        <h2 className="text-destructive mb-2 text-lg font-semibold">
                            Something went wrong
                        </h2>

                        <p className="text-destructive/80 mb-4 text-sm">
                            The chat interface encountered an error. Please try refreshing or
                            contact support if the problem persists.
                        </p>

                        {this.state.error && (
                            <details className="text-destructive/60 mb-4 text-left text-xs">
                                <summary className="cursor-pointer font-medium">
                                    Error details
                                </summary>
                                <pre className="bg-sunken/10 mt-2 overflow-auto rounded p-2">
                                    {this.state.error.message}
                                </pre>
                            </details>
                        )}

                        <button
                            onClick={this.handleRetry}
                            className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-2 rounded-md px-4 py-2 text-sm transition-colors"
                        >
                            <FiRefreshCw size={16} />
                            Try again
                        </button>
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}
