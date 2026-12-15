import { FiShield, FiStar, FiTool } from 'react-icons/fi';

function OwnerIcon() {
    return <FiStar className="size-icon-sm text-brand" />;
}

function MetagraphEntryIcon({
    isOwner,
    isValidator,
    isWorker,
}: {
    isOwner: boolean;
    isValidator: boolean;
    isWorker: boolean;
}) {
    return (
        <div className="flex items-center justify-center gap-1">
            {isOwner ? (
                <OwnerIcon />
            ) : (
                <>
                    {isValidator && <FiShield className="size-icon-sm text-brand" />}
                    {isWorker && <FiTool className="size-icon-sm text-up" />}
                </>
            )}
        </div>
    );
}

export default MetagraphEntryIcon;
