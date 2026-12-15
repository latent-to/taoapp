import { AddressDisplay } from '@/components/ui/address-display';
import { useState } from 'react';
import { FiCopy, FiCheck } from 'react-icons/fi';

interface CopyableAddressProps {
    label: string;
    address: string;
}

export function CopyableAddress({ label, address }: CopyableAddressProps) {
    const [copied, setCopied] = useState(false);

    const handleCopy = () => {
        navigator.clipboard.writeText(address);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
    };

    return (
        <div className="flex items-center gap-1 text-xs text-zinc-400">
            <span className="text-muted-foreground">{label}:</span>
            <AddressDisplay
                address={address}
                href={null}
                avatar={false}
                tag="inline"
                textClassName="rounded bg-zinc-800/60 px-2 py-0.5 text-zinc-200 select-all"
            />
            <button
                onClick={handleCopy}
                aria-label={`Copy ${label.toLowerCase()} address`}
                className="ml-1 rounded p-0.5 hover:bg-zinc-700/50 focus:outline-none"
                tabIndex={0}
            >
                {copied ? (
                    <FiCheck className="h-3 w-3 text-green-400" />
                ) : (
                    <FiCopy className="h-3 w-3 text-zinc-400" />
                )}
            </button>
        </div>
    );
}
