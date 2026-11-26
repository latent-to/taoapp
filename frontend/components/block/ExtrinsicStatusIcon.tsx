import { FiCheckCircle, FiXCircle } from 'react-icons/fi';

// Execution verdict for one extrinsics-table row. Matches the Success/Failed
// badges on the extrinsic detail page; a missing verdict (not yet indexed, or
// no ExtrinsicSuccess/ExtrinsicFailed event) is shown as unknown, not failed.
export function ExtrinsicStatusIcon({ success }: { success: boolean | null | undefined }) {
    if (success === true) {
        return (
            <span className="inline-flex" title="Extrinsic succeeded">
                <FiCheckCircle className="h-4 w-4 text-green-500" aria-hidden="true" />
                <span className="sr-only">Success</span>
            </span>
        );
    }
    if (success === false) {
        return (
            <span className="inline-flex" title="Extrinsic failed">
                <FiXCircle className="h-4 w-4 text-red-500" aria-hidden="true" />
                <span className="sr-only">Failed</span>
            </span>
        );
    }
    return (
        <span className="text-muted-foreground text-xs" title="Execution status unknown">
            —
        </span>
    );
}
