import { FiCheckCircle, FiXCircle } from 'react-icons/fi';

// Execution verdict for one extrinsics-table row. Matches the Success/Failed
// badges on the extrinsic detail page; a missing verdict (not yet indexed, or
// no ExtrinsicSuccess/ExtrinsicFailed event) is shown as unknown, not failed.
export function ExtrinsicStatusIcon({ success }: { success: boolean | null | undefined }) {
    if (success === true) {
        return (
            <span className="inline-flex" title="Extrinsic succeeded">
                <FiCheckCircle className="size-icon-md text-up" aria-hidden="true" />
                <span className="sr-only">Success</span>
            </span>
        );
    }
    if (success === false) {
        return (
            <span className="inline-flex" title="Extrinsic failed">
                <FiXCircle className="size-icon-md text-down" aria-hidden="true" />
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
