import { useState } from 'react';
import { FiCheck, FiCopy } from 'react-icons/fi';

export function CopyButton({ value }: { value: string }) {
    const [copied, setCopied] = useState(false);

    function handleCopy(e: React.MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
    }

    return (
        <button
            type="button"
            className="ml-1 rounded-md p-1 transition hover:bg-gray-700/50"
            title={copied ? 'Copied!' : 'Copy'}
            onClick={handleCopy}
            style={{ lineHeight: 1 }}
        >
            {copied ? (
                <FiCheck className="size-icon-md text-up transition-all" />
            ) : (
                <FiCopy className="size-icon-md text-muted-foreground transition-all" />
            )}
        </button>
    );
}
