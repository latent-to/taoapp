import { FiShield, FiStar, FiTool } from 'react-icons/fi';

function OwnerIcon() {
    return <FiStar className="h-3 w-3 text-purple-500" />;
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
                    {isValidator && <FiShield className="h-3 w-3 text-blue-500" />}
                    {isWorker && <FiTool className="h-3 w-3 text-green-500" />}
                </>
            )}
        </div>
    );
}

export default MetagraphEntryIcon;
