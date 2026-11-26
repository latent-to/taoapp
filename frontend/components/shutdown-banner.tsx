import { FiAlertTriangle } from 'react-icons/fi';

export function ShutdownBanner() {
    return (
        <div
            role="status"
            className="border-border flex shrink-0 items-center justify-center gap-2 border-b bg-amber-500/10 px-4 py-2 text-center text-xs text-amber-200 sm:text-sm"
        >
            <FiAlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
                TAOApp is shutting down on Monday, November 30 at 9 AM ET. All currently subscribed
                API keys will be refunded pro rata.
            </span>
        </div>
    );
}
